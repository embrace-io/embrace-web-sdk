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
import type {
  DefaultInstrumentationConfig,
  DefaultInstrumentationEntry,
  NetworkInstrumentationConfig,
} from './types.ts';

export const setupDefaultInstrumentations = (
  config: DefaultInstrumentationConfig = {},
): Instrumentation[] => {
  // Built before filtering: a constructor only stores config, so one whose
  // entry has enabled: false is built and left out without patching or
  // listening.
  const instrumentations: Array<
    [DefaultInstrumentationEntry | undefined, Instrumentation]
  > = [
    [config.exception, new GlobalExceptionInstrumentation()],
    [config['click'], new ClicksInstrumentation(config['click'])],
    [config['rage-click'], new RageClickInstrumentation()],
    [config['max-scroll-depth'], new MaxScrollDepthInstrumentation()],
    [config['first-interaction'], new FirstInteractionInstrumentation()],
    [config['web-vital'], new WebVitalsInstrumentation(config['web-vital'])],
    [config.loaf, new LoafInstrumentation()],
    [
      config['user-timing'],
      new UserTimingInstrumentation(config['user-timing']),
    ],
    [config['element-timing'], new ElementTimingInstrumentation()],
    [
      config['soft-navigation-performance'],
      new SoftNavigationPerformanceInstrumentation(),
    ],
    [
      config['document-load'],
      new DocumentLoadInstrumentation(config['document-load']),
    ],
    [config['dom-state'], new DOMStateInstrumentation()],
    [config['navigation'], new NavigationInstrumentation(config['navigation'])],
    [config['server-timing'], new ServerTimingInstrumentation()],
    [
      config.fetch,
      new FetchInstrumentation(
        networkInstrumentationConfig(config.network, config.fetch),
      ),
    ],
    [
      config.xhr,
      new XhrInstrumentation(
        networkInstrumentationConfig(config.network, config.xhr),
      ),
    ],
    [config['empty-root'], new EmptyRootInstrumentation(config['empty-root'])],
  ];

  return instrumentations
    .filter(([entry]) => entry?.enabled !== false)
    .map(([, instrumentation]) => instrumentation);
};

// A propagateTraceHeaderCorsUrls that is not a list is dropped: the
// instrumentations iterate it, so a string matches nothing and a RegExp
// throws on every cross-origin request.
export const networkInstrumentationConfig = <
  Config extends FetchInstrumentationConfig | XhrInstrumentationConfig,
>(
  network: DefaultInstrumentationConfig['network'],
  entry?: NetworkInstrumentationConfig<Config>,
): Config => {
  const { enabled, ignoreUrls, propagateTraceHeaderCorsUrls, ...options } =
    entry ?? ({} as NetworkInstrumentationConfig<Config>);
  const config = {
    ...options,
    ignoreUrls: [...(network?.ignoreUrls ?? []), ...(ignoreUrls ?? [])],
  } as Config;
  if (Array.isArray(propagateTraceHeaderCorsUrls)) {
    config.propagateTraceHeaderCorsUrls = propagateTraceHeaderCorsUrls;
  }
  return config;
};
