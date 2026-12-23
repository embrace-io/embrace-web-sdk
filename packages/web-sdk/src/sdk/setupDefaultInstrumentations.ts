import type { Instrumentation } from '@opentelemetry/browser-api';
import type { Instrumentation as OTelJSInstrumentation } from '@opentelemetry/instrumentation';
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import { XMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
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
} from './types.ts';

type DefaultInstrumentation = Instrumentation | OTelJSInstrumentation;

// A copy, so changing the caller's array after initSDK does not change what the
// instrumentation ignores. A JavaScript caller can pass null.
const listOf = (
  urls: Array<string | RegExp> | null | undefined,
): Array<string | RegExp> => [...(urls ?? [])];

export const setupDefaultInstrumentations = (
  config: DefaultInstrumentationConfig = {},
): DefaultInstrumentation[] => {
  const entries: Array<
    [DefaultInstrumentationEntry | undefined, () => DefaultInstrumentation]
  > = [
    [config.exception, () => new GlobalExceptionInstrumentation()],
    [config['click'], () => new ClicksInstrumentation(config['click'])],
    [config['rage-click'], () => new RageClickInstrumentation()],
    [config['max-scroll-depth'], () => new MaxScrollDepthInstrumentation()],
    [config['first-interaction'], () => new FirstInteractionInstrumentation()],
    [
      config['web-vital'],
      () => new WebVitalsInstrumentation(config['web-vital']),
    ],
    [config.loaf, () => new LoafInstrumentation()],
    [
      config['user-timing'],
      () => new UserTimingInstrumentation(config['user-timing']),
    ],
    [config['element-timing'], () => new ElementTimingInstrumentation()],
    [
      config['soft-navigation-performance'],
      () => new SoftNavigationPerformanceInstrumentation(),
    ],
    [
      config['document-load'],
      () => new DocumentLoadInstrumentation(config['document-load']),
    ],
    [config['dom-state'], () => new DOMStateInstrumentation()],
    [
      config['navigation'],
      () => new NavigationInstrumentation(config['navigation']),
    ],
    [config['server-timing'], () => new ServerTimingInstrumentation()],
    // Upstream patches fetch and XHR in the constructor unless enabled is false; initSDK enables them once the providers exist.
    // Upstream enable() never sets config.enabled, so it reads false for their lifetime.
    [
      config.fetch,
      () =>
        new FetchInstrumentation({
          ...config.fetch,
          enabled: false,
          ignoreUrls: listOf(config.fetch?.ignoreUrls),
        }),
    ],
    [
      config.xhr,
      () =>
        new XMLHttpRequestInstrumentation({
          ...config.xhr,
          enabled: false,
          ignoreUrls: listOf(config.xhr?.ignoreUrls),
        }),
    ],
    // Off without an entry: there is no default root node to watch.
    [
      config['empty-root'] ?? { enabled: false },
      () =>
        new EmptyRootInstrumentation({
          rootNode: null,
          ...config['empty-root'],
        }),
    ],
  ];

  return entries
    .filter(([entry]) => entry?.enabled !== false)
    .map(([, create]) => create());
};
