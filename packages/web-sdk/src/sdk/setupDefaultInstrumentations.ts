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

export const setupDefaultInstrumentations = (
  config: DefaultInstrumentationConfig = {},
): DefaultInstrumentation[] => {
  // Built before filtering: an Embrace constructor only stores config, and
  // fetch and XHR are constructed with enabled: false below, so one whose entry
  // has enabled: false is built and left out without patching or listening.
  const instrumentations: Array<
    [DefaultInstrumentationEntry | undefined, DefaultInstrumentation]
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
    // Upstream patches fetch and XHR in the constructor unless enabled is false; initSDK enables them once the providers exist.
    // Upstream enable() never sets config.enabled, so it reads false for their lifetime.
    [
      config['@opentelemetry/instrumentation-fetch'],
      new FetchInstrumentation({
        ...config['@opentelemetry/instrumentation-fetch'],
        enabled: false,
        ignoreUrls: [
          ...(config['network']?.ignoreUrls ?? []),
          ...(config['@opentelemetry/instrumentation-fetch']?.ignoreUrls ?? []),
        ],
      }),
    ],
    [
      config['@opentelemetry/instrumentation-xml-http-request'],
      new XMLHttpRequestInstrumentation({
        ...config['@opentelemetry/instrumentation-xml-http-request'],
        enabled: false,
        ignoreUrls: [
          ...(config['network']?.ignoreUrls ?? []),
          ...(config['@opentelemetry/instrumentation-xml-http-request']
            ?.ignoreUrls ?? []),
        ],
      }),
    ],
    [config['empty-root'], new EmptyRootInstrumentation(config['empty-root'])],
  ];

  return instrumentations
    .filter(([entry]) => entry?.enabled !== false)
    .map(([, instrumentation]) => instrumentation);
};
