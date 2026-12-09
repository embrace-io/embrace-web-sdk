import type {
  DiagLogger,
  ProxyTracerProvider,
  TextMapPropagator,
} from '@opentelemetry/api';
import {
  context,
  DiagConsoleLogger,
  DiagLogLevel,
  diag,
  logs,
  propagation,
  SeverityNumber,
  trace,
} from '@opentelemetry/api';
import type {
  Instrumentation,
  InstrumentationDeps,
} from '@opentelemetry/browser-api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import { CompositePropagator } from '@opentelemetry/core';
import { InstrumentationBase as OTelJSInstrumentationBase } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  StackContextManager,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import type { SinonStub } from 'sinon';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import type { MetricWithAttribution } from 'web-vitals/attribution';
import {
  blockWindowStorage,
  FakeInstrumentation,
  FakeLogRecordProcessor,
  FakeSpanProcessor,
  fakeFetchGetConfigUrl,
  fakeFetchGetLogsBodies,
  fakeFetchGetSpansBody,
  fakeFetchGetSpansRequestHeaders,
  fakeFetchInstall,
  fakeFetchResetHistory,
  fakeFetchRespondWith,
  fakeFetchRestore,
  fakeFetchWasCalled,
  installTestWebVitalListeners,
  restoreTestWebVitalListeners,
  setupTestDiagLogger,
} from '../../tests/utils/index.ts';
import { log, NoOpLogManager, ProxyLogManager } from '../api-logs/index.ts';
import { page } from '../api-page/index.ts';
import {
  NoOpUserSessionManager,
  ProxyUserSessionManager,
  session,
} from '../api-sessions/index.ts';
import {
  trace as embtrace,
  NoOpTraceManager,
  ProxyTraceManager,
} from '../api-traces/index.ts';
import { NoOpUserManager, ProxyUserManager, user } from '../api-users/index.ts';
import { EmbraceInstrumentationBase } from '../instrumentations/EmbraceInstrumentationBase/index.ts';
import type { WebVitalOnReport } from '../instrumentations/index.ts';
import { RageClickInstrumentation } from '../instrumentations/index.ts';
import type { UserSessionManagerInternal } from '../managers/EmbraceUserSessionManager/index.ts';
import {
  EmbraceLimitManager,
  EmbraceLoggerProvider,
  EmbraceLogManager,
  EmbraceTraceManager,
  EmbraceTracerProvider,
  EmbraceUserManager,
  EmbraceUserSessionManager,
} from '../managers/index.ts';
import { SignalBuffer } from '../processors/utils/SignalBuffer.ts';
import { SDK_VERSION } from '../resources/index.ts';
import { OTelPerformanceManager } from '../utils/index.ts';
import { initSDK } from './initSDK.ts';
import { registry } from './registry.ts';
import type {
  DynamicConfigManager,
  SDKControl,
  SDKInitConfig,
} from './types.ts';

chai.use(sinonChai);
const { expect } = chai;

// OTel's level filter binds the logger's methods eagerly inside setLogger, so
// the stubs have to be swapped in on the way through rather than afterwards.
const stubDiagLoggerMethods = (
  stubs: Partial<Record<keyof DiagLogger, SinonStub>>,
) => {
  const setLogger = diag.setLogger.bind(diag);
  return sinon.stub(diag, 'setLogger').callsFake((logger, options) => {
    // stubbing whatever arrives would silently pass if initSDK stopped routing
    // its diagnostics through the console logger
    expect(logger).to.be.instanceOf(DiagConsoleLogger);
    Object.assign(logger, stubs);
    return setLogger(logger, options);
  });
};

type ExportedSpan = ReadableSpan & {
  spanId: string;
  traceId: string;
  attributes: {
    key: string;
    value: {
      stringValue: string;
    } & {
      intValue: number;
    } & {
      doubleValue: number;
    } & {
      boolValue: boolean;
    } & {
      arrayValue: {
        values: { stringValue: string }[];
      };
    };
  }[];
};

type SpanScope = {
  name: string;
  version?: string;
};

// Upstream instrumentation scopes carry their package version, which every
// dependency bump changes, so lookups of those scopes opt out of the version check
const ANY_VERSION = Symbol('any version');

type ExpectedScope = {
  name: string;
  version?: string | typeof ANY_VERSION;
};

const otlpAttrsToRecord = (
  attrs: ExportedSpan['attributes'],
): Record<string, string | number | boolean> => {
  const out: Record<string, string | number | boolean> = {};
  for (const a of attrs) {
    const v = a.value;
    if (typeof v.boolValue === 'boolean') {
      out[a.key] = v.boolValue;
    } else if (typeof v.intValue === 'number') {
      out[a.key] = v.intValue;
    } else if (typeof v.doubleValue === 'number') {
      out[a.key] = v.doubleValue;
    } else {
      out[a.key] = v.stringValue;
    }
  }
  return out;
};

const getLastSessionExportedSpans = async (
  spansExportNumber = 0,
  scope: ExpectedScope = { name: 'embrace-web-sdk-traces' },
) => {
  // Needed to allow the transport to send its data off to fetch
  await new Promise((r) => setTimeout(r, 1));

  // Address the export by its position among spans sends, skipping interleaved
  // remote-config fetches and logs sends.
  const body = fakeFetchGetSpansBody(spansExportNumber);
  void expect(body).not.to.be.null;
  const decompressedStream = new Response(body).body?.pipeThrough(
    new DecompressionStream('gzip'),
  );
  // translate from Uint8Array to string
  const text = await new Response(decompressedStream).text();
  const parsed = JSON.parse(text) as never;

  expect(parsed['resourceSpans']).to.have.lengthOf(1);
  const resourceSpan = parsed['resourceSpans'][0];
  void expect(resourceSpan['scopeSpans']).not.to.be.undefined;

  // NavigationInstrumentation always registers its own scope alongside
  // whichever scope this call is after, so scopeSpans aren't matched by
  // position — look each one up by scope name/version instead.
  const scopeSpans = resourceSpan['scopeSpans'] as Array<{
    scope: SpanScope;
    spans: ExportedSpan[];
  }>;
  const matchesScope = (actual: SpanScope, expected: ExpectedScope): boolean =>
    actual.name === expected.name &&
    (expected.version === ANY_VERSION || actual.version === expected.version);

  const sessionScopeSpan = scopeSpans.find((s) =>
    matchesScope(s.scope, { name: 'embrace-web-sdk-session-parts' }),
  );
  void expect(sessionScopeSpan).not.to.be.undefined;
  expect(sessionScopeSpan?.spans).to.have.lengthOf(1);
  expect(sessionScopeSpan?.spans[0]['name']).to.be.equal('emb-session-part');

  const otherScopeSpan = scopeSpans.find((s) => matchesScope(s.scope, scope));
  void expect(otherScopeSpan).not.to.be.undefined;

  return otherScopeSpan?.spans ?? [];
};

// Spies on the listeners initSDK adds to window and document, which a failed
// start must not leave behind.
const spyOnPageListeners = () => {
  const windowSpy = sinon.spy(window, 'addEventListener');
  const documentSpy = sinon.spy(document, 'addEventListener');
  return {
    added: () => windowSpy.called || documentSpy.called,
    restore: () => {
      windowSpy.restore();
      documentSpy.restore();
    },
  };
};

// Off where a test counts exported spans or logs: document-load emits one span
// per resource entry on the harness page, and web-vital a log per metric the
// page reports.
const WEB_VITAL_AND_DOCUMENT_LOAD_OFF = {
  'web-vital': { enabled: false },
  'document-load': { enabled: false },
};

// Off where a test reads the SDK's own requests off the fetch stub or counts
// exported spans: the fetch instrumentation wraps the stub, and document-load
// emits one span per resource entry on the harness page.
const FETCH_AND_DOCUMENT_LOAD_OFF = {
  fetch: { enabled: false },
  'document-load': { enabled: false },
};

// Off where a test asserts on exported spans or logs: each of these emits its
// own entries on the harness page.
const NOISY_INSTRUMENTATIONS_OFF = {
  'document-load': { enabled: false },
  'dom-state': { enabled: false },
  loaf: { enabled: false },
  'web-vital': { enabled: false },
  'max-scroll-depth': { enabled: false },
};

