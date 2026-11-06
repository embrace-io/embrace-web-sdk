import {
  context,
  DiagConsoleLogger,
  DiagLogLevel,
  diag,
  logs,
  propagation,
  trace,
} from '@opentelemetry/api';
import type { InstrumentationDeps } from '@opentelemetry/browser-api';
import type { Instrumentation as OTelJSInstrumentation } from '@opentelemetry/instrumentation';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { emptyResource } from '@opentelemetry/resources';
import type {
  BatchLogRecordProcessorBrowserOptions,
  LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import type { SpanProcessor } from '@opentelemetry/sdk-trace';
import {
  BatchSpanProcessor,
  StackContextManager,
} from '@opentelemetry/sdk-trace';
import { log } from '../api-logs/index.ts';
import { page } from '../api-page/index.ts';
import { session } from '../api-sessions/index.ts';
import { trace as embraceTrace } from '../api-traces/index.ts';
import { user } from '../api-users/index.ts';
import type { AttributeScrubber } from '../common/index.ts';
import {
  EmbraceLogExporter,
  EmbraceTraceExporter,
  getLogEndpoint,
  getTraceEndpoint,
} from '../exporters/index.ts';
import type { EmbraceInstrumentationDeps } from '../instrumentations/EmbraceInstrumentationBase/index.ts';
import { EmbraceInstrumentationBase } from '../instrumentations/EmbraceInstrumentationBase/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceDynamicConfigManager,
  EmbraceLimitManager,
  EmbraceLoggerProvider,
  EmbraceLogManager,
  EmbracePageManager,
  EmbraceSDKFeaturesManager,
  EmbraceTraceManager,
  EmbraceTracerProvider,
  EmbraceUserManager,
  EmbraceUserSessionManager,
} from '../managers/index.ts';
import {
  BrowserLogRecordProcessor,
  BrowserSpanProcessor,
  EmbraceLogRecordProcessor,
  EmbraceNetworkSpanProcessor,
  EmbraceSessionPartBatchedSpanProcessor,
  LogRecordScrubProcessor,
  PageLogRecordProcessor,
  PageSpanProcessor,
  PerfClockLagLogRecordProcessor,
  PerfClockLagSpanProcessor,
  SignalBuffer,
  SignalCorrelationLogRecordProcessor,
  SignalCorrelationSpanProcessor,
  SpanScrubProcessor,
  UserLogRecordProcessor,
  UserSessionLogRecordProcessor,
  UserSpanProcessor,
} from '../processors/index.ts';
import { EmbraceW3CTraceContextPropagator } from '../propagators/index.ts';
import {
  getWebSDKOverridableResource,
  getWebSDKResource,
} from '../resources/index.ts';
import {
  NamespacedStorage,
  nsfConfigValidation,
  OTelPerformanceManager,
  SDK_LOAD_ORIGIN_OFFSET,
  withConsoleOnReentry,
} from '../utils/index.ts';
import {
  getDefaultAttributeScrubbers,
  getDefaultURLScrubber,
} from './defaultAttributeScrubbers.ts';
import { registry } from './registry.ts';
import { setupDefaultInstrumentations } from './setupDefaultInstrumentations.ts';
import type {
  DefaultInstrumentationConfig,
  DynamicSDKConfig,
  SDKControl,
  SDKInitConfig,
  SetupLogsArgs,
  SetupPageArgs,
  SetupTracesArgs,
  SetupUserArgs,
  SetupUserSessionArgs,
} from './types.ts';
import { validateAppID, validateAppVersion } from './utils.ts';

