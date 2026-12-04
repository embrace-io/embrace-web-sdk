import type { DiagLogger, TracerProvider } from '@opentelemetry/api';
import type {
  SessionPartEndReason,
  SessionPartStartedEvent,
  SessionPartStartReason,
  UserSessionEndReason,
  UserSessionManager,
} from '../../api-sessions/manager/types.ts';
import type { VisibilityStateDocument } from '../../common/index.ts';
import type { DynamicConfigManager } from '../../sdk/index.ts';
import type {
  NamespacedStorage,
  PerformanceManager,
} from '../../utils/index.ts';
import type { LimitManagerInternal } from '../EmbraceLimitManager/index.ts';
import type {
  SessionPartCounters,
  SessionPartCounts,
} from './utils/SessionPartCounters.ts';

export interface UserSessionState {
  /**
   * Bumped when the shape of this blob changes incompatibly. Stored copies
   * with a mismatched version are discarded on read instead of being
   * structurally validated field-by-field.
   */
  readonly schemaVersion: number;
  readonly userSessionId: string;
  /**
   * Pre-generated ID of the user session that follows this one, so every tab
   * that creates the successor creates the same one. Missing on user sessions
   * created by SDK versions without it.
   */
  readonly nextUserSessionId?: string;
  /**
   * Set once the user session ended. The row stays in storage so a tab that
   * missed the end can still create the same successor; its
   * `inactivityDeadlineTs` is the end time, so SDK versions that don't know
   * this field treat it as expired.
   */
  readonly ended?: boolean;
  /**
   * Why the user session ended, set on its ended marker so other tabs end
   * their session parts the same way. Missing on markers written by SDK
   * versions without it.
   */
  readonly endReason?: UserSessionEndReason;
  /**
   * The session part with the latest activity when the user session ended, set
   * on its ended marker. That part is the final one, whenever it ends.
   */
  readonly finalSessionPartId?: string | null;
  /**
   * When the user session ended, set on its ended marker: the boundary its
   * ending session part's span ended at. Tabs that roll over from the marker
   * start the next user session at it.
   */
  readonly userSessionEndTs?: number;
  /**
   * The previous user session's `finalSessionPartId`, copied when this one was
   * created from it, for that user session's parts that end afterward.
   */
  readonly previousFinalSessionPartId?: string | null;
  /**
   * Null on the first user session since the first visit or after a
   * permanent storage clear.
   */
  readonly previousUserSessionId: string | null;
  readonly userSessionStartTs: number;
  readonly userSessionMaxEndTs: number;
  readonly userSessionNumber: number;
  /** Bumped on every part start. */
  readonly userSessionPartIndex: number;
  /**
   * Fixed at user session creation and persisted so it survives page reloads.
   */
  readonly userSessionMaxDurationSeconds: number;
  /**
   * Fixed at user session creation. The user session expires once no tab has
   * had activity for this long.
   */
  readonly userSessionInactivityTimeoutSeconds: number;
  /**
   * Fixed at user session creation. Delay of the foreground inactivity timer,
   * which runs while a part is active.
   */
  readonly userSessionForegroundInactivityTimeoutSeconds: number;
  /**
   * Absolute timestamp after which the user session expires
   * (part-end call time + `userSessionInactivityTimeoutSeconds * 1000`). Set on
   * part end; null while a part is active. Only checked when no last activity
   * is stored, since SDK versions without it expire user sessions from this.
   */
  readonly inactivityDeadlineTs: number | null;
  /**
   * User-session-scoped properties added via addProperty without
   * lifespan: 'permanent'. Persisted alongside the rest of the user-session
   * state so other tabs sharing this user session pick up the values on
   * their next part start. Keys are bare (no emb.properties. prefix) and
   * length-limited; PropertySpanProcessor applies the wire-format prefix
   * when stamping the part span. Cleared on user-session end.
   */
  readonly userSessionProperties: Record<string, string>;
}

/** Attributes emitted by the user-session layer. */
export interface UserSessionAttributes {
  readonly 'emb.user_session_id': string;
  /** Empty string on the first user session for this browser. */
  readonly 'emb.user_session_previous_id': string;
  /** Monotonic from 1 across all visits by this browser. */
  readonly 'emb.user_session_number': number;
  /** Milliseconds since the Unix epoch. */
  readonly 'emb.user_session_start_ts': number;
  /** Whole seconds. */
  readonly 'emb.user_session_max_duration_seconds': number;
  /** Whole seconds. */
  readonly 'emb.user_session_inactivity_timeout_seconds': number;
  /** Whole seconds. */
  readonly 'emb.user_session_foreground_inactivity_timeout_seconds': number;
}

export interface StartSessionPartOptions {
  readonly reason: SessionPartStartReason;
  /** Epoch millis anchoring the part span start; defaults to now. */
  readonly timestamp?: number;
}

