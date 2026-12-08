/*
 * Adapted from OpenTelemetry document-load instrumentation
 * https://github.com/open-telemetry/opentelemetry-js-contrib/tree/cc7eff47e2e7bad7678241b766753d5bd6dbc85f/packages/instrumentation-document-load
 */

import type { Attributes, HrTime } from '@opentelemetry/api';
import { context, diag, propagation, trace } from '@opentelemetry/api';
import {
  hrTimeToMilliseconds,
  TRACE_PARENT_HEADER,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  StackContextManager,
  TracerProvider,
} from '@opentelemetry/sdk-trace';

import { assert } from 'chai';
import type { SinonStubbedFunction } from 'sinon';
import * as sinon from 'sinon';
import { setupTestDiagLogger } from '../../../../tests/utils/index.ts';
import type { EmbracePerformanceNavigationTiming } from '../../../utils/index.ts';
import { OTelPerformanceManager } from '../../../utils/index.ts';
import { DocumentLoadInstrumentation } from '../index.ts';
import { EventNames } from './enums/EventNames.ts';

const exporter = new InMemorySpanExporter();
const spanProcessor = new SimpleSpanProcessor({ exporter });
const provider = new TracerProvider({
  spanProcessors: [spanProcessor],
});
trace.setGlobalTracerProvider(provider);

const resources = [
  {
    name: 'http://localhost:8090/embrace-web-sdk.js',
    entryType: 'resource',
    startTime: 20.985000010114163,
    duration: 90.94999998342246,
    initiatorType: 'script',
    nextHopProtocol: 'http/1.1',
    workerStart: 0,
    redirectStart: 0,
    redirectEnd: 0,
    fetchStart: 20.985000010114163,
    domainLookupStart: 20.985000010114163,
    domainLookupEnd: 20.985000010114163,
    connectStart: 20.985000010114163,
    connectEnd: 20.985000010114163,
    secureConnectionStart: 20.985000010114163,
    requestStart: 29.28999997675419,
    responseStart: 31.88999998383224,
    responseEnd: 111.93499999353662,
    transferSize: 1446645,
    encodedBodySize: 1446396,
    decodedBodySize: 1446396,
    serverTiming: [],
  },
  {
    name: 'http://localhost:8090/sockjs-node/info?t=1572620894466',
    entryType: 'resource',
    startTime: 1998.5950000118464,
    duration: 4.209999984595925,
    initiatorType: 'xmlhttprequest',
    nextHopProtocol: 'http/1.1',
    workerStart: 0,
    redirectStart: 0,
    redirectEnd: 0,
    fetchStart: 1998.5950000118464,
    domainLookupStart: 1998.5950000118464,
    domainLookupEnd: 1998.5950000118464,
    connectStart: 1998.5950000118464,
    connectEnd: 1998.5950000118464,
    secureConnectionStart: 1998.5950000118464,
    requestStart: 2001.7900000093505,
    responseStart: 2002.3700000019744,
    responseEnd: 2002.8049999964423,
    transferSize: 368,
    encodedBodySize: 79,
    decodedBodySize: 79,
    serverTiming: [],
  },
];
const resourcesNoSecureConnectionStart = [
  {
    name: 'http://localhost:8090/embrace-web-sdk.js',
    entryType: 'resource',
    startTime: 20.985000010114163,
    duration: 90.94999998342246,
    initiatorType: 'script',
    nextHopProtocol: 'http/1.1',
    workerStart: 0,
    redirectStart: 0,
    redirectEnd: 0,
    fetchStart: 20.985000010114163,
    domainLookupStart: 20.985000010114163,
    domainLookupEnd: 20.985000010114163,
    connectStart: 20.985000010114163,
    connectEnd: 20.985000010114163,
    secureConnectionStart: 0,
    requestStart: 29.28999997675419,
    responseStart: 31.88999998383224,
    responseEnd: 111.93499999353662,
    transferSize: 1446645,
    encodedBodySize: 1446396,
    decodedBodySize: 1446396,
    serverTiming: [],
  },
];
const entries: PerformanceNavigationTiming = {
  name: 'http://localhost:8090/',
  entryType: 'navigation',
  startTime: 0,
  duration: 374.0100000286475,
  initiatorType: 'navigation',
  nextHopProtocol: 'http/1.1',
  workerStart: 0,
  redirectStart: 0,
  redirectEnd: 0,
  fetchStart: 0.7999999215826392,
  domainLookupStart: 0.7999999215826392,
  domainLookupEnd: 0.7999999215826392,
  connectStart: 0.7999999215826392,
  connectEnd: 0.7999999215826393,
  secureConnectionStart: 0.7999999215826392,
  requestStart: 4.480000003241003,
  responseStart: 5.729999975301325,
  responseEnd: 6.154999951831996,
  transferSize: 655,
  encodedBodySize: 362,
  decodedBodySize: 362,
  serverTiming: [],
  unloadEventStart: 12.63499993365258,
  unloadEventEnd: 13.514999998733401,
  domInteractive: 200.12499997392297,
  domContentLoadedEventStart: 200.13999997172505,
  domContentLoadedEventEnd: 201.6000000294298,
  domComplete: 370.62499998137355,
  loadEventStart: 370.64999993890524,
  loadEventEnd: 374.0100000286475,
  type: 'reload',
  redirectCount: 0,
  responseStatus: 200,
  toJSON: () => {},
};

const paintEntries: PerformanceEntryList = [
  {
    duration: 0,
    entryType: 'paint',
    name: 'first-paint',
    startTime: 7.480000003241003,
    toJSON: () => {},
  },
  {
    duration: 0,
    entryType: 'paint',
    name: 'first-contentful-paint',
    startTime: 8.480000003241003,
    toJSON: () => {},
  },
];

const userAgent =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.149 Safari/537.36';

const ensureNetworkEventsExists = (
  events: TimedEvent[],
  expectSecureConnectionStart = true,
) => {
  const expectedEventNames = [
    'fetchStart',
    'domainLookupStart',
    'domainLookupEnd',
    'connectStart',
    expectSecureConnectionStart ? 'secureConnectionStart' : undefined,
    'connectEnd',
    'requestStart',
    'responseStart',
    'responseEnd',
  ].filter((n) => n);
  assert.deepStrictEqual(
    events.map((e) => e.name),
    expectedEventNames,
  );
};