export const initSDK = (
  {
    appID,
    appVersion,
    resource = emptyResource(),
    spanExporters = [],
    logExporters = [],
    spanProcessors = [],
    propagator = null,
    defaultInstrumentationConfig,
    instrumentations = [],
    contextManager = null,
    logProcessors = [],
    attributeScrubbers = [],
    enableDefaultAttributeScrubbing = true,
    additionalQueryParamsToScrub = [],
    logLevel = DiagLogLevel.ERROR,
    embraceDataURL,
    embraceConfigURL,
    diagLogger: providedDiagLogger,
    dynamicSDKConfigManager: providedDynamicSDKConfigManager,
    dynamicSDKConfig,
    registerGlobally = true,
    blockNetworkSpanForwarding = false,
    restrictedProtocols = new Set(['file:']),
    useDocumentTitleAsPageLabel = true,
    ignoreFocusForSessionParts = false,
  }: SDKInitConfig = {} as SDKInitConfig,
): SDKControl | false => {
  const diagLogger = diag.createComponentLogger({ namespace: 'embrace-sdk' });
  try {
    if (registerGlobally) {
      const existingSDK = registry.registered();
      if (existingSDK !== null) {
        diagLogger.warn(
          'SDK has already been successfully initialized, skipping this invocation of initSDK',
        );
        return existingSDK;
      }
    }

    diag.setLogger(
      providedDiagLogger
        ? withConsoleOnReentry(providedDiagLogger)
        : new DiagConsoleLogger(),
      { logLevel },
    );

    if (typeof window === 'undefined') {
      diagLogger.warn('browser not detected, skipping initialization');
      return false;
    }

    const perf = new OTelPerformanceManager();
    const initOriginOffset = perf.getOffsetFromOrigin();

    const validatedAppID = validateAppID(appID);
    const validatedAppVersion = validateAppVersion(appVersion);

    const sendingToEmbrace = validatedAppID !== undefined;

    if (!sendingToEmbrace && !logExporters.length && !spanExporters.length) {
      throw new Error(
        'when appID is omitted, at least one logExporter or spanExporter must be set',
      );
    }

    // The instrumentations iterate it on every request: a single RegExp would
    // throw into the app's fetch and XHR calls, and a single string would match
    // nothing. They turn any item other than a string into a RegExp, so
    // undefined matches every URL and some objects throw. A JavaScript caller
    // can pass null for no URLs.
    for (const entry of ['fetch', 'xhr'] as const) {
      const ignoreUrls: unknown =
        defaultInstrumentationConfig?.[entry]?.ignoreUrls;
      if (ignoreUrls === undefined || ignoreUrls === null) {
        continue;
      }
      if (!Array.isArray(ignoreUrls)) {
        throw new Error(
          `defaultInstrumentationConfig.${entry}.ignoreUrls must be an array`,
        );
      }
      // entries() also visits the holes of a sparse array, as undefined.
      for (const [index, item] of ignoreUrls.entries()) {
        if (typeof item !== 'string' && !(item instanceof RegExp)) {
          throw new Error(
            `defaultInstrumentationConfig.${entry}.ignoreUrls[${index}] must be a string or RegExp`,
          );
        }
      }
    }

    if (restrictedProtocols.has(window.location.protocol)) {
      throw new Error(
        `not initializing due to restricted protocol: ${window.location.protocol}`,
      );
    }

    if (sendingToEmbrace && typeof CompressionStream === 'undefined') {
      throw new Error(
        'CompressionStream is not supported in this browser and required for data compression.',
      );
    }

    const namespace = appID ?? undefined;
    const sdkLocalStorage = NamespacedStorage.fromWindow('localStorage', {
      namespace,
      diag: diagLogger,
    });
    const sdkTabStorage = NamespacedStorage.fromWindow('sessionStorage', {
      namespace,
      diag: diagLogger,
    });

    const resourceWithWebSDKAttributes = getWebSDKOverridableResource()
      .merge(resource)
      .merge(
        getWebSDKResource({
          diagLogger,
          appVersion: validatedAppVersion,
          tabStorage: sdkTabStorage,
        }),
      );

    const userManager = setupUser({ registerGlobally, sdkLocalStorage });
    const enduserPseudoID = userManager.getEmbraceUserId();
    if (sendingToEmbrace && !enduserPseudoID) {
      throw new Error('userID is required when using Embrace exporter');
    }

    const dynamicConfigManager =
      providedDynamicSDKConfigManager ??
      new EmbraceDynamicConfigManager({
        appID: validatedAppID,
        appVersion: validatedAppVersion,
        embraceConfigURL,
        defaultConfig: dynamicSDKConfig,
        deviceId: enduserPseudoID,
        storage: sdkLocalStorage,
      });
    void dynamicConfigManager.refreshRemoteConfig();

    const sdkFeaturesManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager,
      deviceId: enduserPseudoID,
      blockNetworkSpanForwarding,
    });

    if (!sdkFeaturesManager.isSDKEnabled()) {
      diagLogger.debug('SDK is disabled, skipping initialization.');

      return false;
    }

    window.addEventListener('pageshow', (event) =>
      perf.setZeroTimeOffset(event.timeStamp),
    );
    // A sleep is noticed on the first clock read after it, and the origin
    // boundary is set to the read before that, so only a read just before the
    // sleep matters: blur came before every sleep in testing, and
    // visibilitychange covers a page that was already hidden.
    window.addEventListener('blur', perf.checkDrift);
    window.document.addEventListener('visibilitychange', perf.checkDrift);

    const nsfValid = nsfConfigValidation({
      featureManager: sdkFeaturesManager,
      diag: diagLogger,
      registerGlobally,
      defaultInstrumentationConfig,
      propagator,
    });

    const limitManager = new EmbraceLimitManager(DEFAULT_LIMITS);

    const finalAttributeScrubbers: AttributeScrubber[] = [
      ...(enableDefaultAttributeScrubbing
        ? getDefaultAttributeScrubbers(additionalQueryParamsToScrub)
        : []),
      ...attributeScrubbers,
    ];

    const userSessionManager = setupUserSession({
      limitManager,
      perf,
      registerGlobally,
      sdkLocalStorage,
      visibilityDoc: window.document,
      dynamicConfigManager,
      ignoreFocusForSessionParts,
    });

    let embraceSpanProcessor:
      | EmbraceSessionPartBatchedSpanProcessor
      | undefined;
    let embraceLogProcessor: BatchLogRecordProcessor | undefined;
    const embraceExporterEndpoints: string[] = [];
    if (sendingToEmbrace) {
      embraceExporterEndpoints.push(
        getTraceEndpoint(validatedAppID, embraceDataURL),
        getLogEndpoint(validatedAppID, embraceDataURL),
      );
      embraceSpanProcessor = new EmbraceSessionPartBatchedSpanProcessor({
        exporter: new EmbraceTraceExporter({
          appID: validatedAppID,
          embraceDataURL,
          userID: enduserPseudoID,
        }),
        limitManager,
        userSessionManager,
      });

      // TODO: drop this annotation and its import with the OTel JS 3.0 upgrade,
      // where the browser processor's options declare this flag. On 0.x the
      // default type entry resolves to the Node processor, which lacks it.
      const embraceLogProcessorOptions: BatchLogRecordProcessorBrowserOptions =
        {
          exporter: new EmbraceLogExporter({
            appID: validatedAppID,
            embraceDataURL,
            userID: enduserPseudoID,
          }),
          // The built-in hide flush registers in this constructor, before the
          // session manager's listener, so it would run before the part ends and
          // miss the logs its end listeners emit. setupLogs flushes after it.
          disableAutoFlushOnDocumentHide: true,
        };
      embraceLogProcessor = new BatchLogRecordProcessor(
        embraceLogProcessorOptions,
      );
    }

    const pageManager = setupPage({
      useDocumentTitleAsPageLabel,
      registerGlobally,
      userSessionManager,
      perf,
    });

    // The correlation buffer is only needed to back-fill soft-navigation
    // spans, so skip creating it when that instrumentation is off.
    const softNavigationEnabled =
      defaultInstrumentationConfig?.['soft-navigation-performance']?.enabled !==
      false;
    const signalBuffer = softNavigationEnabled ? new SignalBuffer() : undefined;
    const tracePropagator = nsfValid
      ? new EmbraceW3CTraceContextPropagator()
      : propagator;

    const { tracerProvider, embraceTraceManager } = setupTraces({
      resource: resourceWithWebSDKAttributes,
      userManager,
      spanExporters,
      spanProcessors,
      propagator: tracePropagator,
      contextManager,
      attributeScrubbers: finalAttributeScrubbers,
      registerGlobally,
      embraceSpanProcessor,
      embraceExporterEndpoints,
      pageManager,
      perf,
      signalBuffer,
      diagLogger,
    });

    userSessionManager.setTracerProvider(tracerProvider);
    // No-op if the tab is hidden/unfocused at init; the first part starts
    // on the next engagement via the manager's browser-activity listeners.
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    const { loggerProvider, embraceLogManager } = setupLogs({
      resource: resourceWithWebSDKAttributes,
      userManager,
      logExporters,
      logProcessors,
      userSessionManager,
      limitManager,
      attributeScrubbers: finalAttributeScrubbers,
      perf,
      registerGlobally,
      embraceLogProcessor,
      sdkLocalStorage,
      pageManager,
      visibilityDoc: window.document,
      signalBuffer,
      diagLogger,
    });

    // Enabled last: enable(deps) and registerInstrumentations need the providers set up above.
    const instrumentationDeps: InstrumentationDeps = {
      tracerProvider,
      loggerProvider,
      propagator: tracePropagator ?? undefined,
    };
    // Only Embrace instrumentations get the managers, which are internal. Passed in both registerGlobally modes, so
    // they use this instance's managers, not the global ones.
    const embraceInstrumentationDeps: EmbraceInstrumentationDeps = {
      ...instrumentationDeps,
      userSessionManager,
      logManager: embraceLogManager,
      limitManager,
      perf,
      pageManager,
      signalBuffer,
      scrubURL: enableDefaultAttributeScrubbing
        ? getDefaultURLScrubber(additionalQueryParamsToScrub)
        : undefined,
    };
    // Removed options are typed never, so only a JavaScript caller passes them.
    const removedKeys = REMOVED_DEFAULT_INSTRUMENTATION_KEYS.filter(
      (key) => defaultInstrumentationConfig?.[key] !== undefined,
    );
    if (removedKeys.length > 0) {
      diagLogger.error(
        `ignored removed defaultInstrumentationConfig options ${removedKeys.join(', ')}: see ${UPGRADING_URL}`,
      );
    }
    const defaultInstrumentations = setupDefaultInstrumentations(
      defaultInstrumentationConfig,
    );
    // Checked as unknown: JavaScript callers can pass anything.
    const userInstrumentations = instrumentations.filter(
      (instrumentation: unknown, index) => {
        const reason = skipReason(instrumentation);
        if (reason) {
          // Left as it is: the caller may register an OTel JS one with registerInstrumentations.
          diagLogger.error(
            `skipped ${instrumentationLabel(instrumentation, index)}: ${reason}`,
          );
        }
        return !reason;
      },
    );
    // Per item so both kinds still enable in array order, and a throwing enable()
    // neither stops the rest nor fails initSDK after the globals are set.
    for (const instrumentation of [
      ...defaultInstrumentations,
      ...userInstrumentations,
    ]) {
      try {
        if (isOTelJSInstrumentation(instrumentation)) {
          registerInstrumentations({
            tracerProvider,
            loggerProvider,
            instrumentations: [instrumentation],
          });
        } else {
          instrumentation.enable(
            instrumentation instanceof EmbraceInstrumentationBase
              ? embraceInstrumentationDeps
              : instrumentationDeps,
          );
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Unknown error.';
        diagLogger.error(
          `failed to enable ${instrumentation.instrumentationName}: ${message}`,
          e,
        );
      }
    }

    diagLogger.info('successfully initialized the SDK');

    const sdkControl: SDKControl = {
      setDynamicConfig: (config: Partial<DynamicSDKConfig>) => {
        dynamicConfigManager.setConfig(config);
      },
      flush: async () => {
        await tracerProvider.forceFlush();
        await loggerProvider.forceFlush();
      },
      log: embraceLogManager,
      trace: embraceTraceManager,
      session: userSessionManager,
      user: userManager,
      page: pageManager,
    };

    if (registerGlobally) {
      registry.register(sdkControl);
    }

    userSessionManager.recordSDKStartupTimings({
      initDuration: perf.getOffsetFromOrigin() - initOriginOffset,
      loadOriginOffset: SDK_LOAD_ORIGIN_OFFSET,
      initOriginOffset,
    });

    return sdkControl;
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Unknown error.';
    diagLogger.error(`failed to initialize the SDK: ${message}`);
    return false;
  }
};

