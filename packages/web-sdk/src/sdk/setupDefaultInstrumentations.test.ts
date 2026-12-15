import { diag } from '@opentelemetry/api';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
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
import { setupDefaultInstrumentations } from './setupDefaultInstrumentations.ts';
import type { DefaultInstrumentationConfig } from './types.ts';

const { expect } = chai;

type DefaultInstrumentations = ReturnType<typeof setupDefaultInstrumentations>;

const getFetch = (instrumentations: DefaultInstrumentations) =>
  instrumentations.find(
    (i) => i instanceof FetchInstrumentation,
  ) as FetchInstrumentation;

// Fetch and XHR are checked by config.enabled, not isEnabled(): registerInstrumentations
// enables only instrumentations whose config reports them disabled, so a true flag would skip them.
const isEnabled = (instrumentation: DefaultInstrumentations[number]) =>
  'getConfig' in instrumentation
    ? instrumentation.getConfig().enabled
    : instrumentation.isEnabled();

const getXHR = (instrumentations: DefaultInstrumentations) =>
  instrumentations.find(
    (i) => i instanceof XMLHttpRequestInstrumentation,
  ) as XMLHttpRequestInstrumentation;

describe('setupDefaultInstrumentations', () => {
  describe('ignoreUrls', () => {
    it("passes each entry's ignoreUrls to its instrumentation", () => {
      const instrumentations = setupDefaultInstrumentations({
        fetch: { ignoreUrls: [/collector/, 'https://example.com/logs'] },
        xhr: { ignoreUrls: [/xhr-only/] },
      });

      expect(getFetch(instrumentations).getConfig().ignoreUrls).to.deep.equal([
        /collector/,
        'https://example.com/logs',
      ]);
      expect(getXHR(instrumentations).getConfig().ignoreUrls).to.deep.equal([
        /xhr-only/,
      ]);
    });

    it('keeps the ignoreUrls it was given when the caller changes the array later', () => {
      const ignoreUrls: Array<string | RegExp> = [/collector/];
      const instrumentations = setupDefaultInstrumentations({
        fetch: { ignoreUrls },
      });
      ignoreUrls.push(/added-later/);

      expect(getFetch(instrumentations).getConfig().ignoreUrls).to.deep.equal([
        /collector/,
      ]);
    });

    it('produces an empty ignoreUrls when an entry sets none or null', () => {
      const instrumentations = setupDefaultInstrumentations({
        // @ts-expect-error: a JavaScript caller can pass null
        xhr: { ignoreUrls: null },
      });

      expect(getFetch(instrumentations).getConfig().ignoreUrls).to.deep.equal(
        [],
      );
      expect(getXHR(instrumentations).getConfig().ignoreUrls).to.deep.equal([]);
    });
  });

  describe('empty-root', () => {
    it('leaves EmptyRootInstrumentation out without an entry', () => {
      void expect(
        setupDefaultInstrumentations({}).some(
          (i) => i instanceof EmptyRootInstrumentation,
        ),
      ).to.be.false;
    });

    it('types the entry to need rootNode unless it has enabled: false', () => {
      setupDefaultInstrumentations({
        // @ts-expect-error: the entry needs rootNode
        'empty-root': {},
      });
      const instrumentations = setupDefaultInstrumentations({
        'empty-root': { enabled: false },
      });

      void expect(
        instrumentations.some((i) => i instanceof EmptyRootInstrumentation),
      ).to.be.false;
    });

    it('leaves EmptyRootInstrumentation out for a null entry from JavaScript', () => {
      const instrumentations = setupDefaultInstrumentations({
        // @ts-expect-error: a JavaScript caller can pass null
        'empty-root': null,
      });

      void expect(
        instrumentations.some((i) => i instanceof EmptyRootInstrumentation),
      ).to.be.false;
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
      ['xhr', XMLHttpRequestInstrumentation],
      ['empty-root', EmptyRootInstrumentation],
    ] as const;

    it('leaves exactly the instrumentation whose entry has enabled false out', () => {
      // empty-root runs only with an entry, so the baseline gives it one.
      const allOn = { 'empty-root': { rootNode: document.body } };
      const all = setupDefaultInstrumentations(allOn);
      expect(all).to.have.lengthOf(entries.length);

      for (const [name, type] of entries) {
        const instrumentations = setupDefaultInstrumentations({
          ...allOn,
          [name]: { enabled: false },
        } as DefaultInstrumentationConfig);

        expect(
          instrumentations.some((i) => i instanceof type),
          name,
        ).to.equal(false);
        expect(instrumentations, name).to.have.lengthOf(all.length - 1);
      }
    });

    it('builds every instrumentation when the config has omit, which the type rejects', () => {
      const all = setupDefaultInstrumentations({});
      const instrumentations = setupDefaultInstrumentations({
        // @ts-expect-error: typed never
        omit: new Set(['web-vital']),
      });

      expect(instrumentations.map((i) => i.constructor)).to.deep.equal(
        all.map((i) => i.constructor),
      );
    });

    it('ignores the removed package-name fetch and XHR entries and network from JavaScript', () => {
      const all = setupDefaultInstrumentations({});
      const instrumentations = setupDefaultInstrumentations({
        // @ts-expect-error: typed never
        '@opentelemetry/instrumentation-fetch': {
          enabled: false,
          propagateTraceHeaderCorsUrls: [/a/],
        },
        // @ts-expect-error: typed never
        '@opentelemetry/instrumentation-xml-http-request': { enabled: false },
        // @ts-expect-error: typed never
        network: { ignoreUrls: [/collector/] },
      });

      expect(instrumentations.map((i) => i.constructor)).to.deep.equal(
        all.map((i) => i.constructor),
      );
      expect(getFetch(instrumentations).getConfig()).to.deep.equal({
        enabled: false,
        ignoreUrls: [],
      });
      expect(getXHR(instrumentations).getConfig()).to.deep.equal({
        enabled: false,
        ignoreUrls: [],
      });
    });

    it('keeps every instrumentation when an entry has only options', () => {
      const all = setupDefaultInstrumentations({});
      const configured = setupDefaultInstrumentations({
        click: {},
        fetch: { propagateTraceHeaderCorsUrls: [/a/] },
        'web-vital': {},
      });

      expect(configured.map((i) => i.constructor)).to.deep.equal(
        all.map((i) => i.constructor),
      );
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
          isEnabled(instrumentation),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });

    // An entry's enabled: true must not reach the fetch or XHR constructor,
    // which would patch them before the providers are attached.
    it('returns instrumentations that are not enabled yet when an entry has enabled true', () => {
      const instrumentations = setupDefaultInstrumentations({
        fetch: { enabled: true },
        xhr: { enabled: true },
        'document-load': { enabled: true },
        'web-vital': { enabled: true },
      });

      for (const instrumentation of instrumentations) {
        expect(
          isEnabled(instrumentation),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });

    it('forwards the fetch and XHR entry options and forces enabled false', () => {
      const instrumentations = setupDefaultInstrumentations({
        fetch: {
          enabled: true,
          propagateTraceHeaderCorsUrls: [/fetch-pattern/],
        },
        xhr: {
          enabled: true,
          measureRequestSize: true,
        },
      });

      expect(getFetch(instrumentations).getConfig()).to.deep.equal({
        enabled: false,
        ignoreUrls: [],
        propagateTraceHeaderCorsUrls: [/fetch-pattern/],
      });
      expect(getXHR(instrumentations).getConfig()).to.deep.equal({
        enabled: false,
        ignoreUrls: [],
        measureRequestSize: true,
      });
    });

    // Pins the upstream rule the constructed-disabled fetch and XHR depend on:
    // registerInstrumentations calls enable() on every instrumentation whose
    // config still reports it disabled.
    it('has fetch and XHR enabled exactly once by registerInstrumentations', () => {
      const all = setupDefaultInstrumentations({});
      const instrumentations = [getFetch(all), getXHR(all)];
      const enableSpies = instrumentations.map((instrumentation) =>
        sinon.spy(instrumentation, 'enable'),
      );

      const unregister = registerInstrumentations({ instrumentations });
      try {
        instrumentations.forEach((instrumentation, index) => {
          expect(
            enableSpies[index].callCount,
            `${instrumentation.instrumentationName} should be enabled once`,
          ).to.equal(1);
        });
      } finally {
        unregister();
      }
    });
  });
});
