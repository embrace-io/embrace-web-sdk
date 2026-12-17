import type {
  ContextManager,
  DiagLogger,
  DiagLogLevel,
  TextMapPropagator,
} from '@opentelemetry/api';
import type { Instrumentation } from '@opentelemetry/browser-api';
import type { FetchInstrumentationConfig } from '@opentelemetry/instrumentation-fetch';
import type { XMLHttpRequestInstrumentationConfig } from '@opentelemetry/instrumentation-xml-http-request';
import type { Resource } from '@opentelemetry/resources';
import type {
  BatchLogRecordProcessor,
  LogRecordExporter,
  LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import type { SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace';
import type { LogManager } from '../api-logs/index.ts';
import type { PageManager, PageManagerInternal } from '../api-page/index.ts';
import type { UserSessionManager } from '../api-sessions/index.ts';
import type { TraceManager } from '../api-traces/index.ts';
import type { UserManager } from '../api-users/index.ts';
import type {
  AttributeScrubber,
  VisibilityStateDocument,
} from '../common/index.ts';
import type {
  ClicksInstrumentationArgs,
  DocumentLoadInstrumentationArgs,
  EmptyRootInstrumentationArgs,
  NavigationInstrumentationArgs,
  UserTimingInstrumentationArgs,
  WebVitalsInstrumentationArgs,
} from '../instrumentations/index.ts';
import type {
  LimitManagerInternal,
  UserSessionManagerInternal,
} from '../managers/index.ts';
import type { SignalBuffer } from '../processors/index.ts';
import type { NamespacedStorage, PerformanceManager } from '../utils/index.ts';

export interface DynamicSDKConfig {
  /**
   * Pct of users that are sampled. 100% means all users are sampled.
   *
   * **default**: 100
   */
  samplingPct: number;

  /**
   * Pct of users that should have traceparent headers added to their network spans.
   *
   * **default**: 0
   */
  networkSpansForwardingThreshold?: number;

  /**
   * @deprecated The empty session avoidance feature has been removed. This field is ignored and will be removed in a future major version.
   */
  emptySessionAvoidanceEnabledPct?: number;

  /**
   * Maximum duration of a user session, in seconds. Set by remote config.
   *
   * **default**: 43200 seconds (12 hours)
   */
  userSessionMaxDurationSeconds?: number;

  /**
   * Time with no focused and visible tab (including all tabs closed) after
   * which the user session expires, in seconds. Expiry is applied when the
   * next session part starts. Set by remote config.
   *
   * **default**: 1800 seconds (30 minutes)
   */
  userSessionInactivityTimeoutSeconds?: number;

  /**
   * Time without user input on a focused and visible tab after which the
   * session part and its user session end, in seconds. Input within 30 seconds
   * of the last timer reset does not reset it again, so the timer can fire up
   * to 30 seconds earlier than this value after the last input. Set by remote
   * config.
   *
   * **default**: 1800 seconds (30 minutes)
   */
  userSessionForegroundInactivityTimeoutSeconds?: number;
}

export interface DynamicConfigManager {
  refreshRemoteConfig: () => Promise<void>;
  setConfig: (config: Partial<DynamicSDKConfig>) => void;
  getConfig: () => DynamicSDKConfig;
}

type BaseSDKInitConfig = {
  /**
   * appVersion is used to distinguish between different releases of your application. It can be set here if the value
   * is known in code, otherwise our CLI tool can be used to inject the value at build time.
   *
   * **default**: undefined
   */
  appVersion?: string;

  /**
   * defaultInstrumentationConfig passes options to the instrumentations `initSDK` sets up, and turns any of them off
   * with `enabled: false`.
   *
   * **default**: undefined
   */
  defaultInstrumentationConfig?: DefaultInstrumentationConfig;

  /**
   * instrumentations can be set to include instrumentations beyond the default ones provided by Embrace. This does not
   * override Embrace's default instrumentations, to control those set `defaultInstrumentationConfig` instead.
   * `initSDK` calls `enable()` on each, passing its tracer provider, logger provider and propagator: the `propagator`
   * option, or the SDK's W3C trace context propagator when network span forwarding is on. Only OpenTelemetry Browser
   * instrumentations are supported here, built on any copy of `@opentelemetry/browser-api`. `initSDK` skips an
   * `@opentelemetry/instrumentation` instrumentation, which it recognizes by its `setTracerProvider()` method, without
   * changing it, and logs an error. The option type rejects one too. It skips an entry without an `enable()` method the
   * same way. The default fetch and XHR instrumentations are `@opentelemetry/instrumentation` ones that the SDK builds
   * and enables itself, so this does not apply to them; configure them through `defaultInstrumentationConfig`.
   *
   * **default**: []
   */
  // The OTel JS InstrumentationBase type has isEnabled(), so without the exclusion an OTel JS instrumentation matches
  // Instrumentation.
  instrumentations?: Array<Instrumentation & { setTracerProvider?: never }>;

  /**
   * propagator defines a custom context propagator, registered globally when `registerGlobally` is true and passed to
   * `enable()` of every OpenTelemetry Browser instrumentation, including `instrumentations`, in both modes. The default
   * fetch and XHR instrumentations use the global propagator. Setting it turns network span forwarding off
   *
   * **default**: null
   */
  propagator?: TextMapPropagator | null;

  /**
   * contextManager defines a custom context manager, enabled and registered globally when `registerGlobally` is true
   *
   * **default**: StackContextManager
   */
  contextManager?: ContextManager | null;

  /**
   * resource defines a custom Resource that will be merged with the resource defined in `src/resources/webSdkResource.ts`
   * and included with all produced telemetry
   *
   * **default**: Resource.empty()
   */
  resource?: Resource;

  /**
   * spanProcessors
   * Span processor is an interface which allows hooks for span start and end method invocations.
   * They are invoked in the same order as they were registered.
   * Processors created by the sdk are inserted after processors in this list.
   *
   * **default**: []
   */
  spanProcessors?: SpanProcessor[];

  /**
   * logProcessors
   * LogRecordProcessor is an interface which allows hooks for LogRecord emitting.
   * They are invoked in the same order as they were registered.
   * Processors created by the sdk are inserted after processors in this list.
   *
   * **default**: []
   */
  logProcessors?: LogRecordProcessor[];

  /**
   * logLevel controls the verbosity of the diagnostics written to diagLogger
   *
   * **default**: DiagLogLevel.ERROR
   */
  logLevel?: DiagLogLevel;

  /**
   * AttributeScrubber is an interface that allows scrubbing potentially sensitive data before being emitted by the SDK.
   * Each scrubber specifies an attribute key it is concerned with and a function which is supplied with the string from
   * an AttributeValue whenever that key is encountered on a Log or Span. The string returned by the function is then
   * used in place of the original value
   *
   * **default**: []
   */
  attributeScrubbers?: AttributeScrubber[];

  /**
   * enableDefaultAttributeScrubbing specifies whether the default attribute scrubbers provided the SDK should be used.
   * These default scrubbers redact sensitive information in various url.* attributes, browser.url.full,
   * emb.element_timing.url, and the script and LCP image URLs of the LoAF and web vital records following the
   * recommendations
   * from: https://github.com/open-telemetry/semantic-conventions/blob/3b64cb31022feaacb410bfd6e571c1f19b5fbce0/docs/registry/attributes/url.md?plain=1#L33
   *
   * **default**: true
   */
  enableDefaultAttributeScrubbing?: boolean;

  /**
   * additionalQueryParamsToScrub specifies a list of query string parameter keys whose values will be scrubbed by the
   * default attribute scrubber. This list is in addition to the default keys that are checked by the SDK one provided
   * by the SDK, see DEFAULT_SENSITIVE_TOKENS in src/sdk/defaultAttributeScrubbers.ts, and to any key ending in "token",
   * which the SDK always scrubs. Each key matches literally and case-insensitively, in the query string or the fragment.
   *
   * **default**: []
   */
  additionalQueryParamsToScrub?: string[];

  /**
   * diagLogger receives the diagnostics of the SDK, its instrumentations and the OpenTelemetry components it uses, at
   * logLevel and above. initSDK installs it as the global `diag` logger, so a call from a component logger passes the
   * component's namespace first, such as `'embrace-sdk'`. It must not write back to the global `diag`, as a logger from
   * `diag.createComponentLogger` does.
   *
   * **default**: a console logger
   */
  diagLogger?: DiagLogger;

  /**
   * embraceDataURL is used to specify a custom Embrace data URL. This is only used for testing purposes.
   */
  embraceDataURL?: string;

  /**
   * embraceConfigURL is used to specify a custom Embrace configuration URL. This is only used for testing purposes.
   */
  embraceConfigURL?: string;

  /**
   * dynamicSDKConfigManager is used to manage dynamic SDK configuration. The manager can connect to a
   * remote configuration service to fetch the latest configuration. By default, the SDK will use a config manager that
   * fetches configuration from the Embrace dashboard if an appID is provided.
   *
   * **default**: undefined
   */
  dynamicSDKConfigManager?: DynamicConfigManager;

  /**
   * dynamicSDKConfig is an optional object that can be used to configure the SDK. Everything in this configuration
   * can be set dynamically at any time after the SDK has been initialized.
   * If an Embrace appID is provided, the configuration can be set remotely through the Embrace dashboard.
   *
   * **default**: EmbraceDynamicConfigManager
   */
  dynamicSDKConfig?: Partial<DynamicSDKConfig>;

  /**
   * registerGlobally is used to specify whether the SDK should register itself globally. This is useful when
   * the SDK is used in multiple applications on the same page, and you want to avoid telemetry from one application
   * to interfere with another.
   */
  registerGlobally?: boolean;

  /**
   * Whether the SDK injects a traceparent header on network requests is normally decided through a sample percentage
   * retrieved from remote configuration. When blockNetworkSpanForwarding is true the SDK never injects these headers
   * even if set through remote configuration.
   *
   * **default**: false
   */
  blockNetworkSpanForwarding?: boolean;

  /**
   * restrictedProtocols defines a set of protocols where the SDK should not operate. In `initSDK` if the current
   * `window.location` is on one of these protocols the SDK will stop initialization. When adding protocols, include
   * the final ":" as per https://developer.mozilla.org/en-US/docs/Web/API/URL/protocol
   *
   * **default**: new Set(['file:'])
   */
  restrictedProtocols?: Set<string>;

  /**
   * useDocumentTitleAsPageLabel enables the fallback to document.title for page label when a custom label is not set.
   *
   * **default**: true
   */
  useDocumentTitleAsPageLabel?: boolean;

  /**
   * @experimental
   * ignoreFocusForSessionParts drops the window focus requirement for session parts: a part starts and stays active
   * while the tab is visible, whether or not its window has focus. Blur does not end the part, and user input on a
   * visible but unfocused window counts as activity for `userSessionForegroundInactivityTimeoutSeconds`. Since more
   * than one window can be visible at once, more than one tab can hold an active session part of the same user session,
   * each with its own foreground inactivity timer. Known limitations: an idle visible window ends the user session after
   * `userSessionForegroundInactivityTimeoutSeconds` even while the user is active in another window, and a tab that
   * hides writes an inactivity deadline that a part still active in another tab does not refresh, so a tab that starts
   * a part after that deadline starts a new user session.
   *
   * **default**: false
   */
  ignoreFocusForSessionParts?: boolean;
};

/*
 * Remaining configuration is split between these types to reflect the fact that an Embrace appID is optional ONLY when
 * either custom spanExporters or custom logExporters have been defined
 */
type EmbraceExportSDKInitConfig = {
  /**
   * appID is a unique identifier for your application. It is used to identify your application in Embrace, and can be
   * found in the Embrace dashboard. This can only be omitted if at least one spanExporter or logExporter is setup to
   * send data to a collector other than Embrace.
   *
   * **default**: undefined
   */
  appID: string;

  spanExporters?: SpanExporter[];
  logExporters?: LogRecordExporter[];
};

type LogExportSDKInitConfig = {
  /**
   * logExporters can be set to export logs to a collector other than Embrace. If `appID` is omitted at lease one
   * exporter needs to be set here, or in `spanExporters`.
   *
   * **default**: []
   */
  logExporters: [LogRecordExporter, ...LogRecordExporter[]];

  appID?: string;
  spanExporters?: SpanExporter[];
};

type SpanExportSDKInitConfig = {
  /**
   * spanExporters can be set to export span to a collector other than Embrace. If `appID` is omitted at lease one
   * exporter needs to be set here, or in `logExporters`.
   *
   * **default**: []
   */
  spanExporters: [SpanExporter, ...SpanExporter[]];

  appID?: string;
  logExporters?: LogRecordExporter[];
};

export type SDKInitConfig = BaseSDKInitConfig &
  (
    | EmbraceExportSDKInitConfig
    | LogExportSDKInitConfig
    | SpanExportSDKInitConfig
  );

export interface SDKControl {
  /**
   * @deprecated Will be removed in a future major version. The SDK exports
   * spans when a session part ends, so this method does not flush Embrace's
   * own span buffer. Call `session.endUserSession()` instead to end the
   * active user session and trigger a real export of buffered spans.
   *
   * Currently flushes logs and any user-supplied span exporter, but leaves
   * Embrace's span buffer untouched.
   */
  flush: () => Promise<void>;
  setDynamicConfig: (config: Partial<DynamicSDKConfig>) => void;
  log: LogManager;
  trace: TraceManager;
  session: UserSessionManager;
  user: UserManager;
  page: PageManager;
}

export interface SetupUserArgs {
  registerGlobally?: boolean;
  sdkLocalStorage: NamespacedStorage;
}

export interface SetupUserSessionArgs {
  limitManager: LimitManagerInternal;
  perf: PerformanceManager;
  registerGlobally?: boolean;
  sdkLocalStorage: NamespacedStorage;
  visibilityDoc: VisibilityStateDocument;
  dynamicConfigManager: DynamicConfigManager;
  ignoreFocusForSessionParts?: boolean;
}

export interface SetupTracesArgs {
  resource: Resource;
  userManager: UserManager;
  spanExporters?: SpanExporter[];
  spanProcessors: SpanProcessor[];
  propagator?: TextMapPropagator | null;
  contextManager?: ContextManager | null;
  attributeScrubbers: AttributeScrubber[];
  dynamicSDKConfig?: DynamicSDKConfig;
  registerGlobally?: boolean;
  embraceSpanProcessor?: SpanProcessor;
  embraceExporterEndpoints?: readonly string[];
  pageManager: PageManagerInternal;
  perf: PerformanceManager;
  signalBuffer?: SignalBuffer;
  diagLogger: DiagLogger;
}

export interface SetupLogsArgs {
  resource: Resource;
  userManager: UserManager;
  logExporters?: LogRecordExporter[];
  logProcessors: LogRecordProcessor[];
  userSessionManager: UserSessionManagerInternal;
  limitManager: LimitManagerInternal;
  attributeScrubbers: AttributeScrubber[];
  perf: PerformanceManager;
  registerGlobally?: boolean;
  embraceLogProcessor?: BatchLogRecordProcessor;
  sdkLocalStorage: NamespacedStorage;
  pageManager: PageManagerInternal;
  visibilityDoc: VisibilityStateDocument;
  signalBuffer?: SignalBuffer;
  diagLogger: DiagLogger;
}

export interface SetupPageArgs {
  useDocumentTitleAsPageLabel?: boolean;
  registerGlobally?: boolean;
  userSessionManager: UserSessionManagerInternal;
  perf: PerformanceManager;
}

/** The option every instrumentation entry of `defaultInstrumentationConfig` accepts. */
export interface DefaultInstrumentationEntry {
  /** `false` leaves the instrumentation out. */
  enabled?: boolean;
}

/**
 * Options of the instrumentations `initSDK` sets up, by name. Every instrumentation entry accepts `enabled: false`.
 * `empty-root` runs only when its entry is set.
 */
export interface DefaultInstrumentationConfig {
  click?: ClicksInstrumentationArgs & DefaultInstrumentationEntry;
  'web-vital'?: WebVitalsInstrumentationArgs & DefaultInstrumentationEntry;
  'user-timing'?: UserTimingInstrumentationArgs & DefaultInstrumentationEntry;
  'document-load'?: DocumentLoadInstrumentationArgs &
    DefaultInstrumentationEntry;
  navigation?: NavigationInstrumentationArgs & DefaultInstrumentationEntry;

  exception?: DefaultInstrumentationEntry;
  'rage-click'?: DefaultInstrumentationEntry;
  'max-scroll-depth'?: DefaultInstrumentationEntry;
  'first-interaction'?: DefaultInstrumentationEntry;
  loaf?: DefaultInstrumentationEntry;
  'element-timing'?: DefaultInstrumentationEntry;
  'soft-navigation-performance'?: DefaultInstrumentationEntry;
  'server-timing'?: DefaultInstrumentationEntry;
  'dom-state'?: DefaultInstrumentationEntry;

  // enabled is the entry's switch, not upstream's: both are constructed with enabled: false and initSDK enables them
  // once the providers exist.
  /**
   * Options of `FetchInstrumentation` from `@opentelemetry/instrumentation-fetch`. `ignoreUrls` must be an array of
   * strings and RegExps, or `initSDK` logs an error and returns `false`.
   */
  fetch?: Omit<FetchInstrumentationConfig, 'enabled'> &
    DefaultInstrumentationEntry;
  /**
   * Options of `XMLHttpRequestInstrumentation` from `@opentelemetry/instrumentation-xml-http-request`. `ignoreUrls` must
   * be an array of strings and RegExps, or `initSDK` logs an error and returns `false`.
   */
  xhr?: Omit<XMLHttpRequestInstrumentationConfig, 'enabled'> &
    DefaultInstrumentationEntry;

  'empty-root'?:
    | (EmptyRootInstrumentationArgs & DefaultInstrumentationEntry)
    | (Partial<EmptyRootInstrumentationArgs> & { enabled: false });

  /**
   * Removed: `initSDK` logs an error and ignores it, so every instrumentation it names stays on. Set `enabled: false` on
   * the entry of the instrumentation to leave out.
   */
  omit?: never;
  /** Removed: `initSDK` logs an error and ignores it. Use the `fetch` entry. */
  '@opentelemetry/instrumentation-fetch'?: never;
  /** Removed: `initSDK` logs an error and ignores it. Use the `xhr` entry. */
  '@opentelemetry/instrumentation-xml-http-request'?: never;
  /** Removed: `initSDK` logs an error and ignores it. Set `ignoreUrls` on the `fetch` and `xhr` entries. */
  network?: never;
}

export interface SDKRegistryManager {
  register: (sdk: SDKControl) => void;
  clear: () => void;
  registered: () => SDKControl | null;
}