const UPGRADING_URL =
  'https://github.com/embrace-io/embrace-web-sdk/blob/main/packages/web-sdk/UPGRADING.md';

const REMOVED_DEFAULT_INSTRUMENTATION_KEYS = [
  'omit',
  '@opentelemetry/instrumentation-fetch',
  '@opentelemetry/instrumentation-xml-http-request',
  'network',
] as const satisfies ReadonlyArray<keyof DefaultInstrumentationConfig>;

// The OTel JS Instrumentation interface requires setTracerProvider, and no browser-api instrumentation has it.
// isEnabled() is on both from @opentelemetry/instrumentation 0.300, and instanceof misses other copies of either.
const isOTelJSInstrumentation = (
  value: object,
): value is Pick<OTelJSInstrumentation, 'setTracerProvider'> =>
  'setTracerProvider' in value && typeof value.setTracerProvider === 'function';

const skipReason = (value: unknown): string | undefined => {
  if (typeof value !== 'object' || value === null) {
    return 'not an instrumentation';
  }
  if (isOTelJSInstrumentation(value)) {
    return 'built on @opentelemetry/instrumentation, not @opentelemetry/browser-api';
  }
  // enable() is the only method initSDK calls on an entry.
  return 'enable' in value && typeof value.enable === 'function'
    ? undefined
    : 'not an instrumentation';
};