/*
 * Models the two paths an engine exposes the navigation entry through: a
 * buffered replay of whatever the buffer holds, and a notification once the
 * load event completes.
 */
class FakePerformanceObserver {
  public static supportedEntryTypes: string[] = ['navigation'];
  public static instances: FakePerformanceObserver[] = [];
  /* In WebKit a buffered replay consumes the observer's one notification, so
   * the completed entry never arrives. Chromium and Gecko send both. */
  public static webkitSemantics = false;

  public observedOptions: PerformanceObserverInit | null = null;
  public isDisconnected: boolean = false;
  private _notificationConsumed: boolean = false;
  private readonly _callback: PerformanceObserverCallback;

  public constructor(callback: PerformanceObserverCallback) {
    this._callback = callback;
    FakePerformanceObserver.instances.push(this);
  }

  public static latest(): FakePerformanceObserver {
    const observer =
      FakePerformanceObserver.instances[
        FakePerformanceObserver.instances.length - 1
      ];
    assert.isOk(observer, 'expected an observer to have been created');
    return observer;
  }

  public observe(options: PerformanceObserverInit): void {
    this.observedOptions = options;

    if (options.buffered) {
      const [buffered] = window.performance.getEntriesByType('navigation');
      if (buffered) {
        this._notificationConsumed = FakePerformanceObserver.webkitSemantics;
        // Engines replay buffered entries in a later task, never inside observe().
        setTimeout(() => this._deliver(buffered), 0);
      }
    }
  }

  /* The engine's one notification for the document. It may contain the entry in
   * any state, which is why collection re-checks loadEventEnd. */
  public notify(entry: object): void {
    if (this._notificationConsumed) {
      return;
    }
    this._deliver(entry);
  }

  public disconnect(): void {
    this.isDisconnected = true;
  }

  public takeRecords(): PerformanceEntryList {
    return [];
  }

  private _deliver(entry: object): void {
    // A disconnected observer never hears from the timeline again.
    if (this.isDisconnected) {
      return;
    }
    this._callback(
      {
        getEntries: () => [entry],
      } as unknown as PerformanceObserverEntryList,
      this as unknown as PerformanceObserver,
    );
  }
}