describe('initSDK', () => {
  let spanExporter: InMemorySpanExporter;
  let logExporter: InMemoryLogRecordExporter;
  let fetchStub: SinonStub;

  beforeEach(() => {
    spanExporter = new InMemorySpanExporter();
    logExporter = new InMemoryLogRecordExporter();
    localStorage.clear();
    sessionStorage.clear();
    fetchStub = fakeFetchInstall();
  });

  afterEach(() => {
    trace.disable();
    logs.disable();
    diag.disable();
    context.disable();
    propagation.disable();
    registry.clear();
    fakeFetchRestore();
    restoreTestWebVitalListeners();
  });

  it('should require an appID when not setting custom exporters, and add no page listeners', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const pageListeners = spyOnPageListeners();

    try {
      // @ts-expect-error need to bypass type checking to test this invalid configuration
      const result = initSDK({ diagLogger });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: when appID is omitted, at least one logExporter or spanExporter must be set',
      );
      void expect(pageListeners.added()).to.be.false;
    } finally {
      pageListeners.restore();
    }
  });

  it('should log an error for defaultInstrumentationConfig.omit', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const result = initSDK({
      appID: 'abc12',
      diagLogger,
      defaultInstrumentationConfig: {
        ...WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
        // @ts-expect-error: typed never
        omit: new Set(['click', 'rage-click']),
      },
    });
    void expect(result).not.to.be.false;

    expect(diagLogger.messages('error')).to.deep.equal([
      'ignored removed defaultInstrumentationConfig options omit: see https://github.com/embrace-io/embrace-web-sdk/blob/main/packages/web-sdk/UPGRADING.md',
    ]);
  });

  it('should log one error for the package-name fetch and XHR entries and network, and ignore them', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const result = initSDK({
      appID: 'abc12',
      diagLogger,
      defaultInstrumentationConfig: {
        ...WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
        // @ts-expect-error: typed never
        '@opentelemetry/instrumentation-fetch': { enabled: false },
        // @ts-expect-error: typed never
        '@opentelemetry/instrumentation-xml-http-request': { enabled: false },
        // @ts-expect-error: typed never
        network: { ignoreUrls: [/collector/] },
      },
    });
    void expect(result).not.to.be.false;

    expect(diagLogger.messages('error')).to.deep.equal([
      'ignored removed defaultInstrumentationConfig options @opentelemetry/instrumentation-fetch, @opentelemetry/instrumentation-xml-http-request, network: see https://github.com/embrace-io/embrace-web-sdk/blob/main/packages/web-sdk/UPGRADING.md',
    ]);
  });

  describe('appVersion validation', () => {
    it('should reject empty string', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'abc12',
        appVersion: '',
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: if appVersion is specified, it cannot be an empty string.',
      );
    });

    it('should reject whitespace-only', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'abc12',
        appVersion: '   ',
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: if appVersion is specified, it cannot be an empty string.',
      );
    });

    it('should reject number', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'abc12',
        // @ts-expect-error testing runtime behavior with invalid type
        appVersion: 123,
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: if appVersion is specified, it must be a string. Received 123',
      );
    });

    it('should reject null', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'abc12',
        // @ts-expect-error testing runtime behavior with invalid type
        appVersion: null,
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: if appVersion is specified, it must be a string. Received null',
      );
    });

    it('should accept undefined', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'abc12',
        diagLogger,
      });
      void expect(result).not.to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(0);
    });
  });

  describe('appID validation', () => {
    it('should ensure specified string is 5 characters long', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({ appID: 'long-app-id', diagLogger });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: appID should be 5 characters long, or omitted if not using Embrace. Received "long-app-id"',
      );
    });

    it('should reject number', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        // @ts-expect-error testing runtime behavior with invalid type
        appID: 12345,
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: appID must be a string, or omitted if not using Embrace. Received 12345',
      );
    });

    it('should reject null', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        // @ts-expect-error testing runtime behavior with invalid type
        appID: null,
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: appID must be a string, or omitted if not using Embrace. Received null',
      );
    });

    it('should reject undefined without exporters', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      // @ts-expect-error intentionally missing appID
      const result = initSDK({
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: when appID is omitted, at least one logExporter or spanExporter must be set',
      );
    });

    it('should accept undefined with exporters', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        diagLogger,
      });
      void expect(result).not.to.be.false;
      expect(diagLogger.messages('error')).to.have.lengthOf(0);
    });

    it('should reject empty string', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: '',
        logExporters: [logExporter],
        diagLogger,
      });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: appID should be 5 characters long, or omitted if not using Embrace. Received ""',
      );
    });
  });

  it('should allow setting custom instrumentations', async () => {
    const instrumentation = new FakeInstrumentation();
    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      instrumentations: [instrumentation],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });
    void expect(result).not.to.be.false;

    instrumentation.emit();
    if (result) {
      await result.flush();
    }

    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    void expect(finishedSpans[0].name).to.be.equal('my span');

    const finishedLogRecords = logExporter.getFinishedLogRecords();
    expect(finishedLogRecords).to.have.lengthOf(1);
    void expect(finishedLogRecords[0].body).to.be.equal('my log');
  });

  it('should allow setting custom processors', async () => {
    const instrumentation = new FakeInstrumentation();

    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      logProcessors: [new FakeLogRecordProcessor()],
      spanProcessors: [new FakeSpanProcessor()],
      instrumentations: [instrumentation],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });
    void expect(result).not.to.be.false;

    instrumentation.emit();
    if (result) {
      await result.flush();
    }

    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    void expect(finishedSpans[0].name).to.be.equal('my span');
    void expect(finishedSpans[0].attributes['fake']).to.be.equal('my-attr');

    const finishedLogRecords = logExporter.getFinishedLogRecords();
    expect(finishedLogRecords).to.have.lengthOf(1);
    void expect(finishedLogRecords[0].body).to.be.equal('my log');
    void expect(finishedLogRecords[0].attributes['fake']).to.be.equal(
      'my-attr',
    );
  });

  it('should allow controlling default instrumentations', async () => {
    const testWebVitalListeners = installTestWebVitalListeners();
    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      logProcessors: [new FakeLogRecordProcessor()],
      spanProcessors: [new FakeSpanProcessor()],
      defaultInstrumentationConfig: {
        'web-vital': {
          applyCustomLogRecordData: (record) => {
            record.attributes = { ...record.attributes, custom: 'from-config' };
          },
        },
      },
    });
    void expect(result).not.to.be.false;
    // Called twice: first for urlAttribution (reportAllChanges), second for emission
    void expect(testWebVitalListeners.clsStub.calledTwice).to.be.true;
    const pageTrackFunc = testWebVitalListeners.clsStub.getCall(0)
      .args[0] as WebVitalOnReport;
    const emitFunc = testWebVitalListeners.clsStub.getCall(1)
      .args[0] as WebVitalOnReport;

    const clsMetric = {
      name: 'CLS',
      value: 22,
      rating: 'good',
      delta: 0,
      id: 'm1',
      entries: [],
      navigationType: 'navigate',
      navigationId: 1,
      attribution: {},
    } as MetricWithAttribution;

    pageTrackFunc(clsMetric);
    emitFunc(clsMetric);

    if (result) {
      await result.flush();
    }

    const finishedLogRecords = logExporter.getFinishedLogRecords();
    const clsRecord = finishedLogRecords.find(
      (r) => r.attributes['browser.web_vital.name'] === 'cls',
    );
    void expect(clsRecord).not.to.be.undefined;
    void expect(clsRecord?.eventName).to.equal('browser.web_vital');
    expect(clsRecord?.attributes['custom']).to.equal('from-config');
  });

  it('should allow turning optional instrumentations off', () => {
    const testWebVitalListeners = installTestWebVitalListeners();
    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      logProcessors: [new FakeLogRecordProcessor()],
      spanProcessors: [new FakeSpanProcessor()],
      defaultInstrumentationConfig: {
        'web-vital': { enabled: false },
      },
    });
    void expect(result).not.to.be.false;
    void expect(testWebVitalListeners.clsStub.called).to.be.false;
  });

  it('should register the rage-click instrumentation by default', () => {
    const enableSpy = sinon.spy(RageClickInstrumentation.prototype, 'enable');

    try {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        logProcessors: [new FakeLogRecordProcessor()],
        spanProcessors: [new FakeSpanProcessor()],
      });
      void expect(result).not.to.be.false;
      void expect(enableSpy.calledOnce).to.be.true;
    } finally {
      enableSpy.restore();
    }
  });

  it('should allow turning the rage-click instrumentation off', () => {
    const enableSpy = sinon.spy(RageClickInstrumentation.prototype, 'enable');

    try {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        logProcessors: [new FakeLogRecordProcessor()],
        spanProcessors: [new FakeSpanProcessor()],
        defaultInstrumentationConfig: {
          'rage-click': { enabled: false },
        },
      });
      void expect(result).not.to.be.false;
      void expect(enableSpy.called).to.be.false;
    } finally {
      enableSpy.restore();
    }
  });

  it('should enable every default instrumentation exactly once and in order, before the custom ones', () => {
    // Widened so loaf, element-timing and soft-navigation-performance are built in every test browser.
    const OriginalPerformanceObserver = globalThis.PerformanceObserver;
    globalThis.PerformanceObserver = class extends OriginalPerformanceObserver {
      public static override readonly supportedEntryTypes = [
        ...OriginalPerformanceObserver.supportedEntryTypes,
        'long-animation-frame',
        'element',
        'soft-navigation',
      ];
    };
    const enableSpies = [
      sinon.spy(InstrumentationBase.prototype, 'enable'),
      sinon.spy(FetchInstrumentation.prototype, 'enable'),
      sinon.spy(XMLHttpRequestInstrumentation.prototype, 'enable'),
    ];
    const customInstrumentation = new FakeInstrumentation();

    try {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        instrumentations: [customInstrumentation],
        defaultInstrumentationConfig: {
          'empty-root': { rootNode: document.body },
        },
      });
      void expect(result).not.to.be.false;

      const enableCalls = enableSpies
        .flatMap((spy) => spy.getCalls())
        .sort((a, b) => (a.calledBefore(b) ? -1 : 1));
      const enabled = enableCalls.map(
        (call) => call.thisValue as { instrumentationName: string },
      );
      expect(enabled.map((i) => i.instrumentationName)).to.deep.equal([
        'GlobalExceptionInstrumentation',
        'ClicksInstrumentation',
        'RageClickInstrumentation',
        'MaxScrollDepthInstrumentation',
        'FirstInteractionInstrumentation',
        'WebVitalsInstrumentation',
        'LoafInstrumentation',
        'UserTimingInstrumentation',
        'ElementTimingInstrumentation',
        'SoftNavigationPerformanceInstrumentation',
        'DocumentLoadInstrumentation',
        'DOMStateInstrumentation',
        'NavigationInstrumentation',
        'ServerTimingInstrumentation',
        '@opentelemetry/instrumentation-fetch',
        '@opentelemetry/instrumentation-xml-http-request',
        'EmptyRootInstrumentation',
        'FakeInstrumentation',
      ]);
      expect(new Set(enabled).size).to.equal(enabled.length);
      expect(enabled.at(-1)).to.equal(customInstrumentation);
    } finally {
      for (const spy of enableSpies) {
        spy.restore();
      }
      globalThis.PerformanceObserver = OriginalPerformanceObserver;
    }
  });

  it('should pass every Embrace instrumentation the signal buffer the correlation processors record into', () => {
    const enableSpy = sinon.spy(InstrumentationBase.prototype, 'enable');
    const recordSpy = sinon.spy(SignalBuffer.prototype, 'record');

    try {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;
      embtrace.startSpan('correlated span').end();

      const buffers = new Set(
        enableSpy
          .getCalls()
          .filter(
            (call) => call.thisValue instanceof EmbraceInstrumentationBase,
          )
          .map(
            (call) => (call.args[0] as { signalBuffer?: unknown }).signalBuffer,
          ),
      );
      expect(buffers.size).to.equal(1);
      void expect(recordSpy.called).to.be.true;
      expect(recordSpy.thisValues[0]).to.equal([...buffers][0]);
    } finally {
      enableSpy.restore();
      recordSpy.restore();
    }
  });

  it('should keep initializing and enable later instrumentations when one fails to enable', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const throwingInstrumentation: Instrumentation = {
      instrumentationName: 'ThrowingInstrumentation',
      enable: () => {
        throw new Error('enable broke');
      },
      disable: () => {},
      isEnabled: () => false,
    };
    const laterInstrumentation = new FakeInstrumentation();

    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      diagLogger,
      instrumentations: [throwingInstrumentation, laterInstrumentation],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    void expect(laterInstrumentation.isEnabled()).to.be.true;
    expect(diagLogger.calls('error')).to.deep.include([
      'failed to enable ThrowingInstrumentation: enable broke',
      new Error('enable broke'),
    ]);
  });

  it('should skip entries that are not instrumentations and enable later instrumentations', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const laterInstrumentation = new FakeInstrumentation();

    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      diagLogger,
      instrumentations: [
        false,
        FakeInstrumentation,
        [new XMLHttpRequestInstrumentation({ enabled: false })],
        laterInstrumentation,
      ] as unknown as Instrumentation[],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    void expect(laterInstrumentation.isEnabled()).to.be.true;
    expect(diagLogger.messages('error')).to.deep.equal([
      'skipped instrumentations[0]: not an instrumentation',
      'skipped instrumentations[1]: not an instrumentation',
      'skipped instrumentations[2]: not an instrumentation',
    ]);
  });

  it('should skip a user-supplied OTel JS instrumentation and enable later instrumentations', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    // enabled: false, so constructing it does not patch fetch
    const otelJSInstrumentation = new FetchInstrumentation({ enabled: false });
    const enableSpy = sinon.spy(otelJSInstrumentation, 'enable');
    const setTracerProviderSpy = sinon.spy(
      otelJSInstrumentation,
      'setTracerProvider',
    );
    const laterInstrumentation = new FakeInstrumentation();

    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      diagLogger,
      instrumentations: [
        // @ts-expect-error: JavaScript callers can still pass one
        otelJSInstrumentation,
        laterInstrumentation,
      ],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    void expect(enableSpy.called).to.be.false;
    void expect(setTracerProviderSpy.called).to.be.false;
    void expect(laterInstrumentation.isEnabled()).to.be.true;
    expect(diagLogger.messages('error')).to.deep.equal([
      'skipped @opentelemetry/instrumentation-fetch: built on @opentelemetry/instrumentation, not @opentelemetry/browser-api',
    ]);
  });

  it('should leave a user-supplied OTel JS instrumentation as it is, reporting through the global providers', async () => {
    // Not a field: the base constructor calls enable() before subclass fields initialize.
    let active = false;
    class SelfEnablingOTelJSInstrumentation extends OTelJSInstrumentationBase {
      public constructor() {
        super('SelfEnablingOTelJSInstrumentation', '1.0.0', {});
      }
      protected override init() {
        return [];
      }
      public override enable(): void {
        active = true;
      }
      public override disable(): void {
        active = false;
      }
      public emit(): void {
        if (active) {
          this.tracer.startSpan('self-enabling span').end();
        }
      }
    }
    const otelJSInstrumentation = new SelfEnablingOTelJSInstrumentation();
    const enableSpy = sinon.spy(otelJSInstrumentation, 'enable');

    const result = initSDK({
      spanExporters: [spanExporter],
      instrumentations: [otelJSInstrumentation as unknown as Instrumentation],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    otelJSInstrumentation.emit();
    await result.flush();

    void expect(active).to.be.true;
    void expect(enableSpy.called).to.be.false;
    expect(spanExporter.getFinishedSpans().map((span) => span.name)).to.include(
      'self-enabling span',
    );
  });

  it('should enable an OpenTelemetry Browser instrumentation built on another copy of @opentelemetry/browser-api', () => {
    class OtherCopyInstrumentation {
      public readonly instrumentationName = 'OtherCopyInstrumentation';
      public deps: InstrumentationDeps | undefined;
      public enable(deps?: InstrumentationDeps): void {
        this.deps = deps;
      }
      public disable(): void {
        this.deps = undefined;
      }
      public isEnabled(): boolean {
        return this.deps !== undefined;
      }
    }
    const instrumentation = new OtherCopyInstrumentation();

    const result = initSDK({
      spanExporters: [spanExporter],
      registerGlobally: false,
      instrumentations: [instrumentation],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    expect(instrumentation).not.to.be.instanceOf(InstrumentationBase);
    expect(instrumentation.deps?.tracerProvider).to.be.instanceOf(
      EmbraceTracerProvider,
    );
    expect(instrumentation.deps?.loggerProvider).to.be.instanceOf(
      EmbraceLoggerProvider,
    );
  });

  it('should register all global managers', async () => {
    const result = initSDK({
      appID: 'abc12',
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });
    void expect(result).not.to.be.false;

    expect(log.getLogManager()).to.be.instanceOf(ProxyLogManager);
    expect(
      (log.getLogManager() as ProxyLogManager).getDelegate(),
    ).to.be.instanceOf(EmbraceLogManager);
    expect(logs.getLoggerProvider()).to.be.instanceOf(EmbraceLoggerProvider);
    expect(
      (trace.getTracerProvider() as ProxyTracerProvider).getDelegate(),
    ).to.be.instanceOf(EmbraceTracerProvider);

    expect(session.getUserSessionManager()).to.be.instanceOf(
      ProxyUserSessionManager,
    );
    expect(
      (
        session.getUserSessionManager() as ProxyUserSessionManager
      ).getDelegate(),
    ).to.be.instanceOf(EmbraceUserSessionManager);
    // Calling a public method on `session` must reach the same delegate, which
    // proves the proxy chain is wired up between the API and the registered
    // manager.
    expect(session.getUserSessionId()).to.equal(
      session.getUserSessionManager().getUserSessionId(),
    );

    expect(embtrace.getTraceManager()).to.be.instanceOf(ProxyTraceManager);
    expect(
      (embtrace.getTraceManager() as ProxyTraceManager).getDelegate(),
    ).to.be.instanceOf(EmbraceTraceManager);

    expect(user.getUserManager()).to.be.instanceOf(ProxyUserManager);
    expect(
      (user.getUserManager() as ProxyUserManager).getDelegate(),
    ).to.be.instanceOf(EmbraceUserManager);

    embtrace.startSpan('my performance span').end();
    // shouldn't get exported
    embtrace.startSpan('my unfinished performance span');

    log.message('my custom log', 'info');

    if (result) {
      await result.flush();
    }

    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    void expect(finishedSpans[0].name).to.be.equal('my performance span');

    const finishedLogRecords = logExporter.getFinishedLogRecords();
    expect(finishedLogRecords).to.have.lengthOf(1);
    void expect(finishedLogRecords[0].body).to.be.equal('my custom log');
  });

  describe('when a global provider cannot be registered', () => {
    let registrationStub: SinonStub | undefined;

    afterEach(() => {
      registrationStub?.restore();
      registrationStub = undefined;
    });

    it('should warn when the global TracerProvider is not registered', () => {
      registrationStub = sinon
        .stub(trace, 'setGlobalTracerProvider')
        .returns(false);
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });

      const result = initSDK({
        appID: 'abc12',
        diagLogger,
        logLevel: DiagLogLevel.WARN,
        defaultInstrumentationConfig: { 'document-load': { enabled: false } },
      });
      void expect(result).not.to.be.false;

      expect(diagLogger.messages('warn')).to.include(
        'failed to register the global TracerProvider, so trace.getTracer() will not reach the SDK',
      );
      expect(diagLogger.messages('warn')).not.to.include(
        'failed to register the global LoggerProvider, so logs.getLogger() will not reach the SDK',
      );
    });

    it('should warn when the global LoggerProvider is not registered', () => {
      registrationStub = sinon
        .stub(logs, 'setGlobalLoggerProvider')
        .returns(false);
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });

      const result = initSDK({
        appID: 'abc12',
        diagLogger,
        logLevel: DiagLogLevel.WARN,
        defaultInstrumentationConfig: { 'document-load': { enabled: false } },
      });
      void expect(result).not.to.be.false;

      expect(diagLogger.messages('warn')).to.include(
        'failed to register the global LoggerProvider, so logs.getLogger() will not reach the SDK',
      );
      expect(diagLogger.messages('warn')).not.to.include(
        'failed to register the global TracerProvider, so trace.getTracer() will not reach the SDK',
      );
    });

    it('should export through the SDK APIs when another API version owns the OTel global', async () => {
      // What an @opentelemetry/api 1.9 copy, as in OTel JS 2.x, leaves after its first registration.
      const globalKey = Symbol.for('opentelemetry.js.api.1');
      Reflect.set(globalThis, globalKey, { version: '1.9.1' });
      try {
        const result = initSDK({
          logExporters: [logExporter],
          spanExporters: [spanExporter],
          defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
        });

        if (!result) {
          throw new Error('SDK failed to initialize');
        }

        embtrace.startSpan('my performance span').end();
        log.message('my custom log', 'info');
        await result.flush();

        expect(
          spanExporter.getFinishedSpans().map((span) => span.name),
        ).to.include('my performance span');
        expect(
          logExporter.getFinishedLogRecords().map((record) => record.body),
        ).to.include('my custom log');
      } finally {
        Reflect.deleteProperty(globalThis, globalKey);
      }
    });
  });

  it('should allow setting dynamic config through the SDK', () => {
    const refreshRemoteConfigStub = sinon.stub();
    const setConfigStub = sinon.stub();
    const myCustomConfigManager: DynamicConfigManager = {
      refreshRemoteConfig: refreshRemoteConfigStub,
      setConfig: setConfigStub,
      getConfig: () => ({
        samplingPct: 100,
      }),
    };

    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const result = initSDK({
      appID: 'abc12',
      diagLogger,
      dynamicSDKConfigManager: myCustomConfigManager,
    });
    void expect(result).not.to.be.false;

    if (result) {
      result.setDynamicConfig({ samplingPct: 50 });

      void expect(refreshRemoteConfigStub.calledOnce).to.be.true;
      void expect(
        setConfigStub.calledOnceWith({
          samplingPct: 50,
        }),
      ).to.be.true;
    }
  });

  it('should setup a default context manager when none is provided', async () => {
    const result = initSDK({
      spanExporters: [spanExporter],
      defaultInstrumentationConfig: { 'document-load': { enabled: false } },
    });
    void expect(result).not.to.be.false;

    trace.getTracer('test').startActiveSpan('my active span', (active) => {
      trace.getTracer('test').startSpan('my child span').end();
      trace
        .getSpan(context.active())
        ?.setAttribute('active-span-attribute', 'foo');
      active.end();
    });

    if (result) {
      await result.flush();
    }

    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(2);
    const active = finishedSpans[1];
    const child = finishedSpans[0];

    expect(active.name).to.be.equal('my active span');
    expect(active.attributes['active-span-attribute']).to.be.equal('foo');
    expect(child.name).to.be.equal('my child span');
    expect(child.parentSpanContext?.traceId).to.be.equal(
      active.spanContext().traceId,
    );
    expect(child.parentSpanContext?.spanId).to.be.equal(
      active.spanContext().spanId,
    );
  });

  it('should enable and register a provided context manager', () => {
    const contextManager = new StackContextManager();
    const enableSpy = sinon.spy(contextManager, 'enable');

    const result = initSDK({
      spanExporters: [spanExporter],
      contextManager,
      defaultInstrumentationConfig: { 'document-load': { enabled: false } },
    });
    void expect(result).not.to.be.false;

    void expect(enableSpy.calledOnce).to.be.true;
    const activeSpy = sinon.spy(contextManager, 'active');
    context.active();
    void expect(activeSpy.called).to.be.true;
  });

  it('should register a provided propagator', () => {
    const inject = sinon.spy();
    const propagator: TextMapPropagator = {
      inject,
      extract: (ctx) => ctx,
      fields: () => [],
    };

    const result = initSDK({
      spanExporters: [spanExporter],
      propagator,
      defaultInstrumentationConfig: { 'document-load': { enabled: false } },
    });
    void expect(result).not.to.be.false;

    const carrier = {};
    propagation.inject(context.active(), carrier);
    void expect(inject.calledOnce).to.be.true;
  });

  it('should not initialize when an entry ignoreUrls is not an array', () => {
    const cases: Array<
      [string, NonNullable<SDKInitConfig['defaultInstrumentationConfig']>]
    > = [
      [
        'fetch',
        // @ts-expect-error: the type takes an array
        { fetch: { ignoreUrls: /collector/ } },
      ],
      [
        'xhr',
        // @ts-expect-error: the type takes an array
        { xhr: { ignoreUrls: 'https://example.com/v1/logs' } },
      ],
    ];
    for (const [entry, defaultInstrumentationConfig] of cases) {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const pageListeners = spyOnPageListeners();
      const result = initSDK({
        appID: 'app12',
        diagLogger,
        defaultInstrumentationConfig,
      });
      pageListeners.restore();

      void expect(result).to.be.false;
      expect(diagLogger.messages('error')).to.deep.equal([
        `failed to initialize the SDK: defaultInstrumentationConfig.${entry}.ignoreUrls must be an array`,
      ]);
      void expect(pageListeners.added()).to.be.false;
    }
  });

  it('should not initialize when an entry ignoreUrls has an item that is not a string or RegExp', () => {
    // A hole in a sparse array, as from a config built by index.
    const sparse: string[] = [];
    sparse[1] = 'https://example.com/v1/logs';
    const cases: Array<
      [string, NonNullable<SDKInitConfig['defaultInstrumentationConfig']>]
    > = [
      [
        'fetch.ignoreUrls[0]',
        // @ts-expect-error: an unset environment variable
        { fetch: { ignoreUrls: [undefined] } },
      ],
      [
        'xhr.ignoreUrls[1]',
        // @ts-expect-error: the type takes strings and RegExps
        { xhr: { ignoreUrls: ['https://example.com/v1/logs', 42] } },
      ],
      [
        'fetch.ignoreUrls[0]',
        // @ts-expect-error: the type takes strings and RegExps
        { fetch: { ignoreUrls: [new URL('https://example.com/(path')] } },
      ],
      ['xhr.ignoreUrls[0]', { xhr: { ignoreUrls: sparse } }],
    ];
    for (const [path, defaultInstrumentationConfig] of cases) {
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const result = initSDK({
        appID: 'app12',
        diagLogger,
        defaultInstrumentationConfig,
      });

      void expect(result).to.be.false;
      expect(diagLogger.messages('error')).to.deep.equal([
        `failed to initialize the SDK: defaultInstrumentationConfig.${path} must be a string or RegExp`,
      ]);
    }
  });

  it('should initialize when an entry ignoreUrls is null', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const result = initSDK({
      appID: 'app12',
      diagLogger,
      defaultInstrumentationConfig: {
        // @ts-expect-error: a JavaScript caller can pass null
        fetch: { ignoreUrls: null },
      },
    });

    void expect(result).not.to.be.false;
    expect(diagLogger.messages('error')).to.deep.equal([]);
  });

  it('should not initialize on restricted protocols', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const pageListeners = spyOnPageListeners();
    const result = initSDK({
      appID: 'app12',
      diagLogger,
      // we can't easily override window.location.protocol for this test, so
      // rely on the fact that it runs under http:
      restrictedProtocols: new Set(['http:']),
    });
    pageListeners.restore();
    void expect(result).to.be.false;
    void expect(pageListeners.added()).to.be.false;

    expect(diagLogger.messages('error')).to.have.lengthOf(1);
    expect(diagLogger.messages('error')[0]).to.equal(
      'failed to initialize the SDK: not initializing due to restricted protocol: http:',
    );
  });

  it('should not initialize on file protocol by default', () => {
    const spy = sinon.spy(Set.prototype, 'has').withArgs('http:');
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const result = initSDK({ appID: 'app12', diagLogger });

    // Faking the protocol as 'file:' would be a better test, but we can't easily override window.location.protocol, so
    // verify that the protocol was checked against the right default set
    expect(spy.getCall(0).thisValue).to.deep.equal(new Set(['file:']));
    void expect(result).not.to.be.false;
    expect(diagLogger.messages('error')).to.have.lengthOf(0);
  });

  it('should not initialize when CompressionStream is unavailable and sending to Embrace', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const originalCompressionStream = (globalThis as never)[
      'CompressionStream'
    ];
    delete (globalThis as never)['CompressionStream'];

    try {
      const result = initSDK({ appID: 'app12', diagLogger });
      void expect(result).to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(1);
      expect(diagLogger.messages('error')[0]).to.equal(
        'failed to initialize the SDK: CompressionStream is not supported in this browser and required for data compression.',
      );
    } finally {
      // Restore CompressionStream
      (globalThis as never)['CompressionStream'] = originalCompressionStream;
    }
  });

  it('should initialize when CompressionStream is unavailable but using custom exporters', () => {
    const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
    const originalCompressionStream = (globalThis as never)[
      'CompressionStream'
    ];
    delete (globalThis as never)['CompressionStream'];

    try {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        diagLogger,
      });
      void expect(result).not.to.be.false;

      expect(diagLogger.messages('error')).to.have.lengthOf(0);
    } finally {
      // Restore CompressionStream
      (globalThis as never)['CompressionStream'] = originalCompressionStream;
    }
  });

  describe('blocked storage', () => {
    let restoreStorage: (() => void) | undefined;

    afterEach(() => {
      restoreStorage?.();
      restoreStorage = undefined;
    });

    for (const name of ['localStorage', 'sessionStorage'] as const) {
      it(`should initialize when reading ${name} throws`, () => {
        restoreStorage = blockWindowStorage(name);
        const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });

        const result = initSDK({
          appID: 'app12',
          diagLogger,
          logLevel: DiagLogLevel.WARN,
        });

        void expect(result).not.to.be.false;
        expect(diagLogger.messages('error')).to.have.lengthOf(0);
        expect(diagLogger.messages('warn')).to.include(
          `${name} is not accessible; keeping its data in memory for this page`,
        );
      });
    }
  });

  describe('communication with Embrace', () => {
    it('should include the correct resource attributes', async () => {
      fakeFetchRespondWith('');

      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        resource: resourceFromAttributes({ r1: 'my-resource-attr' }),
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      const sessionPartId = session.getUserSessionManager().getSessionPartId();
      // EmbracePageManager sets the initial route from the current location
      // on construction (currententrychange never fires for the page's own
      // initial entry), so PageSpanProcessor stamps every span — including
      // the session-part span — with page attributes by default.
      const appSurfaceId = page.getCurrentPageId();
      session.endUserSession();

      // Needed to allow the transport to send its data off to fetch
      await new Promise((r) => setTimeout(r, 1));

      const headers = fakeFetchGetSpansRequestHeaders();
      expect((headers as Record<string, string>)['X-EM-AID']).to.equal('abc12');

      const body = fakeFetchGetSpansBody();

      void expect(body).not.to.be.null;
      const decompressedStream = new Response(body).body?.pipeThrough(
        new DecompressionStream('gzip'),
      );
      // translate from Uint8Array to string
      const text = await new Response(decompressedStream).text();
      const parsed = JSON.parse(text) as never;

      expect(parsed['resourceSpans']).to.have.lengthOf(1);
      const resourceSpan = parsed['resourceSpans'][0];
      const resource = resourceSpan['resource'];

      // Different test environments will include different values for the various browser.* attributes, test on a
      // subset here rather than the full object
      expect(resource).to.containSubset({
        attributes: [
          { key: 'service.name', value: { stringValue: 'embrace-web-sdk' } },
          { key: 'telemetry.sdk.language', value: { stringValue: 'webjs' } },
          {
            key: 'telemetry.sdk.name',
            value: { stringValue: 'embrace-web-sdk' },
          },
          { key: 'telemetry.sdk.version', value: { stringValue: SDK_VERSION } },
          { key: 'r1', value: { stringValue: 'my-resource-attr' } },
          { key: 'app_version', value: { stringValue: 'my-app-version' } },
          { key: 'app_framework', value: { intValue: 1 } },
          { key: 'sdk_version', value: { stringValue: SDK_VERSION } },
          { key: 'sdk_simple_version', value: { intValue: 1 } },
          { key: 'sdk_platform', value: { stringValue: 'web' } },
          {
            key: 'user_agent.original',
            value: { stringValue: window.navigator.userAgent },
          },
        ],
      });

      void expect(resourceSpan['scopeSpans']).not.to.be.undefined;
      // NavigationInstrumentation always registers its own scope alongside
      // the session-parts one, so look the latter up by name.
      expect(resourceSpan['scopeSpans']).to.have.lengthOf(2);
      const scopeSpan = (
        resourceSpan['scopeSpans'] as Array<{
          scope: { name: string };
          spans: ExportedSpan[];
        }>
      ).find((s) => s.scope.name === 'embrace-web-sdk-session-parts');
      void expect(scopeSpan).not.to.be.undefined;
      expect(scopeSpan?.spans).to.have.lengthOf(1);
      const sessionSpan = scopeSpan?.spans[0] as ExportedSpan;
      expect(sessionSpan['name']).to.be.equal('emb-session-part');

      const attrRecord = otlpAttrsToRecord(sessionSpan['attributes']);

      const userSessionId = attrRecord['emb.user_session_id'];
      const userSessionStartTs = attrRecord['emb.user_session_start_ts'];
      const sdkStartupDuration = attrRecord['emb.sdk_startup_duration'];
      const sdkLoadOriginOffset = attrRecord['emb.sdk_load_origin_offset'];
      const sdkInitOriginOffset = attrRecord['emb.sdk_init_origin_offset'];
      const browserUrlFull = attrRecord['browser.url.full'];
      const perfClockLag = attrRecord['emb.perf_clock_lag_ms'];
      const perfClockLagDelta = attrRecord['emb.perf_clock_lag_delta_ms'];

      expect(userSessionId)
        .to.be.a('string')
        .and.match(/^[0-9A-F]{32}$/);
      expect(sessionPartId).to.match(/^[0-9A-F]{32}$/);
      expect(userSessionStartTs).to.be.a('number').and.greaterThan(0);
      expect(sdkStartupDuration)
        .to.be.a('number')
        .and.greaterThan(0)
        .and.lessThan(100);
      // initSDK cannot run before the SDK's module has evaluated.
      expect(sdkLoadOriginOffset).to.be.a('number').and.at.least(0);
      expect(sdkInitOriginOffset)
        .to.be.a('number')
        .and.at.least(sdkLoadOriginOffset as number)
        .and.at.most(performance.now());
      expect(browserUrlFull).to.be.a('string').and.match(/^http/);
      expect(perfClockLag).to.be.a('number');
      expect(perfClockLagDelta).to.be.a('number');

      expect(attrRecord).to.deep.equal({
        'emb.type': 'ux.session_part',
        'emb.state': 'foreground',
        'emb.session_part_id': sessionPartId,
        'emb.session_part_start_reason': 'init',
        'emb.session_part_end_reason': 'user_session_ended',
        'emb.cold_start': true,
        'emb.is_visible': true,
        'emb.is_focused': true,
        'emb.page_load': true,
        'emb.is_final_session_part': 1,
        'emb.user_session_termination_reason': 'manual',
        'emb.user_session_id': userSessionId,
        'emb.user_session_previous_id': '',
        'emb.user_session_number': 1,
        'emb.user_session_part_index': 1,
        'emb.session_part_number': 1,
        'emb.user_session_start_ts': userSessionStartTs,
        'emb.user_session_max_duration_seconds': 43200,
        'emb.user_session_inactivity_timeout_seconds': 1800,
        'emb.user_session_foreground_inactivity_timeout_seconds': 1800,
        'emb.sdk_startup_duration': sdkStartupDuration,
        'emb.sdk_load_origin_offset': sdkLoadOriginOffset,
        'emb.sdk_init_origin_offset': sdkInitOriginOffset,
        'browser.url.full': browserUrlFull,
        'app.surface.id': appSurfaceId,
        'emb.perf_clock_lag_ms': perfClockLag,
        'emb.perf_clock_lag_delta_ms': perfClockLagDelta,
      });
    });

    it('should allow user resource to override service.name but not other SDK attributes', async () => {
      fakeFetchRespondWith('');

      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        resource: resourceFromAttributes({
          'service.name': 'my-custom-service',
          // Attempt to override non-overridable SDK attributes
          'telemetry.sdk.name': 'my-custom-sdk',
          app_framework: 99,
          sdk_platform: 'my-custom-platform',
        }),
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      session.endUserSession();

      // Needed to allow the transport to send its data off to fetch
      await new Promise((r) => setTimeout(r, 1));

      const body = fakeFetchGetSpansBody();
      void expect(body).not.to.be.null;
      const decompressedStream = new Response(body).body?.pipeThrough(
        new DecompressionStream('gzip'),
      );
      const text = await new Response(decompressedStream).text();
      const parsed = JSON.parse(text) as never;

      const resource = parsed['resourceSpans'][0]['resource'];
      expect(resource).to.containSubset({
        attributes: [
          // service.name is overridable — user value wins
          { key: 'service.name', value: { stringValue: 'my-custom-service' } },
          // All other SDK attributes are not overridable — SDK values win
          {
            key: 'telemetry.sdk.name',
            value: { stringValue: 'embrace-web-sdk' },
          },
          { key: 'app_framework', value: { intValue: 1 } },
          { key: 'sdk_platform', value: { stringValue: 'web' } },
        ],
      });
    });

    it('should export logs emitted at part end when the tab becomes hidden', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: {
          omit: new Set([
            '@opentelemetry/instrumentation-fetch',
            'document-load',
          ]),
        },
      });
      void expect(result).not.to.be.false;
      await new Promise((r) => setTimeout(r, 1));

      // Earlier tests leave their SDK instances' document listeners attached, so
      // the marker is emitted only by this instance's part end listener.
      const unsubscribe = session
        .getUserSessionManager()
        .addSessionPartEndedListener(() => {
          logs
            .getLogger('test-logger')
            .emit({ body: 'emitted-at-part-end', severityNumber: 9 });
        });

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        delete (document as { visibilityState?: unknown }).visibilityState;
        unsubscribe();
      }
      await new Promise((r) => setTimeout(r, 1));

      const exportedTexts = await Promise.all(
        fakeFetchGetLogsBodies().map((body) =>
          new Response(
            new Response(body).body?.pipeThrough(
              new DecompressionStream('gzip'),
            ),
          ).text(),
        ),
      );
      expect(
        exportedTexts.filter((text) => text.includes('emitted-at-part-end')),
      ).to.have.lengthOf(1);
    });

    it('should export logs emitted on hide by a listener an instrumentation adds in enable', async () => {
      fakeFetchRespondWith('');
      // Stands in for web-vitals, whose INP, CLS and LCP reports finalize in a
      // visibilitychange listener it adds in enable.
      class EmitOnHideInstrumentation extends FakeInstrumentation {
        public readonly onVisibilityChange = () => {
          if (document.visibilityState === 'hidden') {
            this.logger.emit({
              body: 'emitted-on-hide-from-enable',
              severityNumber: 9,
            });
          }
        };

        protected override _onEnable(): void {
          super._onEnable();
          document.addEventListener(
            'visibilitychange',
            this.onVisibilityChange,
          );
        }
      }
      const instrumentation = new EmitOnHideInstrumentation();
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        instrumentations: [instrumentation],
        defaultInstrumentationConfig: {
          omit: new Set([
            '@opentelemetry/instrumentation-fetch',
            'document-load',
          ]),
        },
      });
      void expect(result).not.to.be.false;
      await new Promise((r) => setTimeout(r, 1));

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      try {
        document.dispatchEvent(new Event('visibilitychange'));
      } finally {
        delete (document as { visibilityState?: unknown }).visibilityState;
        document.removeEventListener(
          'visibilitychange',
          instrumentation.onVisibilityChange,
        );
      }
      await new Promise((r) => setTimeout(r, 1));

      const exportedTexts = await Promise.all(
        fakeFetchGetLogsBodies().map((body) =>
          new Response(
            new Response(body).body?.pipeThrough(
              new DecompressionStream('gzip'),
            ),
          ).text(),
        ),
      );
      expect(
        exportedTexts.filter((text) =>
          text.includes('emitted-on-hide-from-enable'),
        ),
      ).to.have.lengthOf(1);
    });

    it('should not include unfinished spans ', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      embtrace.startSpan('my performance span').end();
      // shouldn't get exported
      embtrace.startSpan('my unfinished performance span');

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);

      expect(exportedSpans[0]['name']).to.be.equal('my performance span');
    });

    it('should apply a max on the number of spans recorded per session', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      // Capped at 1000 spans per session
      for (let i = 0; i < 1100; i++) {
        embtrace.startSpan(`my-span-${i.toString()}`).end();
      }

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1000);
      for (let i = 0; i < exportedSpans.length; i++) {
        expect(exportedSpans[i]['name']).to.equal(`my-span-${i.toString()}`);
      }

      fakeFetchResetHistory();

      session
        .getUserSessionManager()
        .startSessionPartInternal({ reason: 'init' });

      // Limit should be reset for the next session
      for (let i = 0; i < 100; i++) {
        embtrace.startSpan(`my-next-session-span-${i.toString()}`).end();
      }

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const nextSessionExportedSpans = await getLastSessionExportedSpans(0);
      expect(nextSessionExportedSpans).to.have.lengthOf(100);
      for (let i = 0; i < nextSessionExportedSpans.length; i++) {
        expect(nextSessionExportedSpans[i]['name']).to.equal(
          `my-next-session-span-${i.toString()}`,
        );
      }
    });

    it('should apply limits on the events of an individual span', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      const span = embtrace.startSpan('my-span');

      // Capped at 200 events per span
      for (let i = 0; i < 300; i++) {
        span.addEvent(`span-event-${i.toString()}`);
      }

      span.end();
      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);

      const exportedEvents = exportedSpans[0].events;
      expect(exportedEvents).to.have.lengthOf(200);

      for (let i = 0; i < exportedEvents.length; i++) {
        // Default OTel limiting of events drops the oldest events when the limit
        // is reached, because we went 100 over the limit that means we dropped the first 100:
        // https://github.com/open-telemetry/opentelemetry-js/blob/v3.0.0/packages/sdk-trace/src/Span.ts#L232
        const expected = i + 100;
        expect(exportedEvents[i]['name']).to.equal(
          `span-event-${expected.toString()}`,
        );
      }
    });

    it('should apply limits on the number of attributes of an individual span', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      const span = embtrace.startSpan('my-span');

      // Capped at 200 attributes per span
      for (let i = 0; i < 300; i++) {
        span.setAttribute(`span-attribute-${i.toString()}`, i.toString());
      }

      span.end();
      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);

      const exportedAttributes = exportedSpans[0].attributes;
      // 200 is the span attribute cap; four additional attributes are
      // written directly to span.attributes as the span ends, bypassing the
      // cap: emb.perf_clock_lag_delta_ms (EmbraceExtendedSpan), and from
      // later processors at onEnd browser.url.full (BrowserSpanProcessor),
      // app.surface.id (PageSpanProcessor — stamped on every span since
      // EmbracePageManager always has a current route) and
      // emb.perf_clock_lag_ms (PerfClockLagSpanProcessor). app.surface.name
      // is not stamped here: no router integration is wired up in this test,
      // so the route never gets a path.
      expect(exportedAttributes).to.have.lengthOf(204);

      // Only emb.type hits the cap via setAttribute at onStart (from startSpan's
      // attributes option). Non-part spans do not have session IDs. The
      // session-part span itself is the only span stamped, and correlation for
      // everything else happens server-side via the batched envelope. Newest
      // attributes are dropped when the limit is reached, so the first 199
      // span-attribute-N entries survive.
      expect(exportedAttributes[0].key).to.equal('emb.type');
      for (let i = 1; i < 200; i++) {
        const expected = i - 1;
        expect(exportedAttributes[i].key).to.equal(
          `span-attribute-${expected.toString()}`,
        );
        expect(exportedAttributes[i].value).to.deep.equal({
          stringValue: expected.toString(),
        });
      }
      const bypassKeys = exportedAttributes
        .slice(200)
        .map((a: { key: string }) => a.key);
      expect(bypassKeys).to.have.members([
        'browser.url.full',
        'app.surface.id',
        'emb.perf_clock_lag_ms',
        'emb.perf_clock_lag_delta_ms',
      ]);
    });

    it('should apply limits on the attributes of an individual span event', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      const span = embtrace.startSpan('my-span');
      const spanEventAttributes: Record<string, string> = {};

      // Capped at the OpenTelemetry default of 128 attributes per span event
      for (let i = 0; i < 200; i++) {
        spanEventAttributes[`span-event-attribute-${i.toString()}`] =
          i.toString();
      }

      span.addEvent('span-event', spanEventAttributes);
      span.end();
      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);

      const exportedEvents = exportedSpans[0].events;
      expect(exportedEvents).to.have.lengthOf(1);

      expect(exportedEvents[0].attributes).to.have.lengthOf(128);
    });

    it('should apply default data scrubbing to span and log url attribute values', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        logExporters: [logExporter],
        defaultInstrumentationConfig: {
          ...FETCH_AND_DOCUMENT_LOAD_OFF,
          ...NOISY_INSTRUMENTATIONS_OFF,
        },
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      embtrace
        .startSpan('my-span', {
          attributes: {
            'url.full':
              'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
            safe: 'some other attr',
          },
        })
        .end();

      log.message('my custom log', 'info', {
        attributes: {
          'url.path':
            'https://username:password@www.example.com/some/other/path',
          'url.query': 'foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
          safe: 'some other attr',
        },
      });

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      if (result) {
        await result.flush();
      }

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);
      expect(exportedSpans[0].attributes[0]).to.deep.equal({
        key: 'url.full',
        value: {
          stringValue:
            'https://example.com/some/path/?foo=bar&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
        },
      });
      expect(exportedSpans[0].attributes[1]).to.deep.equal({
        key: 'safe',
        value: {
          stringValue: 'some other attr',
        },
      });

      const finishedLogRecords = logExporter.getFinishedLogRecords();
      expect(finishedLogRecords).to.have.lengthOf(1);
      expect(finishedLogRecords[0].attributes['url.path']).to.be.equal(
        'https://REDACTED:REDACTED@www.example.com/some/other/path',
      );
      expect(finishedLogRecords[0].attributes['url.query']).to.be.equal(
        'foo=bar&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
      );
      expect(finishedLogRecords[0].attributes['safe']).to.be.equal(
        'some other attr',
      );
    });

    it('should allow default data scrubbing to be turned off', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        enableDefaultAttributeScrubbing: false,
        logExporters: [logExporter],
        defaultInstrumentationConfig: {
          ...FETCH_AND_DOCUMENT_LOAD_OFF,
          ...NOISY_INSTRUMENTATIONS_OFF,
        },
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      embtrace
        .startSpan('my-span', {
          attributes: {
            'url.full':
              'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
            safe: 'some other attr',
          },
        })
        .end();

      log.message('my custom log', 'info', {
        attributes: {
          'url.path':
            'https://username:password@www.example.com/some/other/path',
          'url.query': 'foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
          safe: 'some other attr',
        },
      });

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      if (result) {
        await result.flush();
      }

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);
      expect(exportedSpans[0].attributes[0]).to.deep.equal({
        key: 'url.full',
        value: {
          stringValue:
            'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
        },
      });
      expect(exportedSpans[0].attributes[1]).to.deep.equal({
        key: 'safe',
        value: {
          stringValue: 'some other attr',
        },
      });

      const finishedLogRecords = logExporter.getFinishedLogRecords();
      expect(finishedLogRecords).to.have.lengthOf(1);
      expect(finishedLogRecords[0].attributes['url.path']).to.be.equal(
        'https://username:password@www.example.com/some/other/path',
      );
      expect(finishedLogRecords[0].attributes['url.query']).to.be.equal(
        'foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
      );
      expect(finishedLogRecords[0].attributes['safe']).to.be.equal(
        'some other attr',
      );
    });

    it('should allow custom attribute scrubbers and query string tokens to be specified', async () => {
      fakeFetchRespondWith('');
      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        logExporters: [logExporter],
        attributeScrubbers: [
          { key: 'safe', scrub: (value) => `${value} ALTERED` },
        ],
        additionalQueryParamsToScrub: ['foo'],
        defaultInstrumentationConfig: {
          ...FETCH_AND_DOCUMENT_LOAD_OFF,
          ...NOISY_INSTRUMENTATIONS_OFF,
        },
      });
      void expect(result).not.to.be.false;

      // Needed to allow the browser detector resources to be grabbed
      await new Promise((r) => setTimeout(r, 1));

      embtrace
        .startSpan('my-span', {
          attributes: {
            'url.full':
              'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
            safe: 'some other attr',
          },
        })
        .end();

      log.message('my custom log', 'info', {
        attributes: {
          'url.path':
            'https://username:password@www.example.com/some/other/path',
          'url.query': 'foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
          safe: 'some other attr',
        },
      });

      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      if (result) {
        await result.flush();
      }

      const exportedSpans = await getLastSessionExportedSpans(0);
      expect(exportedSpans).to.have.lengthOf(1);
      expect(exportedSpans[0].attributes[0]).to.deep.equal({
        key: 'url.full',
        value: {
          stringValue:
            'https://example.com/some/path/?foo=REDACTED&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
        },
      });
      expect(exportedSpans[0].attributes[1]).to.deep.equal({
        key: 'safe',
        value: {
          stringValue: 'some other attr ALTERED',
        },
      });

      const finishedLogRecords = logExporter.getFinishedLogRecords();
      expect(finishedLogRecords).to.have.lengthOf(1);
      expect(finishedLogRecords[0].attributes['url.path']).to.be.equal(
        'https://REDACTED:REDACTED@www.example.com/some/other/path',
      );
      expect(finishedLogRecords[0].attributes['url.query']).to.be.equal(
        'foo=REDACTED&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
      );
      expect(finishedLogRecords[0].attributes['safe']).to.be.equal(
        'some other attr ALTERED',
      );
    });

    it('should refresh the remote config using Embrace if not dynamic config manager is provided', () => {
      fakeFetchRespondWith(
        JSON.stringify({
          threshold: 90,
        }),
      );

      const result = initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      void expect(fakeFetchWasCalled()).to.be.true;
      expect(fakeFetchGetConfigUrl()).to.contain(
        'https://a-abc12.config.emb-api.com/v2/config?appId=abc12&osVersion=1&appVersion=my-app-version&deviceId=',
      );
    });

    it('should refresh the remote config using the template app version if one is not provided', () => {
      fakeFetchRespondWith(
        JSON.stringify({
          threshold: 90,
        }),
      );

      const result = initSDK({
        appID: 'abc12',
        defaultInstrumentationConfig: FETCH_AND_DOCUMENT_LOAD_OFF,
      });
      void expect(result).not.to.be.false;

      void expect(fakeFetchWasCalled()).to.be.true;
      expect(fakeFetchGetConfigUrl()).to.contain(
        'https://a-abc12.config.emb-api.com/v2/config?appId=abc12&osVersion=1&appVersion=EmbIOAppVersionX.X.X&deviceId=',
      );
    });

    it('should disable the SDK', () => {
      const noOpLogManager = new NoOpLogManager();
      const noOpTraceManager = new NoOpTraceManager();
      const noOpUserSessionManager = new NoOpUserSessionManager();
      const noOpUserManager = new NoOpUserManager();

      log.setGlobalLogManager(noOpLogManager);
      embtrace.setGlobalTraceManager(noOpTraceManager);
      session.setGlobalUserSessionManager(noOpUserSessionManager);
      user.setGlobalUserManager(noOpUserManager);

      const myCustomConfigManager: DynamicConfigManager = {
        refreshRemoteConfig: sinon.stub(),
        setConfig: sinon.stub(),
        getConfig: () => ({
          samplingPct: 0,
        }),
      };

      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });
      const pageListeners = spyOnPageListeners();
      const result = initSDK({
        appID: 'abc12',
        diagLogger,
        logLevel: DiagLogLevel.DEBUG,
        dynamicSDKConfigManager: myCustomConfigManager,
        logExporters: [logExporter],
        spanExporters: [spanExporter],
      });
      pageListeners.restore();
      void expect(result).to.be.false;
      void expect(pageListeners.added()).to.be.false;
      expect(diagLogger.messages('debug')).to.be.deep.equal([
        'No existing app instance ID found in session storage, creating a new one',
        'SDK is disabled, skipping initialization.',
      ]);

      // All public APIs should be no-ops and not throw errors
      // Test a few no-op public APIs, this should be covered in other tests but
      // is worth double-checking that we're not registering any manager
      expect(() => {
        const currentContext = context.active();

        // trace
        embtrace.getSpan(currentContext);
        embtrace.setSpan(currentContext, embtrace.startSpan('Test Span'));
        const span = embtrace.startSpan('Test Span');
        void expect(span.isRecording()).to.be.false;
        span.addEvent('Test Event');
        span.setAttribute('Test Attribute', 'Test Value');
        span.fail();
        span.end();

        // log
        log.message('Test Log', 'info');
        log.logException(new Error('Test Error'));

        // user
        user.setUserId('test-user-id');
        user.clearUserId();
        user.getEmbraceUserId();

        // user session
        session.getUserSessionId();
        session.getSessionPartSpan();
        session.getUserSessionStartTime();
        session.addProperty('r1', 'my-resource-attr');
        session.removeProperty('r2');
      }).to.not.throw();

      expect(logExporter.getFinishedLogRecords()).to.have.lengthOf(0);
      expect(spanExporter.getFinishedSpans()).to.have.lengthOf(0);
    });
  });

  describe('soft navigation correlation', () => {
    it('does not stamp correlation attributes when soft-nav is turned off', async () => {
      fakeFetchRespondWith('');
      initSDK({
        appID: 'abc12',
        appVersion: 'my-app-version',
        defaultInstrumentationConfig: {
          ...FETCH_AND_DOCUMENT_LOAD_OFF,
          'soft-navigation-performance': { enabled: false },
        },
      });
      await new Promise((r) => setTimeout(r, 1));

      const base = Date.now();
      const softNav = embtrace.startSpan('Soft Navigation', {
        startTime: base + 900,
        attributes: { 'emb.soft_navigation.source': 'polyfill' },
      });
      softNav.end(base + 2000);
      session
        .getUserSessionManager()
        .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

      const exportedSpans = await getLastSessionExportedSpans(0);
      const softNavSpan = exportedSpans.find(
        (s: { name: string }) => s.name === 'Soft Navigation',
      );
      const spanIdsAttr = softNavSpan?.attributes.find(
        (a: { key: string }) => a.key === 'emb.soft_navigation.span_ids',
      );
      void expect(spanIdsAttr).to.be.undefined;
    });
  });

  describe('console logging', () => {
    let consoleErrorStub: SinonStub;
    let consoleWarnStub: SinonStub;
    let consoleInfoStub: SinonStub;
    let setLoggerStub: SinonStub;

    beforeEach(() => {
      consoleErrorStub = sinon.stub();
      consoleWarnStub = sinon.stub();
      consoleInfoStub = sinon.stub();
      setLoggerStub = stubDiagLoggerMethods({
        error: consoleErrorStub,
        warn: consoleWarnStub,
        info: consoleInfoStub,
      });
    });

    afterEach(() => {
      setLoggerStub.restore();
    });

    it('should allow sending info level logs to the console', () => {
      const result = initSDK({ appID: 'abc12', logLevel: DiagLogLevel.INFO });
      void expect(result).not.to.be.false;
      const diagLogger = diag.createComponentLogger({ namespace: 'testing' });

      diagLogger.info('info');
      diagLogger.warn('warning');
      diagLogger.error('error');

      void expect(consoleInfoStub).to.have.callCount(2);
      void expect(
        consoleInfoStub.calledWith(
          'embrace-sdk',
          'successfully initialized the SDK',
        ),
      ).to.be.true;
      void expect(consoleInfoStub.calledWith('testing', 'info')).to.be.true;
      void expect(consoleWarnStub.calledOnce).to.be.true;
      void expect(consoleErrorStub.calledOnce).to.be.true;
    });

    it('should allow sending warning level logs to the console', () => {
      const result = initSDK({ appID: 'abc12', logLevel: DiagLogLevel.WARN });
      void expect(result).not.to.be.false;
      const diagLogger = diag.createComponentLogger({ namespace: 'testing' });

      diagLogger.info('info');
      diagLogger.warn('warning');
      diagLogger.error('error');

      void expect(consoleInfoStub.called).to.be.false;
      void expect(consoleWarnStub.calledOnce).to.be.true;
      void expect(consoleErrorStub.calledOnce).to.be.true;
    });

    it('should default to error level logging', () => {
      const result = initSDK({ appID: 'abc12' });
      void expect(result).not.to.be.false;
      const diagLogger = diag.createComponentLogger({ namespace: 'testing' });

      diagLogger.info('info');
      diagLogger.warn('warning');
      diagLogger.error('error');

      void expect(consoleInfoStub.called).to.be.false;
      void expect(consoleWarnStub.called).to.be.false;
      void expect(consoleErrorStub.calledOnce).to.be.true;
    });
  });

  describe('diagLogger', () => {
    it('should receive the diagnostics of other components', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'testing' });

      const result = initSDK({ appID: 'abc12', diagLogger });
      void expect(result).not.to.be.false;
      diag.createComponentLogger({ namespace: 'testing' }).error('error');

      expect(diagLogger.messages('error')).to.deep.equal(['error']);
    });

    it('should receive only the diagnostics at logLevel and above', () => {
      const diagLogger = setupTestDiagLogger({ namespace: 'testing' });

      const result = initSDK({
        appID: 'abc12',
        diagLogger,
        logLevel: DiagLogLevel.WARN,
      });
      void expect(result).not.to.be.false;
      const testingLogger = diag.createComponentLogger({
        namespace: 'testing',
      });
      testingLogger.info('info');
      testingLogger.warn('warning');
      testingLogger.error('error');

      expect(diagLogger.messages('info')).to.deep.equal([]);
      expect(diagLogger.messages('warn')).to.deep.equal(['warning']);
      expect(diagLogger.messages('error')).to.deep.equal(['error']);
    });

    it('should not recurse when the diagLogger writes back to the global diag', () => {
      // The diagLogger default with 2.x. Installed as the global logger, it calls itself.
      const result = initSDK({
        appID: 'abc12',
        diagLogger: diag.createComponentLogger({ namespace: 'customer' }),
      });
      void expect(result).not.to.be.false;

      const testingLogger = diag.createComponentLogger({
        namespace: 'testing',
      });
      expect(() => {
        testingLogger.error('first error');
        testingLogger.error('second error');
      }).to.not.throw();
    });
  });

  describe('multiple invocations', () => {
    let consoleErrorStub: SinonStub;
    let consoleWarnStub: SinonStub;
    let setLoggerStub: SinonStub;

    beforeEach(() => {
      consoleErrorStub = sinon.stub();
      consoleWarnStub = sinon.stub();
      setLoggerStub = stubDiagLoggerMethods({
        error: consoleErrorStub,
        warn: consoleWarnStub,
      });
    });

    afterEach(() => {
      setLoggerStub.restore();
    });

    it('should not cause the SDK to be initialized multiple times', () => {
      const testWebVitalListeners = installTestWebVitalListeners();

      const result1 = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        logLevel: DiagLogLevel.WARN,
        defaultInstrumentationConfig: {
          'web-vital': { enabled: false },
        },
      });
      void expect(result1).not.to.be.false;
      void expect(testWebVitalListeners.clsStub.called).to.be.false;

      // 2nd invocation does not turn the web vital instrumentation off, this should be ignored since only the first
      // invocation initialized the SDK
      const result2 = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
      });
      void expect(result2).not.to.be.false;
      void expect(testWebVitalListeners.clsStub.called).to.be.false;

      void expect(
        consoleWarnStub.calledWith(
          'embrace-sdk',
          'SDK has already been successfully initialized, skipping this invocation of initSDK',
        ),
      ).to.be.true;
    });

    it('should still initialize the SDK if previous init calls were not successful', () => {
      const testWebVitalListeners = installTestWebVitalListeners();

      const result1 = initSDK({
        appID: 'invalid',
        logExporters: [logExporter],
        spanExporters: [spanExporter],
        logLevel: DiagLogLevel.WARN,
        defaultInstrumentationConfig: {
          'web-vital': { enabled: false },
        },
      });
      void expect(result1).to.be.false;
      void expect(testWebVitalListeners.clsStub.called).to.be.false;
      void expect(
        consoleWarnStub.calledWith(
          'embrace-sdk',
          'failed to initialize the SDK: appID should be 5 characters long',
        ),
      ).to.be.false;

      // 2nd invocation does not turn the web vital instrumentation off, this should take effect since the first
      // invocation failed to initialize the SDK
      const result2 = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
      });
      void expect(result2).not.to.be.false;
      // Called twice, one for the actual reports and one for the urlAttribution
      void expect(testWebVitalListeners.clsStub.calledTwice).to.be.true;

      void expect(
        consoleWarnStub.calledWith(
          'embrace-sdk',
          'SDK has already been successfully initialized, skipping this invocation of initSDK',
        ),
      ).to.be.false;
    });
  });

  describe('Network span forwarding', () => {
    let clock: sinon.SinonFakeTimers;
    let xhrStub: SinonStub;

    beforeEach(() => {
      xhrStub = sinon.stub(window.XMLHttpRequest.prototype, 'send');
      clock = sinon.useFakeTimers();
    });

    afterEach(() => {
      xhrStub.restore();
      clock.restore();
      propagation.disable();
    });

    const BASE_CONFIG: SDKInitConfig = {
      appID: 'abc12',
      appVersion: 'my-app-version',
      defaultInstrumentationConfig: {
        // Document load instrumentation generates a bunch of spans in this test environment
        'document-load': { enabled: false },
      },
      dynamicSDKConfigManager: {
        refreshRemoteConfig: sinon.stub(),
        setConfig: sinon.stub(),
        getConfig: () => ({
          samplingPct: 100,
          networkSpansForwardingThreshold: 100,
        }),
      },
    };

    type NSFTest = {
      name: string;
      sdkConfig: SDKInitConfig;
      networkType: 'fetch' | 'xhr';
      expectInjection: boolean;
    };

    const tests: NSFTest[] = [
      {
        name: 'should inject the header and add the correct span attribute when enabled using fetch',
        sdkConfig: BASE_CONFIG,
        networkType: 'fetch',
        expectInjection: true,
      },
      {
        name: 'should inject the header and add the correct span attribute when enabled using xhr',
        sdkConfig: BASE_CONFIG,
        networkType: 'xhr',
        expectInjection: true,
      },
      {
        name: 'should not do the injection with fetch when the feature has been blocked through local config',
        sdkConfig: {
          ...BASE_CONFIG,
          blockNetworkSpanForwarding: true,
        },
        networkType: 'fetch',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with xhr when the feature has been blocked through local config',
        sdkConfig: {
          ...BASE_CONFIG,
          blockNetworkSpanForwarding: true,
        },
        networkType: 'xhr',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with fetch when the feature is not enabled through dynamic config',
        sdkConfig: {
          ...BASE_CONFIG,
          dynamicSDKConfigManager: {
            refreshRemoteConfig: sinon.stub(),
            setConfig: sinon.stub(),
            getConfig: () => ({
              samplingPct: 100,
              networkSpansForwardingThreshold: 0,
            }),
          },
        },
        networkType: 'fetch',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with xhr when the feature is not enabled through dynamic config',
        sdkConfig: {
          ...BASE_CONFIG,
          dynamicSDKConfigManager: {
            refreshRemoteConfig: sinon.stub(),
            setConfig: sinon.stub(),
            getConfig: () => ({
              samplingPct: 100,
              networkSpansForwardingThreshold: 0,
            }),
          },
        },
        networkType: 'xhr',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with fetch by default',
        sdkConfig: {
          ...BASE_CONFIG,
          dynamicSDKConfigManager: undefined,
        },
        networkType: 'fetch',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with xhr by default',
        sdkConfig: {
          ...BASE_CONFIG,
          dynamicSDKConfigManager: undefined,
        },
        networkType: 'xhr',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with fetch when there is an unsupported config',
        sdkConfig: {
          ...BASE_CONFIG,
          propagator: new CompositePropagator(),
        },
        networkType: 'fetch',
        expectInjection: false,
      },
      {
        name: 'should not do the injection with xhr when there is an unsupported config',
        sdkConfig: {
          ...BASE_CONFIG,
          propagator: new CompositePropagator(),
        },
        networkType: 'xhr',
        expectInjection: false,
      },
    ];

    tests.forEach((test) => {
      it(test.name, async () => {
        const result = initSDK(test.sdkConfig);
        void expect(result).not.to.be.false;

        // Wipe any initial calls made from refreshRemoteConfig()
        fetchStub.resetHistory();

        const sentHeaders: [string, string][] = [];
        if (test.networkType === 'fetch') {
          await fetch('something');
          clock.tick(1000);

          const headers = (fetchStub.lastCall.args[1] as RequestInit)
            .headers as Headers;
          sentHeaders.push(...headers.entries());
        } else {
          const req = new XMLHttpRequest();
          const setHeaderStub = sinon.stub(req, 'setRequestHeader');
          req.open('GET', 'something', true);
          req.send();
          req.dispatchEvent(new ProgressEvent('load'));
          clock.tick(1000);

          sentHeaders.push(...setHeaderStub.args);
        }

        session
          .getUserSessionManager()
          .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

        // Need to restore the clock here so that the setTimeout in `getLastSessionExportedSpans` works
        clock.restore();
        const exportedSpans = await getLastSessionExportedSpans(0, {
          name:
            test.networkType === 'fetch'
              ? '@opentelemetry/instrumentation-fetch'
              : '@opentelemetry/instrumentation-xml-http-request',
          version: ANY_VERSION,
        });
        expect(exportedSpans).to.have.lengthOf(1);
        const networkSpan = exportedSpans[0];
        const expectedTraceparent = `00-${networkSpan.traceId}-${networkSpan.spanId}-01`;

        expect(networkSpan.name).to.be.equal('GET');
        const w3cTraceparentValues = networkSpan.attributes
          .filter((attr) => attr.key === 'emb.w3c_traceparent')
          .map((attr) => attr.value.stringValue);
        expect(w3cTraceparentValues).to.deep.equal(
          test.expectInjection ? [expectedTraceparent] : [],
        );
        expect(sentHeaders).to.deep.equal(
          test.expectInjection ? [['traceparent', expectedTraceparent]] : [],
        );
      });
    });
  });

  describe('browser.url.full on a soft navigation', () => {
    it("stamps the outgoing URL on the session part, route span and part-end logs the navigation ends, and the next URL on the new part's", async () => {
      const startUrl = window.location.href;
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
      });
      if (!result) {
        throw new Error('initSDK failed');
      }

      const userSessionManager = result.session as UserSessionManagerInternal;
      userSessionManager.addSessionPartEndedListener(() => {
        result.log.message('session part ended', 'info', {
          includeStacktrace: false,
        });
      });

      try {
        // Query and hash only, so the test page's path stays the same.
        window.history.pushState(
          null,
          '',
          `${window.location.pathname}${window.location.search}&step=2#details`,
        );
        const nextUrl = window.location.href;
        userSessionManager.endSessionPartInternal({ reason: 'background' });
        await result.flush();

        const urlsByType = (type: string) =>
          spanExporter
            .getFinishedSpans()
            .filter((span) => span.attributes['emb.type'] === type)
            .map((span) => span.attributes['browser.url.full']);
        expect(urlsByType('ux.session_part')).to.deep.equal([
          startUrl,
          nextUrl,
        ]);
        expect(urlsByType('ux.surface')).to.deep.equal([startUrl, nextUrl]);

        const partEndLogUrls = logExporter
          .getFinishedLogRecords()
          .filter((log) => log.body === 'session part ended')
          .map((log) => [
            log.attributes['browser.url.full'],
            log.attributes['url.full'],
          ]);
        expect(partEndLogUrls).to.deep.equal([
          [startUrl, startUrl],
          [nextUrl, nextUrl],
        ]);
      } finally {
        window.history.replaceState(null, '', startUrl);
      }
    });
  });

  describe('SDK zero time reset listeners', () => {
    it('advances the SDK zero time when the browser fires pageshow', () => {
      const result = initSDK({
        logExporters: [logExporter],
        spanExporters: [spanExporter],
      });
      void expect(result).not.to.be.false;

      const perf = new OTelPerformanceManager();
      const zeroTimeBefore = perf.getZeroTime();

      window.dispatchEvent(new Event('pageshow'));

      expect(perf.getZeroTime()).to.be.greaterThan(zeroTimeBefore);
    });
  });

  describe('ignoreFocusForSessionParts', () => {
    afterEach(() => {
      sinon.restore();
    });

    it('starts a session part at init in an unfocused window', () => {
      sinon.stub(document, 'hasFocus').returns(false);

      const result = initSDK({
        spanExporters: [spanExporter],
        ignoreFocusForSessionParts: true,
      });
      if (!result) {
        throw new Error('SDK failed to initialize');
      }

      void expect(
        (result.session as UserSessionManagerInternal).getSessionPartId(),
      ).to.not.be.null;
    });

    it('starts no session part at init in an unfocused window by default', () => {
      sinon.stub(document, 'hasFocus').returns(false);

      const result = initSDK({ spanExporters: [spanExporter] });
      if (!result) {
        throw new Error('SDK failed to initialize');
      }

      void expect(
        (result.session as UserSessionManagerInternal).getSessionPartId(),
      ).to.be.null;
    });
  });

  it('should pass the managers behind the global APIs to every default Embrace instrumentation', () => {
    const enable = sinon.spy(EmbraceInstrumentationBase.prototype, 'enable');
    try {
      const result = initSDK({ spanExporters: [spanExporter] });

      if (!result) {
        throw new Error('SDK failed to initialize');
      }
      const depsPerInstrumentation = new Set(enable.args.map(([deps]) => deps));
      expect(depsPerInstrumentation.size).to.equal(1);
      const [deps] = depsPerInstrumentation;
      expect(deps?.userSessionManager).to.equal(result.session);
      expect(deps?.userSessionManager).to.equal(
        (
          session.getUserSessionManager() as ProxyUserSessionManager
        ).getDelegate(),
      );
      expect(deps?.logManager).to.equal(result.log);
      expect(deps?.logManager).to.equal(
        (log.getLogManager() as ProxyLogManager).getDelegate(),
      );
      expect(deps?.pageManager).to.equal(result.page);
    } finally {
      enable.restore();
    }
  });
});