// String(value) prints a class passed without `new` as its source.
const instrumentationLabel = (value: unknown, index: number): string =>
  typeof value === 'object' && value !== null && 'instrumentationName' in value
    ? String(value.instrumentationName)
    : `instrumentations[${index}]`;

const setupUser = ({ registerGlobally, sdkLocalStorage }: SetupUserArgs) => {
  const embraceUserManager = new EmbraceUserManager({
    storage: sdkLocalStorage,
  });

  if (registerGlobally) {
    user.setGlobalUserManager(embraceUserManager);
  }

  return embraceUserManager;
};

const setupUserSession = ({
  limitManager,
  perf,
  registerGlobally,
  sdkLocalStorage,
  visibilityDoc,
  dynamicConfigManager,
  ignoreFocusForSessionParts,
}: SetupUserSessionArgs) => {
  const embraceUserSessionManager = new EmbraceUserSessionManager({
    limitManager,
    perf,
    storage: sdkLocalStorage,
    visibilityDoc,
    dynamicConfigManager,
    ignoreFocus: ignoreFocusForSessionParts,
  });

  if (registerGlobally) {
    session.setGlobalUserSessionManager(embraceUserSessionManager);
  }

  return embraceUserSessionManager;
};

const setupTraces = ({
  resource,
  userManager,
  spanExporters,
  spanProcessors = [],
  propagator = null,
  contextManager = null,
  attributeScrubbers,
  registerGlobally,
  embraceSpanProcessor,
  embraceExporterEndpoints,
  pageManager,
  perf,
  signalBuffer,
  diagLogger,
}: SetupTracesArgs) => {
  const finalSpanProcessors: SpanProcessor[] = [
    ...spanProcessors,
    new BrowserSpanProcessor({ pageManager }),
    new EmbraceNetworkSpanProcessor({ embraceExporterEndpoints }),
    new UserSpanProcessor({ userManager }),
    new PageSpanProcessor({ pageManager }),
    new PerfClockLagSpanProcessor({ perf }),
    new SpanScrubProcessor({ attributeScrubbers }),
    // Placement in this chain does not affect the stamp: every
    // processor's onEnding runs before any onEnd (the batcher exports at
    // onEnd), so the soft-navigation span still sees the full window.
    ...(signalBuffer
      ? [
          new SignalCorrelationSpanProcessor({
            buffer: signalBuffer,
          }),
        ]
      : []),
  ];

  spanExporters?.forEach((exporter) => {
    finalSpanProcessors.push(new BatchSpanProcessor({ exporter }));
  });

  if (embraceSpanProcessor) {
    finalSpanProcessors.push(embraceSpanProcessor);
  }

  // The trace manager, the user session manager, the instrumentations and, when registered
  // globally, the OTel trace API all get their tracers here, so all of them keep span times on the
  // wall clock across a sleep.
  const tracerProvider = new EmbraceTracerProvider({
    perf,
    resource,
    spanProcessors: finalSpanProcessors,
    spanLimits: {
      // Session properties are stored as attributes on the session part span,
      // add a buffer here so that there is room for our internal attributes
      attributeCountLimit: DEFAULT_LIMITS.maxAllowed.session_property * 2,
      // Breadcrumbs are stored as events on the session part span, add a
      // buffer here so that there is room for our internal events
      eventCountLimit: DEFAULT_LIMITS.maxAllowed.breadcrumb * 2,
    },
  });

  // Passed directly in both modes, so the SDK APIs keep working when the global cannot be registered.
  const embraceTraceManager = new EmbraceTraceManager({ tracerProvider });

  if (registerGlobally) {
    embraceTrace.setGlobalTraceManager(embraceTraceManager);
    // Fails for the same reasons as setGlobalLoggerProvider in setupLogs
    if (!trace.setGlobalTracerProvider(tracerProvider)) {
      diagLogger.warn(
        'failed to register the global TracerProvider, so trace.getTracer() will not reach the SDK',
      );
    }
    // Unset leaves the no-op propagator: no traceparent inject or extract
    if (propagator) {
      propagation.setGlobalPropagator(propagator);
    }
    // null and undefined both default to StackContextManager; pass a no-op manager to disable context
    const activeContextManager = contextManager || new StackContextManager();
    activeContextManager.enable();
    context.setGlobalContextManager(activeContextManager);
  }

  return { tracerProvider, embraceTraceManager };
};