describe('DocumentLoad Instrumentation', () => {
  let plugin: DocumentLoadInstrumentation;
  let contextManager: StackContextManager;
  const sandbox = sinon.createSandbox();
  let realPerformanceObserver: typeof globalThis.PerformanceObserver;

  before(() => {
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  });

  beforeEach(() => {
    contextManager = new StackContextManager().enable();
    context.setGlobalContextManager(contextManager);
    Object.defineProperty(window.document, 'readyState', {
      writable: true,
      value: 'complete',
    });
    sandbox.replaceGetter(navigator, 'userAgent', () => userAgent);
    realPerformanceObserver = globalThis.PerformanceObserver;
    FakePerformanceObserver.instances = [];
    FakePerformanceObserver.webkitSemantics = false;
    FakePerformanceObserver.supportedEntryTypes = ['navigation'];
    (globalThis as Record<string, unknown>)['PerformanceObserver'] =
      FakePerformanceObserver;
    plugin = new DocumentLoadInstrumentation();
    exporter.reset();
  });

  afterEach(() => {
    sandbox.restore();
    context.disable();
    diag.disable();
    Object.defineProperty(window.document, 'readyState', {
      writable: true,
      value: 'complete',
    });
    plugin.disable();
    (globalThis as Record<string, unknown>)['PerformanceObserver'] =
      realPerformanceObserver;
  });

  const documentLoadSpans = () =>
    exporter.getFinishedSpans().filter((s) => s.name === 'documentLoad');

  const afterPendingTasks = () =>
    new Promise((resolve) => setTimeout(resolve, 10));

  describe('constructor', () => {
    it('should construct an instance', () => {
      plugin = new DocumentLoadInstrumentation();
      assert.ok(plugin instanceof DocumentLoadInstrumentation);
    });

    // Construction only stores the config; the first enable() resolves the
    // tracer and starts collecting, so nothing may be collected until then.
    it('should not collect until it is enabled', async () => {
      const spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);

      plugin = new DocumentLoadInstrumentation();
      await afterPendingTasks();

      assert.strictEqual(documentLoadSpans().length, 0);

      plugin.enable();

      assert.strictEqual(documentLoadSpans().length, 1);
    });
  });

  describe('when the document has already finished loading', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    /* The entry alone decides when to collect; readyState takes no part. */
    ['complete', 'loading', 'interactive'].forEach((readyState) => {
      it(`should collect from the timeline entry when readyState is ${readyState}`, (done) => {
        Object.defineProperty(window.document, 'readyState', {
          writable: true,
          value: readyState,
        });

        plugin.enable();

        setTimeout(() => {
          const documentLoadSpans = exporter
            .getFinishedSpans()
            .filter((s) => s.name === 'documentLoad');
          assert.strictEqual(documentLoadSpans.length, 1);
          done();
        });
      });
    });

    it('should not register a load event listener', () => {
      const spy = sandbox.spy(window, 'addEventListener');

      plugin.enable();

      assert.isFalse(spy.args.some((args) => args[0] === 'load'));
    });
  });

  describe('when navigation entries types are available', () => {
    let spyEntries: sinon.SinonStub;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns(paintEntries);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    it('should export correct span with events', (done) => {
      plugin.enable();

      setTimeout(() => {
        const rootSpan = exporter.getFinishedSpans()[0];
        const fetchSpan = exporter.getFinishedSpans()[1];
        const rsEvents = rootSpan.events;
        const fsEvents = fetchSpan.events;

        assert.strictEqual(rootSpan.name, 'documentFetch');
        assert.ok(
          (rootSpan.attributes[
            'browser.resource_timing.encoded_body_size'
          ] as number) > 0,
        );
        assert.strictEqual(fetchSpan.name, 'documentLoad');
        ensureNetworkEventsExists(rsEvents);

        assert.strictEqual(fsEvents[9].name, EventNames.FIRST_PAINT);
        assert.strictEqual(
          fsEvents[10].name,
          EventNames.FIRST_CONTENTFUL_PAINT,
        );

        assert.strictEqual(fsEvents[0].name, 'fetchStart');
        assert.strictEqual(fsEvents[1].name, 'unloadEventStart');
        assert.strictEqual(fsEvents[2].name, 'unloadEventEnd');
        assert.strictEqual(fsEvents[3].name, 'domInteractive');
        assert.strictEqual(fsEvents[4].name, 'domContentLoadedEventStart');
        assert.strictEqual(fsEvents[5].name, 'domContentLoadedEventEnd');
        assert.strictEqual(fsEvents[6].name, 'domComplete');
        assert.strictEqual(fsEvents[7].name, 'loadEventStart');
        assert.strictEqual(fsEvents[8].name, 'loadEventEnd');

        assert.strictEqual(rsEvents.length, 9);
        assert.strictEqual(fsEvents.length, 11);
        assert.strictEqual(exporter.getFinishedSpans().length, 2);
        done();
      });
    });

    // activationStart moves zero time 200ms past time origin, so the two frames differ
    it('should stamp network events at time origin plus their timing marks', (done) => {
      plugin = new DocumentLoadInstrumentation();
      plugin.enable({
        perf: new OTelPerformanceManager({
          timeOrigin: window.performance.timeOrigin,
          now: () => window.performance.now(),
          getEntriesByType: () => [
            { activationStart: 200 } as PerformanceNavigationTiming,
          ],
        }),
      });

      setTimeout(() => {
        const [fetchSpan, loadSpan] = exporter.getFinishedSpans();
        const eventTime = (span: ReadableSpan, name: string) => {
          const event = span.events.find((e) => e.name === name);
          assert.isOk(event, `expected a ${name} event on ${span.name}`);
          return hrTimeToMilliseconds(event.time);
        };

        assert.strictEqual(
          eventTime(fetchSpan, 'requestStart'),
          window.performance.timeOrigin + entries.requestStart,
        );
        assert.strictEqual(
          eventTime(loadSpan, 'domComplete'),
          window.performance.timeOrigin + entries.domComplete,
        );
        done();
      });
    });

    it('should not add a secureConnectionStart event when the navigation used no TLS', (done) => {
      spyEntries
        .withArgs('navigation')
        .returns([{ ...entries, secureConnectionStart: 0 }]);
      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter.getFinishedSpans()[0];
        assert.deepStrictEqual(
          fetchSpan.events.map((e) => e.name),
          [
            'fetchStart',
            'domainLookupStart',
            'domainLookupEnd',
            'connectStart',
            'connectEnd',
            'requestStart',
            'responseStart',
            'responseEnd',
          ],
        );
        done();
      });
    });

    // A navigation entry starts at time origin, so its zero marks are real
    it('should keep zero fetchStart and connection marks on the navigation entry', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          fetchStart: 0,
          domainLookupStart: 0,
          domainLookupEnd: 0,
          connectStart: 0,
          secureConnectionStart: 0,
          connectEnd: 0,
        },
      ]);
      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter.getFinishedSpans()[0];
        assert.deepStrictEqual(
          fetchSpan.events.map((e) => e.name),
          [
            'fetchStart',
            'domainLookupStart',
            'domainLookupEnd',
            'connectStart',
            'connectEnd',
            'requestStart',
            'responseStart',
            'responseEnd',
          ],
        );
        const loadSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(loadSpan.events[0]?.name, 'fetchStart');
        done();
      });
    });

    it('should not add unload events when there was no prior document', (done) => {
      spyEntries
        .withArgs('navigation')
        .returns([{ ...entries, unloadEventStart: 0, unloadEventEnd: 0 }]);
      plugin.enable();

      setTimeout(() => {
        const loadSpan = exporter.getFinishedSpans()[1];
        assert.deepStrictEqual(
          loadSpan.events.map((e) => e.name),
          [
            'fetchStart',
            'domInteractive',
            'domContentLoadedEventStart',
            'domContentLoadedEventEnd',
            'domComplete',
            'loadEventStart',
            'loadEventEnd',
            'firstPaint',
            'firstContentfulPaint',
          ],
        );
        done();
      });
    });

    it('should mark the documentFetch span as a resource fetch with the same attributes as other resource spans', (done) => {
      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);

        assert.strictEqual(
          fetchSpan?.attributes['emb.type'],
          'ux.resource_fetch',
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.initiator_type'],
          'navigation',
        );
        assert.strictEqual(
          fetchSpan?.attributes['http.response.status_code'],
          200,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.transfer_size'],
          655,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.encoded_body_size'],
          362,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.decoded_body_size'],
          362,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.navigation_timing.type'],
          'reload',
        );
        done();
      });
    });

    it('should not add navigation-only attributes to resourceFetch spans', (done) => {
      spyEntries.withArgs('resource').returns(resources);

      plugin.enable();

      setTimeout(() => {
        const resourceSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'resourceFetch');
        assert.isOk(resourceSpan);
        assert.isUndefined(
          resourceSpan?.attributes['browser.navigation_timing.type'],
        );
        assert.isUndefined(
          resourceSpan?.attributes[
            'browser.navigation_timing.not_restored_reasons'
          ],
        );
        done();
      });
    });

    it('should add browser.navigation_timing.not_restored_reasons when the navigation was blocked from the back/forward cache', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          notRestoredReasons: {
            reasons: [{ reason: 'unload-listener' }, { reason: 'websocket' }],
          },
        } as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.deepStrictEqual(
          fetchSpan?.attributes[
            'browser.navigation_timing.not_restored_reasons'
          ],
          ['unload-listener', 'websocket'],
        );
        done();
      });
    });

    it('should not add browser.navigation_timing.not_restored_reasons when the navigation was restored from the back/forward cache', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          notRestoredReasons: null,
        } as PerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes[
            'browser.navigation_timing.not_restored_reasons'
          ],
        );
        done();
      });
    });

    /* An empty reasons array is why the guard is ?.length rather than a bare
     * presence check - simplifying to `if (entries.notRestoredReasons)` would
     * still be truthy for [] and ship an empty array attribute. */
    it('should not add browser.navigation_timing.not_restored_reasons when reasons is an empty array', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          notRestoredReasons: { reasons: [] },
        } as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes[
            'browser.navigation_timing.not_restored_reasons'
          ],
        );
        done();
      });
    });

    it('should not add browser.navigation_timing.not_restored_reasons when reasons is null', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          notRestoredReasons: { reasons: null },
        } as unknown as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes[
            'browser.navigation_timing.not_restored_reasons'
          ],
        );
        done();
      });
    });

    it('should add browser.resource_timing.delivery_type to the documentFetch span when the navigation was served from cache', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          deliveryType: 'cache',
        } as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.delivery_type'],
          'cache',
        );
        done();
      });
    });

    it('should not add browser.resource_timing.delivery_type to the documentFetch span when the navigation was served over the network', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          deliveryType: '',
        } as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes['browser.resource_timing.delivery_type'],
        );
        done();
      });
    });

    it('should not add browser.resource_timing.delivery_type to the documentFetch span when the engine does not report it', (done) => {
      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes['browser.resource_timing.delivery_type'],
        );
        done();
      });
    });

    it('should add browser.resource_timing.render_blocking_status to the documentFetch span', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          renderBlockingStatus: 'non-blocking',
        } as EmbracePerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.strictEqual(
          fetchSpan?.attributes[
            'browser.resource_timing.render_blocking_status'
          ],
          'non-blocking',
        );
        done();
      });
    });

    it('should not add browser.resource_timing.render_blocking_status to the documentFetch span when the engine does not report it', (done) => {
      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(
          fetchSpan?.attributes[
            'browser.resource_timing.render_blocking_status'
          ],
        );
        done();
      });
    });

    it('should not add http.response.status_code to the documentFetch span when the engine does not report it', (done) => {
      const { responseStatus, ...entryWithoutStatus } = entries;
      spyEntries
        .withArgs('navigation')
        .returns([entryWithoutStatus as PerformanceNavigationTiming]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);
        assert.isUndefined(fetchSpan?.attributes['http.response.status_code']);
        done();
      });
    });

    it('should omit the documentFetch span sizes when the navigation entry lacks size fields', (done) => {
      const {
        transferSize,
        encodedBodySize,
        decodedBodySize,
        ...entryWithoutSizes
      } = entries;
      spyEntries
        .withArgs('navigation')
        .returns([entryWithoutSizes as PerformanceNavigationTiming]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);

        // undefined (not reported) must not be conflated with a reported 0
        assert.isUndefined(
          fetchSpan?.attributes['browser.resource_timing.transfer_size'],
        );
        assert.isUndefined(
          fetchSpan?.attributes['browser.resource_timing.encoded_body_size'],
        );
        assert.isUndefined(
          fetchSpan?.attributes['browser.resource_timing.decoded_body_size'],
        );
        done();
      });
    });

    it('should report the documentFetch span sizes as 0 when the navigation entry reports 0', (done) => {
      spyEntries.withArgs('navigation').returns([
        {
          ...entries,
          transferSize: 0,
          encodedBodySize: 0,
          decodedBodySize: 0,
        } as PerformanceNavigationTiming,
      ]);

      plugin.enable();

      setTimeout(() => {
        const fetchSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan);

        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.transfer_size'],
          0,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.encoded_body_size'],
          0,
        );
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.decoded_body_size'],
          0,
        );
        done();
      });
    });

    describe('AND window has information about server root span', () => {
      let spyGetElementsByTagName: SinonStubbedFunction<[string]>;
      beforeEach(() => {
        const element = {
          content: '00-ab42124a3c573678d4d8b21ba52df3bf-d21f7bc17caa5aba-01',
          getAttribute: (value: string) => {
            if (value === 'name') {
              return TRACE_PARENT_HEADER;
            }
            return undefined;
          },
        };

        spyGetElementsByTagName = sandbox.stub(
          window.document,
          'getElementsByTagName',
        );
        spyGetElementsByTagName.withArgs('meta').returns([element]);
      });
      afterEach(() => {
        spyGetElementsByTagName.restore();
      });

      it('should create a root span with server context traceId', (done) => {
        plugin.enable();
        setTimeout(() => {
          const rootSpan = exporter.getFinishedSpans()[0];
          const fetchSpan = exporter.getFinishedSpans()[1];
          assert.strictEqual(rootSpan.name, 'documentFetch');
          assert.strictEqual(fetchSpan.name, 'documentLoad');

          assert.strictEqual(
            rootSpan.spanContext().traceId,
            'ab42124a3c573678d4d8b21ba52df3bf',
          );
          assert.strictEqual(
            fetchSpan.spanContext().traceId,
            'ab42124a3c573678d4d8b21ba52df3bf',
          );

          assert.strictEqual(exporter.getFinishedSpans().length, 2);
          done();
        }, 100);
      });

      it('should extract the server context with the propagator passed to enable()', (done) => {
        const propagator = new W3CTraceContextPropagator();
        const extract = sandbox.spy(propagator, 'extract');
        plugin.enable({ propagator });
        setTimeout(() => {
          sinon.assert.calledOnce(extract);
          assert.deepStrictEqual(extract.firstCall.args[1], {
            traceparent:
              '00-ab42124a3c573678d4d8b21ba52df3bf-d21f7bc17caa5aba-01',
          });
          done();
        }, 100);
      });
    });
  });

  describe('when resource entries are available', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns(resources);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    it('should create span for each of the resource', (done) => {
      plugin.enable();
      setTimeout(() => {
        const spanResource1 = exporter.getFinishedSpans()[1];
        const spanResource2 = exporter.getFinishedSpans()[2];

        const srEvents1 = spanResource1.events;
        const srEvents2 = spanResource2.events;

        assert.strictEqual(
          spanResource1.attributes['url.full'],
          'http://localhost:8090/embrace-web-sdk.js',
        );
        assert.strictEqual(
          spanResource2.attributes['url.full'],
          'http://localhost:8090/sockjs-node/info?t=1572620894466',
        );

        ensureNetworkEventsExists(srEvents1);
        ensureNetworkEventsExists(srEvents2);

        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });
  });
  describe('when resource entries are available AND secureConnectionStart is 0', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns(resourcesNoSecureConnectionStart);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    it('should create span for each of the resource', (done) => {
      plugin.enable();
      setTimeout(() => {
        const spanResource1 = exporter.getFinishedSpans()[1];

        const srEvents1 = spanResource1.events;

        assert.strictEqual(
          spanResource1.attributes['url.full'],
          'http://localhost:8090/embrace-web-sdk.js',
        );

        ensureNetworkEventsExists(srEvents1, false);

        assert.strictEqual(exporter.getFinishedSpans().length, 3);
        done();
      });
    });
  });

  describe('when navigation entries types are available and property "loadEventEnd" is missing', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      const entriesWithoutLoadEventEnd = Object.assign({}, entries);
      // @ts-expect-error navigation timing is readonly but this is a stub
      delete entriesWithoutLoadEventEnd.loadEventEnd;
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entriesWithoutLoadEventEnd]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    /*
     * A missing loadEventEnd means the browser has not finished writing the
     * entry, and a load that never completes has nothing to report.
     */
    it('should not export any spans', (done) => {
      plugin.enable();

      setTimeout(() => {
        assert.strictEqual(exporter.getFinishedSpans().length, 0);
        done();
      });
    });
  });

  const shouldExportCorrectSpan = () => {
    it('should export correct span with events', (done) => {
      plugin.enable();
      setTimeout(() => {
        const fetchSpan = exporter.getFinishedSpans()[0];
        const rootSpan = exporter.getFinishedSpans()[1];
        const fsEvents = fetchSpan.events;
        const rsEvents = rootSpan.events;

        assert.strictEqual(fetchSpan.name, 'documentFetch');
        assert.strictEqual(rootSpan.name, 'documentLoad');

        assert.isOk(
          (fetchSpan.attributes['url.full'] as string).startsWith(
            'http://localhost:8000/?wtr-session-id=',
          ),
        );

        assert.isOk(
          (rootSpan.attributes['url.full'] as string).startsWith(
            'http://localhost:8000/?wtr-session-id=',
          ),
        );
        assert.strictEqual(
          rootSpan.attributes['user_agent.original'],
          userAgent,
        );

        ensureNetworkEventsExists(fsEvents);
        assert.strictEqual(fsEvents.length, 9);

        assert.deepStrictEqual(
          rsEvents.map((e) => e.name),
          [
            'fetchStart',
            'unloadEventStart',
            'unloadEventEnd',
            'domInteractive',
            'domContentLoadedEventStart',
            'domContentLoadedEventEnd',
            'domComplete',
            'loadEventStart',
            'loadEventEnd',
          ],
        );

        assert.strictEqual(exporter.getFinishedSpans().length, 2);
        done();
      });
    });
  };

  describe('when fetchStart is negative still create spans', () => {
    const sandbox = sinon.createSandbox();
    beforeEach(() => {
      const navEntriesWithNegativeFetch = Object.assign({}, entries, {
        fetchStart: -1,
      }) as PerformanceNavigationTiming;
      sandbox
        .stub(window.performance, 'getEntriesByType')
        .withArgs('navigation')
        .returns([navEntriesWithNegativeFetch])
        .withArgs('resource')
        .returns([])
        .withArgs('paint')
        .returns([]);
    });
    afterEach(() => {
      sandbox.restore();
    });
    shouldExportCorrectSpan();
  });

  describe('add custom attributes to spans', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns(resources);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    it('should add attribute to document load span', (done) => {
      plugin = new DocumentLoadInstrumentation({
        applyCustomAttributesOnSpan: {
          documentLoad: (span) => {
            span.setAttribute('custom-key', 'custom-val');
          },
        },
      });
      plugin.enable();
      setTimeout(() => {
        const rootSpan = exporter.getFinishedSpans()[3];
        assert.strictEqual(rootSpan.attributes['custom-key'], 'custom-val');
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });

    it('should add attribute to document fetch span', (done) => {
      plugin = new DocumentLoadInstrumentation({
        applyCustomAttributesOnSpan: {
          documentFetch: (span) => {
            span.setAttribute('custom-key', 'custom-val');
          },
        },
      });
      plugin.enable();
      setTimeout(() => {
        const fetchSpan = exporter.getFinishedSpans()[0];
        assert.strictEqual(fetchSpan.attributes['custom-key'], 'custom-val');
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });

    it('should add attribute to resource fetch spans', (done) => {
      plugin = new DocumentLoadInstrumentation({
        applyCustomAttributesOnSpan: {
          resourceFetch: (span, resource) => {
            span.setAttribute('custom-key', 'custom-val');
            span.setAttribute(
              'resource.tcp.duration_ms',
              resource.connectEnd - resource.connectStart,
            );
          },
        },
      });
      plugin.enable();
      setTimeout(() => {
        const resourceSpan1 = exporter.getFinishedSpans()[1];
        const resourceSpan2 = exporter.getFinishedSpans()[2];
        assert.strictEqual(
          resourceSpan1.attributes['custom-key'],
          'custom-val',
        );
        assert.strictEqual(
          resourceSpan2.attributes['custom-key'],
          'custom-val',
        );
        assert.strictEqual(
          resourceSpan1.attributes['resource.tcp.duration_ms'],
          0,
        );
        assert.strictEqual(
          resourceSpan2.attributes['resource.tcp.duration_ms'],
          0,
        );
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });
    it('should still create the spans if the function throws error', (done) => {
      plugin = new DocumentLoadInstrumentation({
        applyCustomAttributesOnSpan: {
          documentLoad: (_span) => {
            throw new Error('test error');
          },
        },
      });
      plugin.enable();
      setTimeout(() => {
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });

    it('should still create the spans if the resourceFetch function throws error', (done) => {
      plugin = new DocumentLoadInstrumentation({
        applyCustomAttributesOnSpan: {
          resourceFetch: (_span) => {
            throw new Error('test error');
          },
        },
      });
      plugin.enable();
      setTimeout(() => {
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      });
    });
  });

  describe('resource attributes and quality flags', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    afterEach(() => {
      spyEntries.restore();
    });

    it('should capture extended PerformanceResourceTiming attributes', (done) => {
      const resourcesWithExtendedProps = [
        {
          ...resources[0],
          deliveryType: 'cache',
          renderBlockingStatus: 'blocking',
          responseStatus: 200,
        },
      ];
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns(resourcesWithExtendedProps);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['browser.resource_timing.delivery_type'],
          'cache',
        );
        assert.strictEqual(
          resourceSpan.attributes[
            'browser.resource_timing.render_blocking_status'
          ],
          'blocking',
        );
        assert.strictEqual(
          resourceSpan.attributes['http.response.status_code'],
          200,
        );
        assert.strictEqual(
          resourceSpan.attributes['browser.resource_timing.initiator_type'],
          'script',
        );
        assert.strictEqual(
          resourceSpan.attributes['browser.resource_timing.encoded_body_size'],
          1446396,
        );
        assert.strictEqual(
          resourceSpan.attributes['browser.resource_timing.transfer_size'],
          1446645,
        );
        assert.strictEqual(
          resourceSpan.attributes['browser.resource_timing.decoded_body_size'],
          1446396,
        );
        done();
      });
    });

    it('should skip zero connection marks on a cross-origin resource without Timing-Allow-Origin', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          domainLookupStart: 0,
          domainLookupEnd: 0,
          connectStart: 0,
          secureConnectionStart: 0,
          connectEnd: 0,
          requestStart: 0,
          responseStart: 0,
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter
          .getFinishedSpans()
          .find((s) => s.name === 'resourceFetch');
        assert.isOk(resourceSpan);
        assert.deepStrictEqual(
          resourceSpan?.events.map((e) => e.name),
          ['fetchStart', 'responseEnd'],
        );
        done();
      });
    });

    it('should stamp resource network events at the epoch time of their timing marks', (done) => {
      const perf = new OTelPerformanceManager();
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([resources[0]]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        const event = resourceSpan.events.find(
          (e) => e.name === 'responseStart',
        );
        assert.isOk(event);
        assert.strictEqual(
          hrTimeToMilliseconds(event.time),
          perf.offsetToAbsoluteTime(resources[0].responseStart),
        );
        done();
      });
    });

    it('should add http.response.cors_opaque attribute when resource has timing but no size data', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          transferSize: 0,
          encodedBodySize: 0,
          decodedBodySize: 0,
          fetchStart: 20.985,
          responseEnd: 111.935,
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['http.response.cors_opaque'],
          true,
        );
        done();
      });
    });

    it('should add http.request.prevented attribute when request never started', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          transferSize: 0,
          encodedBodySize: 0,
          decodedBodySize: 0,
          fetchStart: 0,
          responseEnd: 0,
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['http.request.prevented'],
          true,
        );
        done();
      });
    });

    it('should add http.request.incomplete attribute when request started but did not complete', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          transferSize: 0,
          encodedBodySize: 0,
          decodedBodySize: 0,
          fetchStart: 20.985,
          responseEnd: 0,
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['http.request.incomplete'],
          true,
        );
        done();
      });
    });

    it('should add http.response.cache_revalidated attribute for a revalidated script with no deliveryType', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          transferSize: 300,
          encodedBodySize: 0,
          decodedBodySize: 0,
          deliveryType: '',
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['http.response.cache_revalidated'],
          true,
        );
        done();
      });
    });

    it('should add http.response.cache_revalidated attribute when deliveryType is cache and transferSize is not 0', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries
        .withArgs('resource')
        .returns([{ ...resources[0], deliveryType: 'cache' }]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.strictEqual(
          resourceSpan.attributes['http.response.cache_revalidated'],
          true,
        );
        done();
      });
    });

    it('should not add http.response.cache_revalidated attribute for a cache hit', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries
        .withArgs('resource')
        .returns([{ ...resources[0], transferSize: 0, deliveryType: 'cache' }]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.isUndefined(
          resourceSpan.attributes['http.response.cache_revalidated'],
        );
        done();
      });
    });

    it('should not add http.response.cache_revalidated attribute for a 204 response to fetch', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([
        {
          ...resources[0],
          initiatorType: 'fetch',
          transferSize: 300,
          encodedBodySize: 0,
          decodedBodySize: 0,
          deliveryType: '',
          responseStatus: 204,
        },
      ]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.isUndefined(
          resourceSpan.attributes['http.response.cache_revalidated'],
        );
        done();
      });
    });

    it('should not add diagnostic attributes for normal resources', (done) => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries
        .withArgs('resource')
        .returns([{ ...resources[0], responseStatus: 200 }]);
      spyEntries.withArgs('paint').returns([]);

      plugin.enable();
      setTimeout(() => {
        const resourceSpan = exporter.getFinishedSpans()[1];
        assert.isUndefined(
          resourceSpan.attributes['http.response.cors_opaque'],
        );
        assert.isUndefined(
          resourceSpan.attributes['http.response.cache_revalidated'],
        );
        assert.isUndefined(resourceSpan.attributes['http.request.incomplete']);
        assert.isUndefined(resourceSpan.attributes['http.request.prevented']);
        done();
      });
    });
  });

  describe('enable() idempotency', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
    });
    afterEach(() => {
      spyEntries.restore();
    });

    it('should not collect performance twice when disabled and re-enabled', (done) => {
      plugin = new DocumentLoadInstrumentation();

      plugin.enable();
      plugin.disable();
      plugin.enable();

      setTimeout(() => {
        const finishedSpans = exporter.getFinishedSpans();
        const documentLoadSpans = finishedSpans.filter(
          (s) => s.name === 'documentLoad',
        );

        assert.strictEqual(documentLoadSpans.length, 1);
        done();
      }, 100);
    });
  });

  describe('ignore span events if specified', () => {
    let spyEntries: SinonStubbedFunction<PerformanceEntry[]>;
    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns(resources);
      spyEntries.withArgs('paint').returns(paintEntries);
    });

    afterEach(() => {
      spyEntries.restore();
    });

    it('should ignore network span events if ignoreNetworkEvents is set to true', (done) => {
      plugin = new DocumentLoadInstrumentation({
        ignoreNetworkEvents: true,
      });
      plugin.enable();

      setTimeout(() => {
        const rootSpan = exporter.getFinishedSpans()[0];
        const fetchSpan = exporter.getFinishedSpans()[1];
        const loadSpan = exporter.getFinishedSpans()[3];

        const rsEvents = rootSpan.events;
        const fsEvents = fetchSpan.events;
        const lsEvents = loadSpan.events;

        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        assert.strictEqual(rootSpan.name, 'documentFetch');
        assert.strictEqual(rsEvents.length, 0);

        assert.strictEqual(fetchSpan.name, 'resourceFetch');
        assert.strictEqual(fsEvents.length, 0);

        assert.strictEqual(loadSpan.name, 'documentLoad');
        assert.deepEqual(
          lsEvents.map((event) => event.name),
          ['firstPaint', 'firstContentfulPaint'],
        );

        done();
      });
    });

    it('should ignore performance events if ignorePerformanceEvents is set to true', (done) => {
      plugin = new DocumentLoadInstrumentation({
        ignorePerformancePaintEvents: true,
      });
      plugin.enable();

      setTimeout(() => {
        const loadSpan = exporter.getFinishedSpans()[3];
        const lsEvents = loadSpan.events;

        assert.strictEqual(exporter.getFinishedSpans().length, 4);

        assert.strictEqual(loadSpan.name, 'documentLoad');
        assert.notInclude(
          lsEvents.map((event) => event.name),
          ['firstPaint', 'firstContentfulPaint'],
        );

        done();
      });
    });

    it('should have browser.resource_timing.encoded_body_size attribute even if ignoreNetworkEvents is true', (done) => {
      plugin = new DocumentLoadInstrumentation({
        ignoreNetworkEvents: true,
      });
      plugin.enable();

      setTimeout(() => {
        const spans = exporter.getFinishedSpans();
        const resourceSpan = spans.find(
          (s) => s.name === 'resourceFetch',
        ) as ReadableSpan;
        assert.isOk(resourceSpan, 'resourceFetch span should exist');
        assert.exists(
          resourceSpan.attributes['browser.resource_timing.encoded_body_size'],
          'browser.resource_timing.encoded_body_size attribute should exist',
        );
        const fetchSpan = spans.find((s) => s.name === 'documentFetch');
        assert.isOk(fetchSpan, 'documentFetch span should exist');
        assert.strictEqual(
          fetchSpan?.attributes['browser.resource_timing.encoded_body_size'],
          362,
        );
        done();
      });
    });
  });

  describe('navigation entry observer', () => {
    let spyEntries: sinon.SinonStub;

    const setReadyState = (value: string) => {
      Object.defineProperty(window.document, 'readyState', {
        writable: true,
        value,
      });
    };

    /* There is one entry per document and the browser mutates it in place, so
     * completing the load fills in loadEventEnd on the object already there. */
    type MutableNavigationTiming = {
      -readonly [K in keyof PerformanceNavigationTiming]: PerformanceNavigationTiming[K];
    };
    let timelineEntry: MutableNavigationTiming;

    const completeLoadEvent = () => {
      timelineEntry.loadEventEnd = entries.loadEventEnd;
      FakePerformanceObserver.latest().notify(timelineEntry);
    };

    /* The engine spends its notification while the load is still in flight, so
     * loadEventEnd is still zero on the entry it delivers. */
    const notifyMidLoad = () => {
      FakePerformanceObserver.latest().notify(timelineEntry);
    };

    beforeEach(() => {
      timelineEntry = { ...entries, loadEventEnd: 0 };
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([timelineEntry]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
      // Collection must be driven by the entry, not by readyState or load.
      setReadyState('loading');
    });

    afterEach(() => {
      spyEntries.restore();
    });

    it('should not collect before the load event completes', () => {
      plugin.enable();

      assert.strictEqual(documentLoadSpans().length, 0);
    });

    it('should stay subscribed when notified before loadEventEnd is written', () => {
      plugin.enable();
      const observer = FakePerformanceObserver.latest();

      notifyMidLoad();

      assert.strictEqual(documentLoadSpans().length, 0);
      // Hanging up here would lose the page load: the finished entry is only
      // ever delivered by a later notification on this same observer.
      assert.isFalse(observer.isDisconnected);
    });

    it('should collect on the notification that follows an unfinished one', () => {
      plugin.enable();

      notifyMidLoad();
      completeLoadEvent();

      assert.strictEqual(documentLoadSpans().length, 1);
    });

    it('should not end the documentLoad span at time origin when notified mid load', () => {
      const perf = new OTelPerformanceManager();
      plugin.enable();

      notifyMidLoad();
      completeLoadEvent();

      // Collecting off the unfinished entry would read loadEventEnd as 0 and
      // end the span at time origin, before its own start.
      assert.strictEqual(
        hrTimeToMilliseconds(documentLoadSpans()[0].endTime),
        perf.offsetToAbsoluteTime(entries.loadEventEnd),
      );
    });

    /* A buffered subscription is answered with the incomplete entry, which in
     * WebKit consumes the one notification and loses the page load. */
    it('should subscribe without the buffered flag', () => {
      plugin.enable();

      assert.deepStrictEqual(FakePerformanceObserver.latest().observedOptions, {
        type: 'navigation',
        buffered: false,
      });
    });

    it('should collect when the load event completes', () => {
      plugin.enable();
      assert.strictEqual(documentLoadSpans().length, 0);

      completeLoadEvent();

      assert.strictEqual(documentLoadSpans().length, 1);
    });

    it('should collect under WebKit semantics, where a buffered replay would consume the notification', async () => {
      const perf = new OTelPerformanceManager();
      FakePerformanceObserver.webkitSemantics = true;

      plugin.enable();
      // Let any replay arrive first: engines replay the entry while the load is
      // still in flight, well before loadEventEnd is written.
      await afterPendingTasks();
      completeLoadEvent();

      assert.strictEqual(documentLoadSpans().length, 1);
      // Collected after completion, so the span ends at the real loadEventEnd
      // rather than at the wall clock fallback an incomplete entry would give.
      assert.strictEqual(
        hrTimeToMilliseconds(documentLoadSpans()[0].endTime),
        perf.offsetToAbsoluteTime(entries.loadEventEnd),
      );
    });

    it('should disconnect the observer once it has collected', () => {
      plugin.enable();
      const observer = FakePerformanceObserver.latest();

      completeLoadEvent();

      assert.isTrue(observer.isDisconnected);
    });

    it('should end the documentLoad span at the delivered entry loadEventEnd', () => {
      const perf = new OTelPerformanceManager();
      plugin.enable();

      completeLoadEvent();

      const [documentLoad] = documentLoadSpans();
      assert.strictEqual(
        hrTimeToMilliseconds(documentLoad.endTime),
        perf.offsetToAbsoluteTime(entries.loadEventEnd),
      );
    });

    it('should collect nothing when the notification arrives after disable', async () => {
      plugin.enable();

      plugin.disable();
      completeLoadEvent();
      await afterPendingTasks();

      assert.strictEqual(documentLoadSpans().length, 0);
    });

    it('should collect only once across an enable, disable, enable cycle', async () => {
      plugin.enable();
      completeLoadEvent();
      plugin.disable();

      // Re-enabling reads the completed entry again and is stopped by the
      // collect-once guard.
      plugin.enable();
      await afterPendingTasks();

      assert.strictEqual(documentLoadSpans().length, 1);
    });

    it('should stay off at debug level and collect nothing when navigation entries are not supported', async () => {
      FakePerformanceObserver.supportedEntryTypes = [];
      spyEntries.withArgs('navigation').returns([]);
      const diagLogger = setupTestDiagLogger({
        namespace: 'DocumentLoadInstrumentation',
      });
      plugin = new DocumentLoadInstrumentation();

      plugin.enable();
      await afterPendingTasks();

      assert.strictEqual(FakePerformanceObserver.instances.length, 0);
      assert.strictEqual(documentLoadSpans().length, 0);
      assert.strictEqual(plugin.isEnabled(), false);
      assert.deepStrictEqual(diagLogger.messages('error'), []);
      assert.deepStrictEqual(diagLogger.messages('debug'), [
        'not supported, so this instrumentation stays off: navigation entries are not supported',
      ]);
    });

    it('should collect a finished timeline entry when supportedEntryTypes does not list navigation', () => {
      FakePerformanceObserver.supportedEntryTypes = [];
      timelineEntry.loadEventEnd = entries.loadEventEnd;

      plugin.enable();

      assert.strictEqual(plugin.isEnabled(), true);
      assert.strictEqual(FakePerformanceObserver.instances.length, 0);
      assert.strictEqual(documentLoadSpans().length, 1);
    });

    it('should log an error and roll back to disabled when the navigation observer cannot be created', () => {
      (globalThis as Record<string, unknown>)['PerformanceObserver'] = class {
        public static supportedEntryTypes = ['navigation'];
        public constructor() {
          throw new Error('constructor failed');
        }
      };
      const diagLogger = setupTestDiagLogger({
        namespace: 'DocumentLoadInstrumentation',
      });
      plugin = new DocumentLoadInstrumentation();

      plugin.enable();

      assert.strictEqual(plugin.isEnabled(), false);
      assert.strictEqual(documentLoadSpans().length, 0);
      assert.deepStrictEqual(diagLogger.messages('error'), [
        'enable failed: could not observe navigation entries',
      ]);

      // Unlike an unsupported browser, a failed enable can be retried.
      (globalThis as Record<string, unknown>)['PerformanceObserver'] =
        FakePerformanceObserver;
      plugin.enable();

      assert.strictEqual(plugin.isEnabled(), true);
      assert.strictEqual(FakePerformanceObserver.instances.length, 1);
    });
  });

  describe('when the load event has already finished', () => {
    let spyEntries: sinon.SinonStub;

    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([entries]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
    });

    afterEach(() => {
      spyEntries.restore();
    });

    /* The notification fired before a late SDK init subscribed, so the
     * finished entry is read off the timeline instead of observed. */
    it('should not subscribe an observer', () => {
      plugin.enable();

      assert.strictEqual(FakePerformanceObserver.instances.length, 0);
    });

    /* The load event already finished, so no notification is coming and
     * enable() reads the entry itself. */
    it('should collect while enabling', () => {
      plugin.enable();

      assert.strictEqual(documentLoadSpans().length, 1);
    });
  });

  /* WebKit reports no navigation entry at all for about:blank, popups and
   * srcdoc iframes, so an empty timeline is a real case, not a defensive one. */
  describe('when the document has no navigation entry', () => {
    let spyEntries: sinon.SinonStub;

    beforeEach(() => {
      spyEntries = sandbox.stub(window.performance, 'getEntriesByType');
      spyEntries.withArgs('navigation').returns([]);
      spyEntries.withArgs('resource').returns([]);
      spyEntries.withArgs('paint').returns([]);
    });

    afterEach(() => {
      spyEntries.restore();
    });

    /* Construction and enable() both run inside initSDK's try block, so a throw
     * from either fails the whole SDK init and every other instrumentation. */
    it('should construct and enable without throwing', () => {
      assert.doesNotThrow(() => {
        const instance = new DocumentLoadInstrumentation();
        instance.enable();
        instance.disable();
      });
    });

    it('should collect nothing when the observer notifies', async () => {
      plugin.enable();

      FakePerformanceObserver.latest().notify({});
      await afterPendingTasks();

      assert.strictEqual(documentLoadSpans().length, 0);
    });
  });
});

/**
 * Represents a timed event.
 * A timed event is an event with a timestamp.
 */
interface TimedEvent {
  time: HrTime;
  /** The name of the event. */
  name: string;
  /** The attributes of the event. */
  attributes?: Attributes;
}
