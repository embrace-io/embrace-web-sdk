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
  DocumentLoadInstrumentation,
  ElementTimingInstrumentation,
  EmptyRootInstrumentation,
  FetchInstrumentation,
  LoafInstrumentation,
  SoftNavigationPerformanceInstrumentation,
  XMLHttpRequestInstrumentation,
} from '../instrumentations/index.ts';
import { setupDefaultInstrumentations } from './setupDefaultInstrumentations.ts';
import type { DefaultInstrumentationConfig } from './types.ts';

const { expect } = chai;

type DefaultInstrumentations = ReturnType<typeof setupDefaultInstrumentations>;

describe('setupDefaultInstrumentations', () => {
  describe('network config', () => {
    it('builds the default fetch instrumentation with network.ignoreUrls, its own ignoreUrls and its other options', async () => {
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
            measureRequestSize: true,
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
          await fetch(url, { method: 'POST', body: 'héllo' });
        }
        await clock.tickAsync(300);

        expect(
          spanExporter
            .getFinishedSpans()
            .map((span) => [
              span.attributes['url.full'],
              span.attributes['http.request.body.size'],
            ]),
        ).to.deep.equal([['https://example.com/traced', 6]]);
      } finally {
        fetchInstrumentation?.disable();
        clock.restore();
        fetchStub.restore();
      }
    });

    it('builds the default XHR instrumentation with network.ignoreUrls, its own ignoreUrls and its other options', async () => {
      const originalXMLHttpRequest = window.XMLHttpRequest;
      class FakeXMLHttpRequest extends EventTarget {
        public status = 0;
        public open(): void {}
        public setRequestHeader(): void {}
        public send(): void {
          this.status = 200;
          this.dispatchEvent(new Event('load'));
          this.dispatchEvent(new Event('loadend'));
        }
      }
      Object.defineProperty(window, 'XMLHttpRequest', {
        value: FakeXMLHttpRequest,
        configurable: true,
        writable: true,
      });
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'Date'],
      });
      const spanExporter = new InMemorySpanExporter();
      const xhrInstrumentation = setupDefaultInstrumentations(
        {
          network: { ignoreUrls: [/network-pattern/] },
          '@opentelemetry/instrumentation-xml-http-request': {
            ignoreUrls: [/xhr-pattern/],
            measureRequestSize: true,
          },
        },
        {},
      ).find(
        (instrumentation) =>
          instrumentation instanceof XMLHttpRequestInstrumentation,
      );
      try {
        xhrInstrumentation?.enable({
          tracerProvider: new TracerProvider({
            spanProcessors: [
              new SimpleSpanProcessor({ exporter: spanExporter }),
            ],
          }),
        });

        for (const url of [
          'https://example.com/network-pattern',
          'https://example.com/xhr-pattern',
          'https://example.com/traced',
        ]) {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', url);
          xhr.send('héllo');
        }
        await clock.tickAsync(300);

        expect(
          spanExporter
            .getFinishedSpans()
            .map((span) => [
              span.attributes['url.full'],
              span.attributes['http.request.body.size'],
            ]),
        ).to.deep.equal([['https://example.com/traced', 6]]);
      } finally {
        xhrInstrumentation?.disable();
        clock.restore();
        Object.defineProperty(window, 'XMLHttpRequest', {
          value: originalXMLHttpRequest,
          configurable: true,
          writable: true,
        });
      }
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

      instrumentations = setupDefaultInstrumentations(
        {
          'soft-navigation-performance': {
            navigationHost: {
              navigation: {} as Navigation,
              location: { href: 'https://example.com', pathname: '/' },
            },
          },
        },
        {},
      );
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

    // Without native soft-navigation entries, support depends on the Navigation
    // API of the host the instance will use, not on window's.
    it('keeps soft-navigation-performance off when the configured host has no Navigation API', () => {
      stubSupportedEntryTypes(['event']);
      const diagLogger = setupTestDiagLogger({
        namespace: 'SoftNavigationPerformanceInstrumentation',
      });

      instrumentations = setupDefaultInstrumentations(
        {
          'soft-navigation-performance': {
            navigationHost: {
              location: { href: 'https://example.com', pathname: '/' },
            },
          },
        },
        {},
      );
      const instrumentation = findInstance(
        SoftNavigationPerformanceInstrumentation,
      );
      instrumentation.enable();

      void expect(instrumentation.isEnabled()).to.be.false;
      expect(diagLogger.messages('debug')).to.deep.equal([
        'not supported, so this instrumentation stays off: neither soft-navigation entries nor the Navigation API and event entries are supported',
      ]);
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