const setupLogs = ({
  resource,
  userManager,
  logExporters,
  logProcessors,
  userSessionManager,
  limitManager,
  attributeScrubbers,
  perf,
  registerGlobally,
  embraceLogProcessor,
  sdkLocalStorage,
  pageManager,
  visibilityDoc,
  signalBuffer,
  diagLogger,
}: SetupLogsArgs) => {
  const finalLogProcessors: LogRecordProcessor[] = [
    ...logProcessors,
    new UserSessionLogRecordProcessor({
      userSessionManager,
    }),
    new BrowserLogRecordProcessor({ pageManager }),
    new EmbraceLogRecordProcessor({ pageManager }),
    new UserLogRecordProcessor({ userManager }),
    new LogRecordScrubProcessor({ attributeScrubbers }),
    new PageLogRecordProcessor({ pageManager }),
    new PerfClockLagLogRecordProcessor({ perf }),
    // Must run after UserSessionLogRecordProcessor, which stamps the
    // synthetic log id this processor records into the shared buffer.
    // Keeping it last to prevent any ordering issues.
    ...(signalBuffer
      ? [
          new SignalCorrelationLogRecordProcessor({
            buffer: signalBuffer,
          }),
        ]
      : []),
  ];

  logExporters?.forEach((exporter) => {
    finalLogProcessors.push(new BatchLogRecordProcessor({ exporter }));
  });

  if (embraceLogProcessor) {
    finalLogProcessors.push(embraceLogProcessor);
    // Replaces the processor's disabled hide flush. Must be added after the
    // session manager's visibilitychange listener (attached in
    // setTracerProvider): that one ends the part, and the logs its end
    // listeners emit have to be buffered before this flush takes them.
    visibilityDoc.addEventListener?.('visibilitychange', () => {
      if (visibilityDoc.visibilityState === 'hidden') {
        embraceLogProcessor.forceFlush().catch((error: unknown) => {
          diag.warn('failed to flush logs on visibilitychange', error);
        });
      }
    });
  }

  // The log manager, the instrumentations and, when registered globally, the OTel logs API
  // all get their loggers here, so all of them stamp logs on the SDK clock.
  const loggerProvider = new EmbraceLoggerProvider({
    resource,
    processors: finalLogProcessors,
    perf,
  });

  const embraceLogManager = new EmbraceLogManager({
    userSessionManager,
    limitManager,
    loggerProvider,
    storage: sdkLocalStorage,
    visibilityDoc,
  });

  if (registerGlobally) {
    // Fails when a LoggerProvider is already registered, or when the page's OTel global
    // belongs to another API version (such as api 1.9 from OTel JS 2.x).
    if (!logs.setGlobalLoggerProvider(loggerProvider)) {
      diagLogger.warn(
        'failed to register the global LoggerProvider, so logs.getLogger() will not reach the SDK',
      );
    }
    log.setGlobalLogManager(embraceLogManager);
  }

  return { loggerProvider, embraceLogManager };
};

const setupPage = ({
  useDocumentTitleAsPageLabel,
  registerGlobally,
  userSessionManager,
  perf,
}: SetupPageArgs) => {
  const embracePageManager = new EmbracePageManager({
    useDocumentTitleAsPageLabel,
    userSessionManager,
    perf,
  });

  if (registerGlobally) {
    page.setGlobalPageManager(embracePageManager);
  }

  return embracePageManager;
};
