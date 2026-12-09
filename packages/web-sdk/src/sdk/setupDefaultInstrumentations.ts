import type { Instrumentation } from '@opentelemetry/browser-api';
import type { FetchInstrumentationConfig } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import type { XhrInstrumentationConfig } from '@opentelemetry/browser-instrumentation/experimental/xhr';
import { XhrInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/xhr';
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
import { redactUrl, toUrlList } from '../utils/index.ts';
import type {
  DefaultInstrumentationConfig,
  NetworkInstrumentationConfig,
  NetworkInstrumentationKey,
  SetupDefaultInstrumentationsArgs,
} from './types.ts';

export const setupDefaultInstrumentations = (
  config: DefaultInstrumentationConfig = {},
  { signalBuffer }: SetupDefaultInstrumentationsArgs,
): Instrumentation[] => {
  const instrumentations: Instrumentation[] = [];

  if (!config.omit?.has('exception')) {
    instrumentations.push(new GlobalExceptionInstrumentation());
  }

  if (!config.omit?.has('click')) {
    instrumentations.push(new ClicksInstrumentation(config['click']));
  }

  if (!config.omit?.has('rage-click')) {
    instrumentations.push(new RageClickInstrumentation());
  }

  if (!config.omit?.has('max-scroll-depth')) {
    instrumentations.push(new MaxScrollDepthInstrumentation());
  }

  if (!config.omit?.has('first-interaction')) {
    instrumentations.push(new FirstInteractionInstrumentation());
  }

  if (!config.omit?.has('web-vital')) {
    instrumentations.push(new WebVitalsInstrumentation(config['web-vital']));
  }

  if (!config.omit?.has('loaf')) {
    instrumentations.push(new LoafInstrumentation());
  }

  if (!config.omit?.has('user-timing')) {
    instrumentations.push(new UserTimingInstrumentation(config['user-timing']));
  }

  if (!config.omit?.has('element-timing')) {
    instrumentations.push(new ElementTimingInstrumentation());
  }

  if (!config.omit?.has('soft-navigation-performance')) {
    instrumentations.push(
      new SoftNavigationPerformanceInstrumentation({
        signalBuffer,
        ...config['soft-navigation-performance'],
      }),
    );
  }

  if (!config.omit?.has('document-load')) {
    instrumentations.push(
      new DocumentLoadInstrumentation(config['document-load']),
    );
  }

  if (!config.omit?.has('dom-state')) {
    instrumentations.push(new DOMStateInstrumentation());
  }

  instrumentations.push(new NavigationInstrumentation(config['navigation']));

  if (!config.omit?.has('server-timing')) {
    instrumentations.push(new ServerTimingInstrumentation());
  }

  if (!config.omit?.has('@opentelemetry/instrumentation-fetch')) {
    instrumentations.push(
      new FetchInstrumentation(
        networkInstrumentationConfig(
          config,
          '@opentelemetry/instrumentation-fetch',
        ),
      ),
    );
  }

  if (!config.omit?.has('@opentelemetry/instrumentation-xml-http-request')) {
    instrumentations.push(
      new XhrInstrumentation(
        networkInstrumentationConfig(
          config,
          '@opentelemetry/instrumentation-xml-http-request',
        ),
      ),
    );
  }

  if (config['empty-root']) {
    instrumentations.push(
      new EmptyRootInstrumentation({ ...config['empty-root'] }),
    );
  }

  return instrumentations;
};

/**
 * The config of the fetch or XHR instrumentation: its entry with
 * `network.ignoreUrls` first, `propagateTraceHeaderCorsUrls` as a list and the
 * SDK's `url.full` redaction.
 */
export function networkInstrumentationConfig(
  config: DefaultInstrumentationConfig,
  key: '@opentelemetry/instrumentation-fetch',
): FetchInstrumentationConfig;
export function networkInstrumentationConfig(
  config: DefaultInstrumentationConfig,
  key: '@opentelemetry/instrumentation-xml-http-request',
): XhrInstrumentationConfig;
export function networkInstrumentationConfig(
  config: DefaultInstrumentationConfig,
  key: NetworkInstrumentationKey,
): FetchInstrumentationConfig | XhrInstrumentationConfig {
  const entry:
    | NetworkInstrumentationConfig<FetchInstrumentationConfig>
    | NetworkInstrumentationConfig<XhrInstrumentationConfig> =
    config[key] ?? {};
  const { ignoreUrls, propagateTraceHeaderCorsUrls, ...options } = entry;
  return {
    ...options,
    ignoreUrls: [...(config.network?.ignoreUrls ?? []), ...(ignoreUrls ?? [])],
    propagateTraceHeaderCorsUrls: toUrlList(propagateTraceHeaderCorsUrls),
    sanitizeUrl: redactUrl,
  };
}