export interface EndSessionPartOptions {
  readonly reason: SessionPartEndReason;
  /**
   * Termination reason for the enclosing user session, stamped only when the
   * part is the final one. `user_session_ended` always ends the user session;
   * `web_foreground_inactivity` ends it only with `inactivity`, when no tab had
   * activity within the user-session timeout. Ignored otherwise.
   */
  readonly userSessionEndReason?: UserSessionEndReason;
  /** Epoch millis anchoring the part span end; defaults to now. */
  readonly timestamp?: number;
}

export interface RolloverSessionPartOptions {
  readonly endReason: SessionPartEndReason;
  readonly startReason: SessionPartStartReason;
  /** See `EndSessionPartOptions.userSessionEndReason`. */
  readonly userSessionEndReason?: UserSessionEndReason;
  /** Epoch millis anchoring both part spans' boundary; defaults to now. */
  readonly timestamp?: number;
}

/**
 * SDK-internal handle on the user-session manager. Extends the public
 * `UserSessionManager` with the part-side surface (span lifecycle, listeners,
 * counters) used by span/log processors. Instrumentations, processors, and
 * the SDK init flow take this type; customer code only sees
 * `UserSessionManager`.
 */
export interface UserSessionManagerInternal extends UserSessionManager {
  getUserSessionAttributes: () => UserSessionAttributes | null;

  /**
   * Merged bare-keyed property map for the active part. The wire-format
   * prefix is applied by PropertySpanProcessor when stamping the part span.
   */
  getSessionPartProperties: () => Record<string, string>;

  getSessionPartId: () => string | null;

  /**
   * The open part's counters, once they're reserved shortly after it starts.
   * Null before that, and while no part is open.
   */
  getSessionPartCounts: () => SessionPartCounts | null;

  /**
   * Resolves the session part active at a given timestamp, based on a
   * rollover history rather than live state. This lets a caller that only
   * learns of an event well after it happened (e.g. a metric library that
   * defers its own reporting) attribute it to the part it actually
   * occurred in, instead of whichever part happens to be active by the
   * time it asks. Clamps to the first part available when the requested
   * timestamp is earlier than the earliest recorded part. Returns null only
   * when the history is empty and no part is active.
   */
  getSessionPartIdAt: (timestampEpochMillis: number) => string | null;

  startSessionPartInternal: (options: StartSessionPartOptions) => void;
  endSessionPartInternal: (options: EndSessionPartOptions) => void;
  /**
   * Ends the active part and immediately starts a new one within the same
   * user session, sharing one boundary timestamp so the spans tile without
   * a gap. A no-op when no part is active.
   */
  rolloverSessionPartInternal: (options: RolloverSessionPartOptions) => void;

  incrSessionPartCountForKey: (key: string) => void;
  /** Same as `incrSessionPartCountForKey` but for the next part. */
  incrNextSessionPartCountForKey: (key: string) => void;

  /**
   * Listeners must not call back into part lifecycle methods
   * (`endSessionPartInternal`, `startSessionPartInternal`) synchronously.
   */
  addSessionPartStartedListener: (
    listener: (event: SessionPartStartedEvent) => void,
  ) => () => void;
  addSessionPartEndedListener: (listener: () => void) => () => void;

  /**
   * Wires the tracer provider after construction; required before the
   * first part start.
   */
  setTracerProvider: (tracerProvider: TracerProvider) => void;
}

export interface EmbraceUserSessionManagerArgs {
  diag?: DiagLogger;
  perf: PerformanceManager;
  storage: NamespacedStorage;
  /**
   * Source of the user-session durations (max duration, inactivity timeout,
   * foreground inactivity timeout), which are set by remote config and
   * resolved at each user session creation.
   */
  dynamicConfigManager: DynamicConfigManager;
  /** Document-shaped object used to gate part start/end on visibility. */
  visibilityDoc: VisibilityStateDocument;
  /**
   * Limit manager used for property/breadcrumb truncation and
   * dropped-record counting.
   */
  limitManager: LimitManagerInternal;
  /**
   * Where the manager attaches keyboard/mouse/scroll/page-lifecycle
   * listeners that drive session-part lifecycle. Defaults to `window`.
   */
  target?: EventTarget;
  /**
   * Upper bound on how often the activity handler runs; prevents mousemove from
   * re-arming the foreground inactivity timer for every sub-second event.
   */
  activityThrottleMs?: number;
  /**
   * Input events that count as user interaction with a foreground tab.
   */
  activityEvents?: ReadonlyArray<string>;
  /** Hands out the counters of each session part that starts. */
  sessionPartCounters: SessionPartCounters;
}

export interface SDKStartupTimings {
  /** How long initSDK itself took, in milliseconds. */
  initDuration: number;
  /** Milliseconds from time origin to the SDK's code first running on the page. */
  loadOriginOffset: number;
  /** Milliseconds from time origin to initSDK being entered. */
  initOriginOffset: number;
}
