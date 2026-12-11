import type { TextMapPropagator } from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';
import type { FetchInstrumentationConfig } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { XhrInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/xhr';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { setupTestDiagLogger } from '../../tests/utils/index.ts';
import {
  ClicksInstrumentation,
  DOMStateInstrumentation,
  DocumentLoadInstrumentation,
  ElementTimingInstrumentation,
  EmptyRootInstrumentation,
  FirstInteractionInstrumentation,
  GlobalExceptionInstrumentation,
  LoafInstrumentation,
  MaxScrollDepthInstrumentation,
  NavigationInstrumentation,
  RageClickInstrumentation,
  ServerTimingInstrumentation,
  SoftNavigationPerformanceInstrumentation,
  UserTimingInstrumentation,
  WebVitalsInstrumentation,
} from '../instrumentations/index.ts';
import {
  networkInstrumentationConfig,
  setupDefaultInstrumentations,
} from './setupDefaultInstrumentations.ts';
import type { DefaultInstrumentationConfig } from './types.ts';

const { expect } = chai;

type DefaultInstrumentations = ReturnType<typeof setupDefaultInstrumentations>;

describe('setupDefaultInstrumentations', () => {
  describe('fetch and XHR', () => {
    it('builds the OpenTelemetry Browser fetch and XHR instrumentations', () => {
      const instrumentations = setupDefaultInstrumentations({});

      expect(
        instrumentations.filter(
          (i) =>
            i instanceof FetchInstrumentation ||
            i instanceof XhrInstrumentation,
        ),
      ).to.have.lengthOf(2);
    });

    it('builds each one with its merged entry', () => {
      const instrumentations = setupDefaultInstrumentations({
        network: { ignoreUrls: [/network-pattern/] },
        fetch: {
          ignoreUrls: [/fetch-pattern/],
          propagateTraceHeaderCorsUrls: ['https://a.test/'],
        },
        xhr: {
          ignoreUrls: [/xhr-pattern/],
          measureRequestSize: true,
        },
      });
      const configOf = (type: abstract new (...args: never[]) => object) =>
        (
          instrumentations.find((i) => i instanceof type) as unknown as {
            _config: FetchInstrumentationConfig;
          }
        )._config;

      expect(configOf(FetchInstrumentation)).to.deep.equal({
        ignoreUrls: [/network-pattern/, /fetch-pattern/],
        propagateTraceHeaderCorsUrls: ['https://a.test/'],
      });
      expect(configOf(XhrInstrumentation)).to.deep.equal({
        ignoreUrls: [/network-pattern/, /xhr-pattern/],
        measureRequestSize: true,
      });
    });
  });

  describe('enabled false', () => {
    const entries = [
      ['exception', GlobalExceptionInstrumentation],
      ['click', ClicksInstrumentation],
      ['rage-click', RageClickInstrumentation],
      ['max-scroll-depth', MaxScrollDepthInstrumentation],
      ['first-interaction', FirstInteractionInstrumentation],
      ['web-vital', WebVitalsInstrumentation],
      ['loaf', LoafInstrumentation],
      ['user-timing', UserTimingInstrumentation],
      ['element-timing', ElementTimingInstrumentation],
      ['soft-navigation-performance', SoftNavigationPerformanceInstrumentation],
      ['document-load', DocumentLoadInstrumentation],
      ['dom-state', DOMStateInstrumentation],
      ['navigation', NavigationInstrumentation],
      ['server-timing', ServerTimingInstrumentation],
      ['fetch', FetchInstrumentation],
      ['xhr', XhrInstrumentation],
      ['empty-root', EmptyRootInstrumentation],
    ] as const;

    it('leaves exactly the instrumentation whose entry has enabled false out', () => {
      const all = setupDefaultInstrumentations({});

      for (const [name, type] of entries) {
        const instrumentations = setupDefaultInstrumentations({
          [name]: { enabled: false },
        } as DefaultInstrumentationConfig);

        expect(
          instrumentations.some((i) => i instanceof type),
          name,
        ).to.equal(false);
        expect(instrumentations, name).to.have.lengthOf(all.length - 1);
      }
    });

    it('keeps every instrumentation when an entry has only options', () => {
      const all = setupDefaultInstrumentations({});
      const configured = setupDefaultInstrumentations({
        click: {},
        fetch: { ignoreUrls: [/a/] },
        'web-vital': {},
      });

      expect(configured.map((i) => i.constructor)).to.deep.equal(
        all.map((i) => i.constructor),
      );
    });
  });

  describe('xhr carrier', () => {
    // Pins the upstream behaviour the setter fallback in
    // EmbraceW3CTraceContextPropagator exists for. It fails on the
    // @opentelemetry/browser-instrumentation release that includes
    // https://github.com/open-telemetry/opentelemetry-browser/pull/609, which
    // passes a Headers instead: bump the dependency, read the traceparent back
    // from the carrier in the propagator and delete this test.
    it('is still the XMLHttpRequest itself, so the propagator cannot read headers back', () => {
      const carriers: unknown[] = [];
      const propagator: TextMapPropagator = {
        inject: (_context, carrier) => {
          carriers.push(carrier);
        },
        extract: (context) => context,
        fields: () => [],
      };
      const send = sinon.stub(XMLHttpRequest.prototype, 'send');
      const instrumentation = new XhrInstrumentation();
      instrumentation.enable({ propagator });
      try {
        const request = new XMLHttpRequest();
        request.open('GET', '/xhr-carrier');
        request.send();
      } finally {
        instrumentation.disable();
        send.restore();
      }

      expect(carriers).to.have.lengthOf(1);
      // A boolean, not instanceOf: a failure message that inspects the carrier
      // stalls the test reporter.
      expect(
        carriers[0] instanceof XMLHttpRequest,
        'XhrInstrumentation now passes another carrier: opentelemetry-browser#609 has shipped',
      ).to.equal(true);
    });
  });

  describe('networkInstrumentationConfig', () => {
    it('puts network.ignoreUrls ahead of the entry ignoreUrls', () => {
      expect(
        networkInstrumentationConfig(
          { ignoreUrls: [/network-pattern/] },
          { ignoreUrls: [/entry-pattern/] },
        ),
      ).to.deep.equal({ ignoreUrls: [/network-pattern/, /entry-pattern/] });
    });

    it('uses only network.ignoreUrls when the entry has none', () => {
      expect(
        networkInstrumentationConfig({ ignoreUrls: [/network-only/] }, {}),
      ).to.deep.equal({ ignoreUrls: [/network-only/] });
    });

    it('uses only the entry ignoreUrls when network has none', () => {
      expect(
        networkInstrumentationConfig(undefined, { ignoreUrls: [/entry-only/] }),
      ).to.deep.equal({ ignoreUrls: [/entry-only/] });
    });

    it('produces an empty ignoreUrls when neither is set', () => {
      expect(networkInstrumentationConfig(undefined, undefined)).to.deep.equal({
        ignoreUrls: [],
      });
    });

    it('keeps the other entry options', () => {
      const applyCustomAttributesOnSpan = () => {};
      expect(
        networkInstrumentationConfig(undefined, {
          measureRequestSize: true,
          applyCustomAttributesOnSpan,
          propagateTraceHeaderCorsUrls: [/example\.com/, 'https://a.test/'],
        }),
      ).to.deep.equal({
        ignoreUrls: [],
        measureRequestSize: true,
        applyCustomAttributesOnSpan,
        propagateTraceHeaderCorsUrls: [/example\.com/, 'https://a.test/'],
      });
    });

    it('drops a propagateTraceHeaderCorsUrls that is not a list', () => {
      const single = (value: string | RegExp) =>
        value as unknown as Array<string | RegExp>;
      expect(
        networkInstrumentationConfig(undefined, {
          propagateTraceHeaderCorsUrls: single('https://a.test/'),
        }),
      ).to.deep.equal({ ignoreUrls: [] });
      expect(
        networkInstrumentationConfig(undefined, {
          propagateTraceHeaderCorsUrls: single(/example\.com/),
        }),
      ).to.deep.equal({ ignoreUrls: [] });
    });
  });

  describe('empty-root', () => {
    afterEach(() => {
      diag.disable();
    });

    it('builds EmptyRootInstrumentation, which stays off at debug level without a rootNode', () => {
      const diagLogger = setupTestDiagLogger({
        namespace: 'EmptyRootInstrumentation',
      });
      const instrumentation = setupDefaultInstrumentations({}).find(
        (i) => i instanceof EmptyRootInstrumentation,
      );
      expect(instrumentation).to.be.instanceOf(EmptyRootInstrumentation);

      instrumentation?.enable();

      void expect(instrumentation?.isEnabled()).to.be.false;
      expect(diagLogger.messages('error')).to.deep.equal([]);
      expect(diagLogger.messages('debug')).to.deep.equal([
        'not supported, so this instrumentation stays off: no rootNode is configured',
      ]);
    });

    it('observes the configured rootNode', () => {
      const instrumentation = setupDefaultInstrumentations({
        'empty-root': { rootNode: document.body },
      }).find((i) => i instanceof EmptyRootInstrumentation);

      instrumentation?.enable();

      void expect(instrumentation?.isEnabled()).to.be.true;
      instrumentation?.disable();
    });
  });

  describe('browser support', () => {
    let originalPerformanceObserver: typeof globalThis.PerformanceObserver;
    let instrumentations: DefaultInstrumentations = [];

    const stubSupportedEntryTypes = (supportedEntryTypes: string[]) => {
      (globalThis as Record<string, unknown>)['PerformanceObserver'] = class {
        public static supportedEntryTypes = supportedEntryTypes;
      };
    };

    const findInstance = <T>(type: abstract new (...args: never[]) => T) => {
      const instance = instrumentations.find((i) => i instanceof type);
      expect(instance).to.be.instanceOf(type);
      return instance as T;
    };

    beforeEach(() => {
      originalPerformanceObserver = globalThis.PerformanceObserver;
    });

    afterEach(() => {
      for (const instrumentation of instrumentations) {
        instrumentation.disable();
      }
      instrumentations = [];
      (globalThis as Record<string, unknown>)['PerformanceObserver'] =
        originalPerformanceObserver;
      sinon.restore();
      diag.disable();
    });

    it('builds unsupported loaf, element-timing, soft-navigation-performance and document-load, which stay off at debug level', () => {
      stubSupportedEntryTypes([]);
      sinon
        .stub(window.performance, 'getEntriesByType')
        .callThrough()
        .withArgs('navigation')
        .returns([]);

      instrumentations = setupDefaultInstrumentations({});
      const unsupported = [
        {
          instrumentation: findInstance(LoafInstrumentation),
          message: 'long-animation-frame entries are not supported',
        },
        {
          instrumentation: findInstance(ElementTimingInstrumentation),
          message: 'element entries are not supported',
        },
        {
          instrumentation: findInstance(
            SoftNavigationPerformanceInstrumentation,
          ),
          message:
            'neither soft-navigation entries nor the Navigation API and event entries are supported',
        },
        {
          instrumentation: findInstance(DocumentLoadInstrumentation),
          message: 'navigation entries are not supported',
        },
      ];

      for (const { instrumentation, message } of unsupported) {
        const diagLogger = setupTestDiagLogger({
          namespace: instrumentation.instrumentationName,
        });
        instrumentation.enable();

        void expect(instrumentation.isEnabled()).to.be.false;
        expect(diagLogger.messages('error')).to.deep.equal([]);
        expect(diagLogger.messages('debug')).to.deep.equal([
          `not supported, so this instrumentation stays off: ${message}`,
        ]);
      }
    });
  });

  describe('enabling', () => {
    /*
     * initSDK passes the providers and the SDK's managers to enable() only
     * after an instrumentation is built. Anything enabled on return would emit
     * its start-up telemetry to no-op tracers and loggers, and document-load,
     * server-timing and dom-state latch that one collection and never retry.
     */
    it('returns instrumentations that are not enabled yet', () => {
      const instrumentations = setupDefaultInstrumentations({
        'empty-root': { rootNode: document.body },
      });

      expect(instrumentations).to.have.length.greaterThan(0);
      for (const instrumentation of instrumentations) {
        expect(
          instrumentation.isEnabled(),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });

    it('returns instrumentations that are not enabled yet when an entry has enabled true', () => {
      const instrumentations = setupDefaultInstrumentations({
        fetch: { enabled: true },
        xhr: { enabled: true },
        'document-load': { enabled: true },
        'web-vital': { enabled: true },
      });

      for (const instrumentation of instrumentations) {
        expect(
          instrumentation.isEnabled(),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });
  });
});