describe('isolated instances', () => {
  let spanExporter: InMemorySpanExporter;
  let logExporter: InMemoryLogRecordExporter;

  beforeEach(() => {
    spanExporter = new InMemorySpanExporter();
    logExporter = new InMemoryLogRecordExporter();
    localStorage.clear();
    sessionStorage.clear();
    fakeFetchInstall();
  });

  afterEach(() => {
    fakeFetchRestore();
  });

  // Poll for localStorage keys to be set, avoiding flaky fixed timeouts
  const waitForLocalStorageKeys = async (
    keys: string[],
    timeout = 1000,
  ): Promise<void> => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (keys.every((key) => localStorage.getItem(key) !== null)) {
        return;
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    const missing = keys.filter((key) => localStorage.getItem(key) === null);
    throw new Error(
      `Timed out waiting for localStorage keys: ${missing.join(', ')}`,
    );
  };

  it('should allow multiple isolated instances', () => {
    const firstSDKInstance = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      registerGlobally: false,
    });

    const secondSDKInstance = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      registerGlobally: false,
    });

    void expect(firstSDKInstance).not.to.be.false;
    void expect(secondSDKInstance).not.to.be.false;
    void expect(firstSDKInstance).to.not.equal(secondSDKInstance);
  });

  it('should not register any provider globally', async () => {
    const result = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      registerGlobally: false,
      // The instance's own default instrumentations emit on their own schedule,
      // so leaving them on makes a zero-signal assertion depend on whether they
      // emit before or after the flush.
      defaultInstrumentationConfig: {
        'document-load': { enabled: false },
        loaf: { enabled: false },
        'web-vital': { enabled: false },
        'max-scroll-depth': { enabled: false },
      },
    });

    void expect(result).not.to.be.false;

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    const tracer = trace.getTracer('test-tracer');
    const span = tracer.startSpan('test-span');
    span.end();

    await result.flush();

    expect(spanExporter.getFinishedSpans()).to.have.lengthOf(0);

    const logger = logs.getLogger('test-logger');
    logger.emit({
      body: 'test log',
      severityNumber: SeverityNumber.INFO,
    });

    await result.flush();

    expect(logExporter.getFinishedLogRecords()).to.have.lengthOf(0);

    // Public path must be a no-op against the unregistered global.
    session.endUserSession();
    // Internal path through the proxy's underlying manager is also a no-op.
    session
      .getUserSessionManager()
      .endSessionPartInternal({ reason: 'web_foreground_inactivity' });
    session
      .getUserSessionManager()
      .startSessionPartInternal({ reason: 'web_activity' });
    session
      .getUserSessionManager()
      .endSessionPartInternal({ reason: 'web_foreground_inactivity' });

    await result.flush();

    expect(spanExporter.getFinishedSpans()).to.have.lengthOf(0);
  });

  it('should export the dom-state view snapshot for an isolated instance', async () => {
    const isolatedLogExporter = new InMemoryLogRecordExporter();
    const result = initSDK({
      logExporters: [isolatedLogExporter],
      registerGlobally: false,
      defaultInstrumentationConfig: {
        'document-load': { enabled: false },
        loaf: { enabled: false },
        'web-vital': { enabled: false },
        'max-scroll-depth': { enabled: false },
      },
    });

    void expect(result).not.to.be.false;

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    // The snapshot is captured when the instrumentation attaches (this page has
    // already loaded) and held until a part ends, so end the instance's user
    // session to flush it.
    const sessionPartId = (
      result.session as UserSessionManagerInternal
    ).getSessionPartId();
    void expect(sessionPartId).not.to.be.null;
    result.session.endUserSession();
    await result.flush();

    const record = isolatedLogExporter
      .getFinishedLogRecords()
      .find((r) => r.eventName === 'dom-state');

    // The view snapshot must reach this instance's own exporter even though its
    // logger provider is only wired onto the instrumentation after construction.
    void expect(record).not.to.be.undefined;
    expect(record?.attributes['dom_state.images_above_fold.count']).to.be.a(
      'number',
    );
    // The part id is set at capture. Hold-and-flush exists so the user session
    // and page correlation stamped at emit still match that part at send time.
    expect(record?.attributes['emb.session_part_id']).to.equal(sessionPartId);
  });

  it('should deliver telemetry emitted inside _onEnable to the instance exporters', async () => {
    class EmitOnEnableInstrumentation extends FakeInstrumentation {
      protected override _onEnable(): void {
        super._onEnable();
        this.emit();
      }
    }
    const isolatedLogExporter = new InMemoryLogRecordExporter();
    const isolatedSpanExporter = new InMemorySpanExporter();
    const result = initSDK({
      logExporters: [isolatedLogExporter],
      spanExporters: [isolatedSpanExporter],
      instrumentations: [new EmitOnEnableInstrumentation()],
      registerGlobally: false,
      defaultInstrumentationConfig: { 'web-vital': { enabled: false } },
    });

    void expect(result).not.to.be.false;

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    await result.flush();

    // initSDK passes this instance's providers to enable(), so anything
    // emitted inside _onEnable records here rather than on the API's no-op
    // providers. Independent of any default instrumentation.
    expect(
      isolatedLogExporter.getFinishedLogRecords().map((record) => record.body),
    ).to.include('my log');
    expect(
      isolatedSpanExporter.getFinishedSpans().map((span) => span.name),
    ).to.include('my span');
  });

  it('should pass the configured propagator to instrumentations under registerGlobally: false', () => {
    class PropagatorRecordingInstrumentation extends FakeInstrumentation {
      public propagatorAtEnable: TextMapPropagator | undefined;

      protected override _onEnable(): void {
        super._onEnable();
        this.propagatorAtEnable = this.propagator;
      }
    }
    const propagator: TextMapPropagator = {
      inject: () => {},
      extract: (ctx) => ctx,
      fields: () => [],
    };
    const instrumentation = new PropagatorRecordingInstrumentation();

    const result = initSDK({
      spanExporters: [spanExporter],
      propagator,
      instrumentations: [instrumentation],
      registerGlobally: false,
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    expect(instrumentation.propagatorAtEnable).to.equal(propagator);
  });

  it('should pass the instance managers to an Embrace instrumentation in the instrumentations option under registerGlobally: false', () => {
    const instrumentation = new FakeInstrumentation();

    const result = initSDK({
      spanExporters: [spanExporter],
      instrumentations: [instrumentation],
      registerGlobally: false,
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    if (!result) {
      throw new Error('SDK failed to initialize');
    }
    expect(instrumentation.managers.userSessionManager()).to.equal(
      result.session,
    );
    expect(instrumentation.managers.logManager()).to.equal(result.log);
    expect(instrumentation.managers.pageManager()).to.equal(result.page);

    const startCount = instrumentation.startCount;
    (result.session as UserSessionManagerInternal).endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    (result.session as UserSessionManagerInternal).startSessionPartInternal({
      reason: 'web_activity',
    });
    expect(instrumentation.startCount).to.equal(startCount + 1);
  });

  it('should pass only the providers and propagator to other instrumentations in the instrumentations option', () => {
    const enable = sinon.spy();
    const instrumentation: Instrumentation = {
      instrumentationName: 'OtherInstrumentation',
      enable,
      disable: () => {},
      isEnabled: () => enable.called,
    };

    const result = initSDK({
      spanExporters: [spanExporter],
      instrumentations: [instrumentation],
      registerGlobally: false,
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;
    expect(enable.callCount).to.equal(1);
    expect(Object.keys(enable.firstCall.args[0])).to.have.members([
      'tracerProvider',
      'loggerProvider',
      'propagator',
    ]);
  });

  it('should pass the instance managers to every default Embrace instrumentation under registerGlobally: false', () => {
    const enable = sinon.spy(EmbraceInstrumentationBase.prototype, 'enable');
    try {
      const result = initSDK({
        spanExporters: [spanExporter],
        registerGlobally: false,
      });

      if (!result) {
        throw new Error('SDK failed to initialize');
      }
      expect(enable.callCount).to.be.greaterThan(0);
      const depsPerInstrumentation = new Set(enable.args.map(([deps]) => deps));
      expect(depsPerInstrumentation.size).to.equal(1);
      const [deps] = depsPerInstrumentation;
      expect(deps?.userSessionManager).to.equal(result.session);
      expect(deps?.logManager).to.equal(result.log);
      expect(deps?.pageManager).to.equal(result.page);
      void expect(deps?.perf).to.exist;

      // The user session manager resets its own limit manager when a session
      // part ends, so the instrumentations must share that one.
      const reset = sinon.spy(EmbraceLimitManager.prototype, 'reset');
      try {
        (result.session as UserSessionManagerInternal).endSessionPartInternal({
          reason: 'web_foreground_inactivity',
        });
        expect(reset.thisValues).to.include(deps?.limitManager);
      } finally {
        reset.restore();
      }
    } finally {
      enable.restore();
    }
  });

  it('should pass Embrace instrumentations a scrubURL that applies the default scrubbers', () => {
    const enable = sinon.spy(EmbraceInstrumentationBase.prototype, 'enable');
    try {
      initSDK({
        spanExporters: [spanExporter],
        registerGlobally: false,
        additionalQueryParamsToScrub: ['session'],
      });

      const [deps] = enable.firstCall.args;
      expect(
        deps?.scrubURL?.(
          'https://user:pass@example.com/app.js?token=a&session=b&keep=1',
        ),
      ).to.equal(
        'https://REDACTED:REDACTED@example.com/app.js?token=REDACTED&session=REDACTED&keep=1',
      );
    } finally {
      enable.restore();
    }
  });

  it('should pass Embrace instrumentations no scrubURL when default scrubbing is turned off', () => {
    const enable = sinon.spy(EmbraceInstrumentationBase.prototype, 'enable');
    try {
      initSDK({
        spanExporters: [spanExporter],
        registerGlobally: false,
        enableDefaultAttributeScrubbing: false,
      });

      void expect(enable.firstCall.args[0]?.scrubURL).to.be.undefined;
    } finally {
      enable.restore();
    }
  });

  it('should record fetch spans into the instance exporter under registerGlobally: false', async () => {
    const isolatedSpanExporter = new InMemorySpanExporter();
    const result = initSDK({
      spanExporters: [isolatedSpanExporter],
      registerGlobally: false,
      defaultInstrumentationConfig: WEB_VITAL_AND_DOCUMENT_LOAD_OFF,
    });

    void expect(result).not.to.be.false;

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    // Upstream ends the span after a fixed wait for the resource timing entry.
    // The stub's default response has no body on purpose: with one, upstream
    // ends the span only after reading it, past the tick below.
    const clock = sinon.useFakeTimers();
    try {
      await fetch('something');
      clock.tick(1000);
    } finally {
      clock.restore();
    }
    await result.flush();

    // The fetch instrumentation is constructed with enabled: false and started
    // by registerInstrumentations once this instance's tracer provider is
    // attached, so its spans record here rather than on the API's no-op tracer.
    const fetchSpans = isolatedSpanExporter
      .getFinishedSpans()
      .filter(
        (span) =>
          span.instrumentationScope.name ===
          '@opentelemetry/instrumentation-fetch',
      );
    expect(fetchSpans).to.have.lengthOf(1);
    expect(fetchSpans[0].name).to.equal('GET');
  });

  it('should export the document load spans for an isolated instance', async () => {
    const isolatedSpanExporter = new InMemorySpanExporter();
    const result = initSDK({
      spanExporters: [isolatedSpanExporter],
      registerGlobally: false,
      defaultInstrumentationConfig: { 'web-vital': { enabled: false } },
    });

    void expect(result).not.to.be.false;

    if (!result) {
      throw new Error('SDK failed to initialize');
    }

    await result.flush();

    // This page has already loaded, so the spans are recorded while initSDK
    // enables the instrumentation. They must reach this instance's own
    // exporter, whose tracer provider is passed to enable().
    const spanNames = isolatedSpanExporter
      .getFinishedSpans()
      .map((span) => span.name);
    expect(spanNames).to.include('documentLoad');
    expect(spanNames).to.include('documentFetch');
  });

  it('should allow each instance to emit its own telemetry from the provided managers', async () => {
    const firstSDKInstrumentation = new FakeInstrumentation();
    const firstSDKInstance = initSDK({
      logExporters: [logExporter],
      spanExporters: [spanExporter],
      instrumentations: [firstSDKInstrumentation],
      registerGlobally: false,
      defaultInstrumentationConfig: NOISY_INSTRUMENTATIONS_OFF,
    });

    const secondSDKInstrumentation = new FakeInstrumentation();
    const secondSpanExporter = new InMemorySpanExporter();
    const secondLogExporter = new InMemoryLogRecordExporter();
    const secondSDKInstance = initSDK({
      logExporters: [secondLogExporter],
      spanExporters: [secondSpanExporter],
      instrumentations: [secondSDKInstrumentation],
      registerGlobally: false,
      defaultInstrumentationConfig: NOISY_INSTRUMENTATIONS_OFF,
    });

    void expect(firstSDKInstance).not.to.be.false;
    void expect(secondSDKInstance).not.to.be.false;

    if (!firstSDKInstance || !secondSDKInstance) {
      throw new Error('SDK instances should not be false');
    }

    const checkInstanceTelemetry = async (
      sdkInstance: SDKControl,
      logExporter: InMemoryLogRecordExporter,
      spanExporter: InMemorySpanExporter,
      instrumentation: FakeInstrumentation,
    ) => {
      expect(logExporter.getFinishedLogRecords()).to.have.lengthOf(0);
      expect(spanExporter.getFinishedSpans()).to.have.lengthOf(0);

      const internalSessionManager =
        sdkInstance.session as UserSessionManagerInternal;

      sdkInstance.log.message('some log', 'info');
      sdkInstance.trace.startSpan('some span').end();
      internalSessionManager.endSessionPartInternal({
        reason: 'web_foreground_inactivity',
      });
      internalSessionManager.startSessionPartInternal({
        reason: 'web_activity',
      });
      internalSessionManager.endSessionPartInternal({
        reason: 'web_foreground_inactivity',
      });
      instrumentation.emit();

      await sdkInstance.flush();

      const finishedLogRecords = logExporter.getFinishedLogRecords();

      expect(finishedLogRecords).to.have.lengthOf(2);
      expect(finishedLogRecords[0].body).to.equal('some log');
      expect(finishedLogRecords[1].body).to.equal('my log');

      const finishedSpans = spanExporter.getFinishedSpans();

      // Two emb-session-part spans are expected per instance: the init part
      // is ended explicitly, then a fresh activity part is opened and ended.
      // Each instance owns its own userSessionManager, so the parts are
      // isolated per instance and not shared. Each part gets its own route
      // span: the first when initSDK enables
      // NavigationInstrumentation on the already-current route, the second
      // when NavigationInstrumentation's part-start listener replays that
      // route for the activity part.
      expect(finishedSpans).to.have.lengthOf(6);
      expect(finishedSpans[0].name).to.equal('some span');
      expect(finishedSpans[1].name).to.equal(window.location.pathname);
      expect(finishedSpans[2].name).to.equal('emb-session-part');
      expect(
        finishedSpans[2].attributes['emb.session_part_start_reason'],
      ).to.equal('init');
      expect(
        finishedSpans[2].attributes['emb.session_part_end_reason'],
      ).to.equal('web_foreground_inactivity');
      expect(finishedSpans[3].name).to.equal(window.location.pathname);
      expect(finishedSpans[4].name).to.equal('emb-session-part');
      expect(
        finishedSpans[4].attributes['emb.session_part_start_reason'],
      ).to.equal('web_activity');
      expect(
        finishedSpans[4].attributes['emb.session_part_end_reason'],
      ).to.equal('web_foreground_inactivity');
      expect(finishedSpans[5].name).to.equal('my span');
    };

    await checkInstanceTelemetry(
      firstSDKInstance,
      logExporter,
      spanExporter,
      firstSDKInstrumentation,
    );

    await checkInstanceTelemetry(
      secondSDKInstance,
      secondLogExporter,
      secondSpanExporter,
      secondSDKInstrumentation,
    );
  });

  it('should namespace the storage for each instance based on appID', async () => {
    fakeFetchRespondWith(
      JSON.stringify({
        threshold: 90,
      }),
    );

    const firstSDKInstance = initSDK({
      appID: 'app11',
      appVersion: 'app-version',
      registerGlobally: false,
    });

    const secondSDKInstance = initSDK({
      appID: 'app22',
      appVersion: 'app-version',
      registerGlobally: false,
    });

    void expect(firstSDKInstance, 'first SDK instance failed to initialize').not
      .to.be.false;
    void expect(secondSDKInstance, 'second SDK instance failed to initialize')
      .not.to.be.false;

    // Wait for remote config to be fetched and stored for both instances
    await waitForLocalStorageKeys([
      'app11__embrace_remote_config',
      'app22__embrace_remote_config',
    ]);

    // First instance using namespaced storage
    expect(!!localStorage.getItem('app11__embrace_user_id')).to.equal(
      true,
      'first app did not store embrace user id',
    );
    expect(!!localStorage.getItem('app11__embrace_remote_config')).to.equal(
      true,
      'first app did not store remote config',
    );
    expect(!!sessionStorage.getItem('app11__embrace_app_instance_id')).to.equal(
      true,
      'first app did not store app instance id',
    );
    // Second instance using namespaced storage
    expect(!!localStorage.getItem('app22__embrace_user_id')).to.equal(
      true,
      'second app did not store embrace user id',
    );
    expect(!!localStorage.getItem('app22__embrace_remote_config')).to.equal(
      true,
      'second app did not store remote config',
    );
    expect(!!sessionStorage.getItem('app22__embrace_app_instance_id')).to.equal(
      true,
      'second app did not store app instance id',
    );
    // Nothing using storage without a prefix
    expect(!!localStorage.getItem('embrace_user_id')).to.equal(
      false,
      'found globally stored Embrace user id',
    );
    expect(!!localStorage.getItem('embrace_remote_config')).to.equal(
      false,
      'found globally stored remote config',
    );
    expect(!!sessionStorage.getItem('embrace_app_instance_id')).to.equal(
      false,
      'found globally stored app instance id',
    );
  });

  it('should not namespace the storage if there is no appID provided', async () => {
    fakeFetchRespondWith(
      JSON.stringify({
        threshold: 90,
      }),
    );

    const firstSDKInstance = initSDK({
      registerGlobally: false,
      logExporters: [logExporter],
      spanExporters: [spanExporter],
    });

    const secondSDKInstance = initSDK({
      appID: 'app22',
      appVersion: 'app-version',
      registerGlobally: false,
    });

    void expect(firstSDKInstance).not.to.be.false;
    void expect(secondSDKInstance).not.to.be.false;

    // Wait for remote config to be fetched and stored (only second instance has appID)
    await waitForLocalStorageKeys(['app22__embrace_remote_config']);

    // Second instance using namespaced storage
    expect(!!localStorage.getItem('app22__embrace_user_id')).to.equal(true);
    expect(!!localStorage.getItem('app22__embrace_remote_config')).to.equal(
      true,
    );
    expect(!!sessionStorage.getItem('app22__embrace_app_instance_id')).to.equal(
      true,
    );
    // First instance using storage without a prefix
    expect(!!localStorage.getItem('embrace_user_id')).to.equal(true);
    expect(!!sessionStorage.getItem('embrace_app_instance_id')).to.equal(true);
  });
});
