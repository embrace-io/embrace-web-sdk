import { diag } from '@opentelemetry/api';
import type { Instrumentation } from '@opentelemetry/browser-api';
import {
  ClicksInstrumentation,
  DOMStateInstrumentation,
  DocumentLoadInstrumentation,
  ElementTimingInstrumentation,
  EmptyRootInstrumentation,
  FetchInstrumentation,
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
  XMLHttpRequestInstrumentation,
} from '../instrumentations/index.ts';
import type {
  DefaultInstrumentationConfig,
  SetupDefaultInstrumentationsArgs,
} from './types.ts';

export const setupDefaultInstrumentations = (
  config: DefaultInstrumentationConfig = {},
  { signalBuffer }: SetupDefaultInstrumentationsArgs,
): Instrumentation[] => {
  const instrumentations: Instrumentation[] = [];
  const diagLogger = diag.createComponentLogger({ namespace: 'embrace-sdk' });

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

  // TODO: remove the isSupported() checks below once https://github.com/open-telemetry/opentelemetry-browser/issues/569 is released; they only keep
  // _init()'s unsupported-browser error out of the console
  if (!config.omit?.has('loaf')) {
    if (LoafInstrumentation.isSupported()) {
      instrumentations.push(new LoafInstrumentation());
    } else {
      diagLogger.debug('loaf not supported, skipping');
    }
  }

  if (!config.omit?.has('user-timing')) {
    instrumentations.push(new UserTimingInstrumentation(config['user-timing']));
  }

  if (!config.omit?.has('element-timing')) {
    if (ElementTimingInstrumentation.isSupported()) {
      instrumentations.push(new ElementTimingInstrumentation());
    } else {
      diagLogger.debug('element-timing not supported, skipping');
    }
  }

  if (!config.omit?.has('soft-navigation-performance')) {
    if (
      SoftNavigationPerformanceInstrumentation.isSupported(
        config['soft-navigation-performance']?.navigationHost,
      )
    ) {
      instrumentations.push(
        new SoftNavigationPerformanceInstrumentation({
          signalBuffer,
          ...config['soft-navigation-performance'],
        }),
      );
    } else {
      diagLogger.debug('soft-navigation-performance not supported, skipping');
    }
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
        withNetworkIgnoreUrls(config, '@opentelemetry/instrumentation-fetch'),
      ),
    );
  }

  if (!config.omit?.has('@opentelemetry/instrumentation-xml-http-request')) {
    instrumentations.push(
      new XMLHttpRequestInstrumentation(
        withNetworkIgnoreUrls(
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
 * The config of the fetch or XHR instrumentation, with `network.ignoreUrls`
 * ahead of its own `ignoreUrls`.
 */
export const withNetworkIgnoreUrls = <
  Key extends
    | '@opentelemetry/instrumentation-fetch'
    | '@opentelemetry/instrumentation-xml-http-request',
>(
  config: DefaultInstrumentationConfig,
  key: Key,
): NonNullable<DefaultInstrumentationConfig[Key]> => ({
  ...config[key],
  ignoreUrls: [
    ...(config.network?.ignoreUrls ?? []),
    ...(config[key]?.ignoreUrls ?? []),
  ],
});
