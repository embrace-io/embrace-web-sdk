import { diag } from '@opentelemetry/api';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { setupTestDiagLogger } from '../../tests/utils/index.ts';
import {
  DocumentLoadInstrumentation,
  ElementTimingInstrumentation,
  EmptyRootInstrumentation,
  LoafInstrumentation,
  SoftNavigationPerformanceInstrumentation,
} from '../instrumentations/index.ts';
import { redactUrl } from '../utils/index.ts';
import {
  networkInstrumentationConfig,
  setupDefaultInstrumentations,
} from './setupDefaultInstrumentations.ts';
import type { DefaultInstrumentationConfig } from './types.ts';

const { expect } = chai;

type DefaultInstrumentations = ReturnType<typeof setupDefaultInstrumentations>;

const FETCH = '@opentelemetry/instrumentation-fetch';
const XHR = '@opentelemetry/instrumentation-xml-http-request';

const instrumentationNames = (instrumentations: DefaultInstrumentations) =>
  instrumentations.map((i) => i.instrumentationName);

describe('setupDefaultInstrumentations', () => {
  describe('fetch and XHR', () => {
    it('builds the OpenTelemetry Browser fetch and XHR instrumentations', () => {
      expect(
        instrumentationNames(setupDefaultInstrumentations({}, {})),
      ).to.include.members([
        '@opentelemetry/browser-instrumentation/fetch',
        '@opentelemetry/browser-instrumentation/xhr',
      ]);
    });

    it('omits each of them through its config key', () => {
      const names = instrumentationNames(
        setupDefaultInstrumentations({ omit: new Set([FETCH, XHR]) }, {}),
      );

      expect(names).to.not.include(
        '@opentelemetry/browser-instrumentation/fetch',
      );
      expect(names).to.not.include(
        '@opentelemetry/browser-instrumentation/xhr',
      );
    });
  });

  describe('networkInstrumentationConfig', () => {
    it('merges network.ignoreUrls before the instrumentation ignoreUrls', () => {
      const config: DefaultInstrumentationConfig = {
        network: { ignoreUrls: [/network-pattern/] },
        [FETCH]: { ignoreUrls: [/fetch-pattern/] },
        [XHR]: { ignoreUrls: [/xhr-pattern/] },
      };

      expect(
        networkInstrumentationConfig(config, FETCH).ignoreUrls,
      ).to.deep.equal([/network-pattern/, /fetch-pattern/]);
      expect(
        networkInstrumentationConfig(config, XHR).ignoreUrls,
      ).to.deep.equal([/network-pattern/, /xhr-pattern/]);
    });

    it('uses only network.ignoreUrls when no instrumentation ignoreUrls are set', () => {
      const config = { network: { ignoreUrls: [/network-only/] } };

      expect(
        networkInstrumentationConfig(config, FETCH).ignoreUrls,
      ).to.deep.equal([/network-only/]);
      expect(
        networkInstrumentationConfig(config, XHR).ignoreUrls,
      ).to.deep.equal([/network-only/]);
    });

    it('uses only instrumentation ignoreUrls when no network.ignoreUrls are set', () => {
      const config = {
        [FETCH]: { ignoreUrls: [/fetch-only/] },
        [XHR]: { ignoreUrls: [/xhr-only/] },
      };

      expect(
        networkInstrumentationConfig(config, FETCH).ignoreUrls,
      ).to.deep.equal([/fetch-only/]);
      expect(
        networkInstrumentationConfig(config, XHR).ignoreUrls,
      ).to.deep.equal([/xhr-only/]);
    });

    it('produces an empty ignoreUrls when no ignoreUrls are set', () => {
      expect(networkInstrumentationConfig({}, FETCH).ignoreUrls).to.deep.equal(
        [],
      );
      expect(networkInstrumentationConfig({}, XHR).ignoreUrls).to.deep.equal(
        [],
      );
    });

    it('passes propagateTraceHeaderCorsUrls as a list', () => {
      expect(
        networkInstrumentationConfig(
          { [FETCH]: { propagateTraceHeaderCorsUrls: /example/ } },
          FETCH,
        ).propagateTraceHeaderCorsUrls,
      ).to.deep.equal([/example/]);
      expect(
        networkInstrumentationConfig(
          {
            [XHR]: { propagateTraceHeaderCorsUrls: ['https://a.example', /b/] },
          },
          XHR,
        ).propagateTraceHeaderCorsUrls,
      ).to.deep.equal(['https://a.example', /b/]);
      void expect(
        networkInstrumentationConfig({}, FETCH).propagateTraceHeaderCorsUrls,
      ).to.be.undefined;
    });

    it('redacts url.full with redactUrl and keeps the other options', () => {
      const requestHook = sinon.stub();
      const config = networkInstrumentationConfig(
        { [FETCH]: { requestHook, measureRequestSize: true } },
        FETCH,
      );

      expect(config.sanitizeUrl).to.equal(redactUrl);
      expect(config.requestHook).to.equal(requestHook);
      void expect(config.measureRequestSize).to.be.true;
    });

    // CDN callers are not type-checked.
    it('ignores a sanitizeUrl from an untyped caller', () => {
      const untypedConfig = {
        [XHR]: { sanitizeUrl: (url: string) => url },
      } as unknown as DefaultInstrumentationConfig;

      expect(
        networkInstrumentationConfig(untypedConfig, XHR).sanitizeUrl,
      ).to.equal(redactUrl);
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

    // CDN callers are not type-checked.
    it('returns instrumentations that are not enabled yet when an untyped caller passes enabled', () => {
      const untypedConfig = {
        [FETCH]: { enabled: true },
        [XHR]: { enabled: true },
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
