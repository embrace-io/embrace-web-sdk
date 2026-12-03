import { diag } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { setupTestDiagLogger } from '../../tests/utils/index.ts';
import {
  ElementTimingInstrumentation,
  EmptyRootInstrumentation,
  FetchInstrumentation,
  LoafInstrumentation,
  SoftNavigationPerformanceInstrumentation,
  XMLHttpRequestInstrumentation,
} from '../instrumentations/index.ts';
import {
  setupDefaultInstrumentations,
  withNetworkIgnoreUrls,
} from './setupDefaultInstrumentations.ts';
import type { DefaultInstrumentationConfig } from './types.ts';

const { expect } = chai;

type DefaultInstrumentations = ReturnType<typeof setupDefaultInstrumentations>;

describe('setupDefaultInstrumentations', () => {
  describe('withNetworkIgnoreUrls', () => {
    it('puts network.ignoreUrls ahead of the instrumentation ignoreUrls', () => {
      expect(
        withNetworkIgnoreUrls(
          {
            network: { ignoreUrls: [/network-pattern/] },
            '@opentelemetry/instrumentation-xml-http-request': {
              ignoreUrls: [/xhr-pattern/],
              measureRequestSize: true,
            },
          },
          '@opentelemetry/instrumentation-xml-http-request',
        ),
      ).to.deep.equal({
        ignoreUrls: [/network-pattern/, /xhr-pattern/],
        measureRequestSize: true,
      });
    });

    it('uses only the ignoreUrls that are set', () => {
      expect(
        withNetworkIgnoreUrls(
          { network: { ignoreUrls: [/network-only/] } },
          '@opentelemetry/instrumentation-fetch',
        ).ignoreUrls,
      ).to.deep.equal([/network-only/]);
      expect(
        withNetworkIgnoreUrls(
          {
            '@opentelemetry/instrumentation-fetch': {
              ignoreUrls: [/fetch-only/],
            },
          },
          '@opentelemetry/instrumentation-fetch',
        ).ignoreUrls,
      ).to.deep.equal([/fetch-only/]);
      expect(
        withNetworkIgnoreUrls({}, '@opentelemetry/instrumentation-fetch')
          .ignoreUrls,
      ).to.deep.equal([]);
    });

    it('builds the default fetch instrumentation with the merged ignoreUrls', async () => {
      const fetchStub = sinon
        .stub(window, 'fetch')
        .callsFake(() => Promise.resolve(new Response()));
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'Date'],
      });
      const spanExporter = new InMemorySpanExporter();
      const fetchInstrumentation = setupDefaultInstrumentations(
        {
          network: { ignoreUrls: [/network-pattern/] },
          '@opentelemetry/instrumentation-fetch': {
            ignoreUrls: [/fetch-pattern/],
          },
        },
        {},
      ).find(
        (instrumentation) => instrumentation instanceof FetchInstrumentation,
      );
      try {
        fetchInstrumentation?.enable({
          tracerProvider: new TracerProvider({
            spanProcessors: [
              new SimpleSpanProcessor({ exporter: spanExporter }),
            ],
          }),
        });

        for (const url of [
          'https://example.com/network-pattern',
          'https://example.com/fetch-pattern',
          'https://example.com/traced',
        ]) {
          await fetch(url);
        }
        await clock.tickAsync(300);

        expect(
          spanExporter
            .getFinishedSpans()
            .map((span) => span.attributes['url.full']),
        ).to.deep.equal(['https://example.com/traced']);
      } finally {
        fetchInstrumentation?.disable();
        clock.restore();
        fetchStub.restore();
      }
    });

    it('builds the default XHR instrumentation', () => {
      const instrumentations = setupDefaultInstrumentations({}, {});

      void expect(
        instrumentations.some(
          (instrumentation) =>
            instrumentation instanceof XMLHttpRequestInstrumentation,
        ),
      ).to.be.true;
    });
  });

  describe('empty-root opt-in', () => {
    it('omits EmptyRootInstrumentation by default', () => {
      const instrumentations = setupDefaultInstrumentations({}, {});

      expect(
        instrumentations.some((i) => i instanceof EmptyRootInstrumentation),
      ).to.equal(false);
    });

    it('includes EmptyRootInstrumentation when opted in', () => {
      const instrumentations = setupDefaultInstrumentations(
        { 'empty-root': { rootNode: document.body } },
        {},
      );

      expect(
        instrumentations.some((i) => i instanceof EmptyRootInstrumentation),
      ).to.equal(true);
    });
  });

  describe('browser support', () => {
    let originalPerformanceObserver: typeof globalThis.PerformanceObserver;

    const stubSupportedEntryTypes = (supportedEntryTypes: string[]) => {
      (globalThis as Record<string, unknown>)['PerformanceObserver'] = class {
        public static supportedEntryTypes = supportedEntryTypes;
      };
    };

    const hostWithNavigation = {
      navigation: {} as Navigation,
      location: { href: 'https://example.com', pathname: '/' },
    };
    const hostWithoutNavigation = {
      location: { href: 'https://example.com', pathname: '/' },
    };

    const hasInstance = (
      instrumentations: DefaultInstrumentations,
      type: abstract new (...args: never[]) => unknown,
    ) => instrumentations.some((i) => i instanceof type);

    beforeEach(() => {
      originalPerformanceObserver = globalThis.PerformanceObserver;
    });

    afterEach(() => {
      (globalThis as Record<string, unknown>)['PerformanceObserver'] =
        originalPerformanceObserver;
      diag.disable();
    });

    it('skips loaf, element-timing and soft-navigation-performance when the browser supports none of their entry types', () => {
      stubSupportedEntryTypes([]);
      const diagLogger = setupTestDiagLogger({ namespace: 'embrace-sdk' });

      const instrumentations = setupDefaultInstrumentations(
        {
          'soft-navigation-performance': { navigationHost: hostWithNavigation },
        },
        {},
      );

      expect(hasInstance(instrumentations, LoafInstrumentation)).to.equal(
        false,
      );
      expect(
        hasInstance(instrumentations, ElementTimingInstrumentation),
      ).to.equal(false);
      expect(
        hasInstance(instrumentations, SoftNavigationPerformanceInstrumentation),
      ).to.equal(false);
      expect(diagLogger.messages('debug')).to.deep.equal([
        'loaf not supported, skipping',
        'element-timing not supported, skipping',
        'soft-navigation-performance not supported, skipping',
      ]);
    });

    it('builds loaf, element-timing and soft-navigation-performance when the browser supports their entry types', () => {
      stubSupportedEntryTypes([
        'long-animation-frame',
        'element',
        'soft-navigation',
      ]);

      const instrumentations = setupDefaultInstrumentations({}, {});

      expect(hasInstance(instrumentations, LoafInstrumentation)).to.equal(true);
      expect(
        hasInstance(instrumentations, ElementTimingInstrumentation),
      ).to.equal(true);
      expect(
        hasInstance(instrumentations, SoftNavigationPerformanceInstrumentation),
      ).to.equal(true);
    });

    // Without native soft-navigation entries, support depends on the Navigation
    // API of the host the instance will use, not on window's.
    it('skips soft-navigation-performance when the configured host has no Navigation API', () => {
      stubSupportedEntryTypes(['event']);

      const instrumentations = setupDefaultInstrumentations(
        {
          'soft-navigation-performance': {
            navigationHost: hostWithoutNavigation,
          },
        },
        {},
      );

      expect(
        hasInstance(instrumentations, SoftNavigationPerformanceInstrumentation),
      ).to.equal(false);
    });

    it('builds soft-navigation-performance when the configured host has the Navigation API', () => {
      stubSupportedEntryTypes(['event']);

      const instrumentations = setupDefaultInstrumentations(
        {
          'soft-navigation-performance': { navigationHost: hostWithNavigation },
        },
        {},
      );

      expect(
        hasInstance(instrumentations, SoftNavigationPerformanceInstrumentation),
      ).to.equal(true);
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
      const instrumentations = setupDefaultInstrumentations(
        { 'empty-root': { rootNode: document.body } },
        {},
      );

      expect(instrumentations).to.have.length.greaterThan(0);
      for (const instrumentation of instrumentations) {
        expect(
          instrumentation.isEnabled(),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });

    // CDN callers are not type-checked, and an enabled key in their config
    // must not start an instrumentation before the providers are attached.
    it('returns instrumentations that are not enabled yet when an untyped caller passes enabled', () => {
      const untypedConfig = {
        '@opentelemetry/instrumentation-fetch': { enabled: true },
        '@opentelemetry/instrumentation-xml-http-request': { enabled: true },
        'document-load': { enabled: true },
        'web-vital': { enabled: true },
      } as unknown as DefaultInstrumentationConfig;
      const instrumentations = setupDefaultInstrumentations(untypedConfig, {});

      for (const instrumentation of instrumentations) {
        expect(
          instrumentation.isEnabled(),
          `${instrumentation.instrumentationName} should not be enabled yet`,
        ).to.equal(false);
      }
    });
  });
});
