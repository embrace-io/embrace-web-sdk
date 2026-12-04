import type {
  Attributes,
  DiagLogger,
  Tracer,
  TracerProvider,
} from '@opentelemetry/api';
import { diag, trace } from '@opentelemetry/api';
import type {
  PropertyOptions,
  SessionPartStartedEvent,
  UserSessionEndReason,
} from '../../api-sessions/manager/types.ts';
import type { VisibilityStateDocument } from '../../common/index.ts';
import {
  EMB_STATES,
  EMB_TYPES,
  KEY_EMB_COLD_START,
  KEY_EMB_IS_FINAL_SESSION_PART,
  KEY_EMB_PAGE_LOAD,
  KEY_EMB_SDK_INIT_ORIGIN_OFFSET,
  KEY_EMB_SDK_LOAD_ORIGIN_OFFSET,
  KEY_EMB_SDK_STARTUP_DURATION,
  KEY_EMB_SESSION_PART_END_REASON,
  KEY_EMB_SESSION_PART_ID,
  KEY_EMB_SESSION_PART_NUMBER,
  KEY_EMB_SESSION_PART_START_REASON,
  KEY_EMB_STATE,
  KEY_EMB_TYPE,
  KEY_EMB_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
  KEY_EMB_USER_SESSION_ID,
  KEY_EMB_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
  KEY_EMB_USER_SESSION_MAX_DURATION_SECONDS,
  KEY_EMB_USER_SESSION_NUMBER,
  KEY_EMB_USER_SESSION_PART_INDEX,
  KEY_EMB_USER_SESSION_PREVIOUS_ID,
  KEY_EMB_USER_SESSION_START_TS,
  KEY_EMB_USER_SESSION_TERMINATION_REASON,
  KEY_PREFIX_EMB_PROPERTIES,
} from '../../constants/index.ts';
import type { ExtendedSpan } from '../../index.ts';
import type { DynamicConfigManager } from '../../sdk/index.ts';
import type {
  NamespacedStorage,
  PerformanceManager,
  TimeoutRef,
} from '../../utils/index.ts';
import {
  clampNumber,
  generateUUID,
  getIncrementedCount,
  isTabEngaged,
  throttle,
} from '../../utils/index.ts';
import type { LimitManagerInternal } from '../EmbraceLimitManager/index.ts';
import { EmbraceExtendedSpan } from '../EmbraceTraceManager/EmbraceExtendedSpan.ts';
import {
  CLOCK_SKEW_TOLERANCE_MS,
  DEFAULT_ACTIVITY_EVENTS,
  DEFAULT_ACTIVITY_THROTTLE_MS,
  DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
  DEFAULT_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
  DEFAULT_USER_SESSION_MAX_DURATION_SECONDS,
  EMBRACE_LAST_END_USER_SESSION_TS_KEY,
  EMBRACE_USER_SESSION_NUMBER_KEY,
  END_USER_SESSION_COOLDOWN_MS,
  MAX_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
  MAX_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
  MAX_USER_SESSION_MAX_DURATION_SECONDS,
  MIN_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
  MIN_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
  MIN_USER_SESSION_MAX_DURATION_SECONDS,
  SESSION_PART_SPAN_NAME,
} from './constants.ts';
import type {
  EmbraceUserSessionManagerArgs,
  EndSessionPartOptions,
  RolloverSessionPartOptions,
  SDKStartupTimings,
  StartSessionPartOptions,
  UserSessionAttributes,
  UserSessionManagerInternal,
  UserSessionState,
} from './types.ts';
import type {
  SessionPartCounters,
  SessionPartCounts,
  UserSessionChange,
} from './utils/index.ts';
import {
  addActivityListeners,
  createEndedUserSessionState,
  createUserSessionState,
  getUserSessionInactivityEndTs,
  isUserSessionEnded,
  PermanentPropertiesStore,
  removeActivityListeners,
  UserSessionStore,
} from './utils/index.ts';

/**
 * Parts are engagement-gated: each visible tab holds its own, so several can
 * be open at once across tabs. User-session state lives in storage, shared by
 * every tab:
 * reads go to storage, and each write starts from a fresh read and changes
 * only its own fields.
 */
export class EmbraceUserSessionManager implements UserSessionManagerInternal {
  private readonly _userSessionStore: UserSessionStore;
  private readonly _permanentPropertiesStore: PermanentPropertiesStore;
  private _previousUserSessionId: string | null = null;
  private _maxDurationTimeout: ReturnType<typeof setTimeout> | null = null;

  private _activeSessionPartId: string | null = null;
  // Rollover history backing getSessionPartIdAt, cleared once the user
  // session ends, so it covers as much ground as possible before eviction
  // rather than resetting on every visibility cycle.
  private _sessionPartHistory: Array<{
    id: string;
    startTimeEpochMillis: number;
  }> = [];
  private readonly _sessionPartCounters: SessionPartCounters;
  private _sessionPartCounts: SessionPartCounts | null = null;
  private _sessionPartSpan: ExtendedSpan | null = null;
  private _activeSessionPartCounts: Record<string, number> | null = null;
  // Marks the first part of the page lifetime so it can be reported as a
  // cold start.
  private _coldStart: boolean = true;
  private _nextSessionPartCounts: Record<string, number> = {};
  // Stays null if initSDK throws before recording, so the cold-start part
  // omits the keys rather than reporting zeros that read as real offsets.
  private _sdkStartupTimings: SDKStartupTimings | null = null;
  private readonly _sessionPartStartedListeners: Array<
    (event: SessionPartStartedEvent) => void
  > = [];
  private readonly _sessionPartEndedListeners: Array<() => void> = [];
  private _tracer: Tracer;

  private readonly _diag: DiagLogger;
  private readonly _perf: PerformanceManager;
  private readonly _storage: NamespacedStorage;
  private readonly _visibilityDoc: VisibilityStateDocument;
  private readonly _limitManager: LimitManagerInternal;
  private readonly _dynamicConfigManager: DynamicConfigManager;
  private readonly _target: EventTarget;
  private readonly _activityEvents: ReadonlyArray<string>;
  private readonly _onActivityThrottled: (event: Event) => void;
  private _sessionPartInactivityTimer: TimeoutRef | null = null;
  private _removeUserSessionChangeListener: (() => void) | null = null;

  public constructor({
    dynamicConfigManager,
    diag: diagParam,
    perf,
    visibilityDoc,
    storage,
    limitManager,
    target = window,
    activityThrottleMs = DEFAULT_ACTIVITY_THROTTLE_MS,
    activityEvents = DEFAULT_ACTIVITY_EVENTS,
    sessionPartCounters,
  }: EmbraceUserSessionManagerArgs) {
    this._diag =
      diagParam ??
      diag.createComponentLogger({
        namespace: 'EmbraceUserSessionManager',
      });
    this._perf = perf;
    this._visibilityDoc = visibilityDoc;
    this._storage = storage;
    this._limitManager = limitManager;
    this._dynamicConfigManager = dynamicConfigManager;
    this._userSessionStore = new UserSessionStore({
      storage,
      diag: this._diag,
      target,
    });
    this._permanentPropertiesStore = new PermanentPropertiesStore({
      storage,
      diag: this._diag,
    });
    this._tracer = trace.getTracer('embrace-web-sdk-session-parts');
    this._target = target;
    this._sessionPartCounters = sessionPartCounters;
    this._activityEvents = activityEvents;
    this._onActivityThrottled = throttle(this._onActivity, activityThrottleMs);
  }

  /**
   * Reads the user-session durations from remote config, clamps each to its
   * allowed range, and enforces each inactivity timeout <= max duration. Called
   * once per user-session creation; the resolved values are fixed in that user
   * session's state.
   */
  private _resolveUserSessionDurations(): {
    userSessionMaxDurationSeconds: number;
    userSessionInactivityTimeoutSeconds: number;
    userSessionForegroundInactivityTimeoutSeconds: number;
  } {
    const config = this._dynamicConfigManager.getConfig();

    const userSessionMaxDurationSeconds = clampNumber({
      diag: this._diag,
      value: config.userSessionMaxDurationSeconds,
      defaultValue: DEFAULT_USER_SESSION_MAX_DURATION_SECONDS,
      min: MIN_USER_SESSION_MAX_DURATION_SECONDS,
      max: MAX_USER_SESSION_MAX_DURATION_SECONDS,
    });
    const userSessionInactivityTimeoutSeconds = clampNumber({
      diag: this._diag,
      value: config.userSessionInactivityTimeoutSeconds,
      defaultValue: DEFAULT_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
      min: MIN_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
      max: MAX_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
    });
    const userSessionForegroundInactivityTimeoutSeconds = clampNumber({
      diag: this._diag,
      value: config.userSessionForegroundInactivityTimeoutSeconds,
      defaultValue: DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
      min: MIN_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
      max: MAX_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
    });

    // Each inactivity timeout must fit inside the max duration; if remote
    // config violates that, the offending value falls back to its own default
    // rather than to the max-duration value.
    const inactivityWithinMax =
      userSessionInactivityTimeoutSeconds <= userSessionMaxDurationSeconds;
    const foregroundWithinMax =
      userSessionForegroundInactivityTimeoutSeconds <=
      userSessionMaxDurationSeconds;

    if (!inactivityWithinMax) {
      this._diag.warn(
        `userSessionInactivityTimeoutSeconds (${userSessionInactivityTimeoutSeconds.toString()}s) ` +
          `exceeds userSessionMaxDurationSeconds (${userSessionMaxDurationSeconds.toString()}s); ` +
          `falling back to default inactivity timeout (${DEFAULT_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS.toString()}s).`,
      );
    }
    if (!foregroundWithinMax) {
      this._diag.warn(
        `userSessionForegroundInactivityTimeoutSeconds (${userSessionForegroundInactivityTimeoutSeconds.toString()}s) ` +
          `exceeds userSessionMaxDurationSeconds (${userSessionMaxDurationSeconds.toString()}s); ` +
          `falling back to default foreground inactivity timeout (${DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS.toString()}s).`,
      );
    }

    return {
      userSessionMaxDurationSeconds,
      userSessionInactivityTimeoutSeconds: inactivityWithinMax
        ? userSessionInactivityTimeoutSeconds
        : DEFAULT_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS,
      userSessionForegroundInactivityTimeoutSeconds: foregroundWithinMax
        ? userSessionForegroundInactivityTimeoutSeconds
        : DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS,
    };
  }

  public setTracerProvider(tracerProvider: TracerProvider): void {
    this._tracer = tracerProvider.getTracer('embrace-web-sdk-session-parts');
    // Listeners attach here rather than in the constructor so that tests
    // that construct a manager without going through SDK init don't
    // pollute window with listeners, and so that browser-activity-driven
    // parts only start once a real tracer is wired.
    addActivityListeners({
      target: this._target,
      visibilityDoc: this._visibilityDoc,
      activityEvents: this._activityEvents,
      onActivity: this._onActivityThrottled,
      onVisibilityChange: this._onVisibilityChange,
      onFocus: this._onFocus,
    });
    this._removeUserSessionChangeListener =
      this._userSessionStore.addUserSessionChangeListener(
        this._onUserSessionChange,
      );
    // Eager state init so getUserSessionId() returns a real id before the
    // first part starts, and so other tabs see the row when we create a
    // fresh session here.
    const { state, created } = this._loadOrCreateUserSessionState(
      this._perf.getNow(),
    );

    if (created) {
      this._userSessionStore.write(state);
    }
  }

  public recordSDKStartupTimings(timings: SDKStartupTimings): void {
    this._sdkStartupTimings = timings;
  }

  public getUserSessionId(): string | null {
    return this._readCurrentUserSession()?.userSessionId ?? null;
  }

  public getPreviousUserSessionId(): string | null {
    // Fall back to in-memory for the brief window during user-session end
    // where storage is cleared but the just-ended id is still held.
    return (
      this._readCurrentUserSession()?.previousUserSessionId ??
      this._previousUserSessionId
    );
  }

  public getUserSessionStartTime(): number | null {
    return this._readCurrentUserSession()?.userSessionStartTs ?? null;
  }

  public getUserSessionAttributes(): UserSessionAttributes | null {
    const state = this._readCurrentUserSession();

    if (!state) {
      return null;
    }

    const previousUserSessionId =
      state.previousUserSessionId ?? this._previousUserSessionId ?? '';

    // `session.id` / `session.previous_id` are left to the customer.
    return {
      [KEY_EMB_USER_SESSION_ID]: state.userSessionId,
      [KEY_EMB_USER_SESSION_PREVIOUS_ID]: previousUserSessionId,
      [KEY_EMB_USER_SESSION_NUMBER]: state.userSessionNumber,
      [KEY_EMB_USER_SESSION_START_TS]: state.userSessionStartTs,
      [KEY_EMB_USER_SESSION_MAX_DURATION_SECONDS]:
        state.userSessionMaxDurationSeconds,
      [KEY_EMB_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS]:
        state.userSessionInactivityTimeoutSeconds,
      [KEY_EMB_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS]:
        state.userSessionForegroundInactivityTimeoutSeconds,
    };
  }

  public endUserSession(): void {
    if (!this._sessionPartSpan && !this._readCurrentUserSession()) {
      this._diag.debug(
        'Trying to end user session, but there is no active session. This is a no-op.',
      );
      return;
    }

    const now = this._perf.getNow();
    const lastEndRaw = this._storage.getItem(
      EMBRACE_LAST_END_USER_SESSION_TS_KEY,
    );
    const lastEndTs = lastEndRaw === null ? NaN : Number(lastEndRaw);
    if (
      Number.isFinite(lastEndTs) &&
      now - lastEndTs < END_USER_SESSION_COOLDOWN_MS
    ) {
      this._diag.warn(
        'endUserSession called within cooldown period, ignoring.',
      );
      return;
    }

    this._rolloverUserSession('manual');
    this._storage.setItem(EMBRACE_LAST_END_USER_SESSION_TS_KEY, String(now));
  }

  public getSessionPartId(): string | null {
    return this._activeSessionPartId;
  }

  public getSessionPartCounts(): SessionPartCounts | null {
    return this._sessionPartCounts;
  }

  public getSessionPartIdAt(timestampEpochMillis: number): string | null {
    for (let i = this._sessionPartHistory.length - 1; i >= 0; i--) {
      if (
        this._sessionPartHistory[i].startTimeEpochMillis <= timestampEpochMillis
      ) {
        return this._sessionPartHistory[i].id;
      }
    }
    // The requested timestamp is earlier than the earliest recorded part. This would
    // happen for metrics that were measured before the SDK initialized, in that case choose
    // the earliest available part to associate it with.
    if (this._sessionPartHistory.length > 0) {
      return this._sessionPartHistory[0].id;
    }
    return this.getSessionPartId();
  }

  public getSessionPartSpan(): ExtendedSpan | null {
    return this._sessionPartSpan;
  }

  public startSessionPartInternal({
    reason,
    timestamp,
  }: StartSessionPartOptions): void {
    if (this._sessionPartSpan) {
      this._diag.warn(
        `startSessionPartInternal called while a part is active (reason: ${reason}); ignoring`,
      );
      return;
    }

    // Parts are foreground-only: a part corresponds to a visible tab, focused
    // or not.
    if (!isTabEngaged(this._visibilityDoc)) {
      this._diag.debug(
        `skipping session part start (reason: ${reason}) because the tab is not engaged`,
      );
      return;
    }

    const activeSessionPartId = generateUUID();
    const previouslyRecordedCounts = this._nextSessionPartCounts;
    // Explicit, so the part starts and ends on the same clock, and its user
    // session, when it creates one, starts at the same time.
    const startTimeEpochMillis = timestamp ?? this._perf.getNow();

    this._beginUserSessionForPartStart(
      activeSessionPartId,
      startTimeEpochMillis,
      reason === 'user_session_rollover',
    );

    const attributes: Attributes = {
      ...this.getUserSessionAttributes(),
      [KEY_EMB_TYPE]: EMB_TYPES.SessionPart,
      [KEY_EMB_STATE]: EMB_STATES.Foreground,
      [KEY_EMB_SESSION_PART_ID]: activeSessionPartId,
      [KEY_EMB_SESSION_PART_START_REASON]: reason,
      [KEY_EMB_COLD_START]: this._coldStart,
      ...previouslyRecordedCounts,
    };

    this._activeSessionPartId = activeSessionPartId;
    let span: EmbraceExtendedSpan;
    try {
      span = EmbraceExtendedSpan.from(
        this._tracer.startSpan(SESSION_PART_SPAN_NAME, {
          attributes,
          startTime: startTimeEpochMillis,
        }),
      );
    } catch (error) {
      this._activeSessionPartId = null;
      this._userSessionStore.unpin();
      this._diag.error('Error starting session part span', error);
      return;
    }

    this._activeSessionPartCounts = {};
    this._nextSessionPartCounts = {};
    this._sessionPartSpan = span;
    this._sessionPartHistory.push({
      id: activeSessionPartId,
      startTimeEpochMillis,
    });
    this._userSessionStore.recordActivity(
      this._perf.getNow(),
      activeSessionPartId,
    );
    this._reserveSessionPartCounts();

    this._startSessionPartInactivityTimer();

    this._fireListeners(this._sessionPartStartedListeners, 'started', {
      reason,
    });
  }

  public endSessionPartInternal({
    reason,
    userSessionEndReason,
    timestamp,
  }: EndSessionPartOptions): void {
    if (!this._sessionPartSpan) {
      this._diag.debug(
        'trying to end a session part, but there is no session part in progress. This is a no-op.',
      );
      return;
    }

    this._clearSessionPartInactivityTimer();

    // An idle part ends the user session only when no tab had activity within
    // its timeout, which the caller signals with the `inactivity` reason.
    const endsUserSession =
      reason === 'user_session_ended' ||
      (reason === 'web_foreground_inactivity' &&
        userSessionEndReason === 'inactivity');
    const partUserSessionId =
      this._userSessionStore.read()?.userSessionId ?? null;
    const sessionPartId = this._activeSessionPartId;
    // Every tab's open part ends with the user session, but only one is the
    // final part: the final candidate when it ended.
    const finalSessionPartId =
      endsUserSession && partUserSessionId !== null
        ? this._userSessionStore.readFinalSessionPartId(
            partUserSessionId,
            sessionPartId,
          )
        : null;
    const isFinalSessionPart =
      endsUserSession && finalSessionPartId === sessionPartId;

    // Two stamps, captured upfront so an unbounded SpanProcessor.onEnd cannot
    // push them forward: the caller's timestamp (when given) becomes the span
    // end time, while the inactivity deadline is computed from the actual call
    // time so an anchored end cannot move the deadline earlier.
    const now = this._perf.getNow();
    const partEndTs = timestamp ?? now;
    const span = this._sessionPartSpan;
    try {
      const endAttrs: Attributes = {
        [KEY_EMB_SESSION_PART_END_REASON]: reason,
        ...this._activeSessionPartCounts,
        ...this._limitManager.getDiagnosticCounts(),
      };

      if (this._coldStart) {
        endAttrs[KEY_EMB_PAGE_LOAD] =
          this._visibilityDoc.readyState === 'complete';
        if (this._sdkStartupTimings) {
          const { initDuration, loadOriginOffset, initOriginOffset } =
            this._sdkStartupTimings;
          endAttrs[KEY_EMB_SDK_STARTUP_DURATION] = Math.ceil(initDuration);
          endAttrs[KEY_EMB_SDK_LOAD_ORIGIN_OFFSET] = loadOriginOffset;
          endAttrs[KEY_EMB_SDK_INIT_ORIGIN_OFFSET] = initOriginOffset;
        }
      }
      if (isFinalSessionPart) {
        endAttrs[KEY_EMB_IS_FINAL_SESSION_PART] = 1;
        if (userSessionEndReason) {
          endAttrs[KEY_EMB_USER_SESSION_TERMINATION_REASON] =
            userSessionEndReason;
        }
      }

      const propertyAttrs: Attributes = {};
      for (const [bareKey, value] of Object.entries(
        this.getSessionPartProperties(),
      )) {
        propertyAttrs[KEY_PREFIX_EMB_PROPERTIES + bareKey] = value;
      }

      try {
        span.setAttributes({
          ...propertyAttrs,
          ...endAttrs,
        });
      } catch (error) {
        this._diag.warn(
          'Error setting end attributes on session part span; ending span without them',
          error,
        );
      }
    } finally {
      // Fire listeners after end attributes are stamped (so subscribers can
      // read them) and before span.end() (so anything they emit still
      // attaches to the part that is conceptually still active).
      this._fireListeners(this._sessionPartEndedListeners, 'ended', undefined);
      try {
        span.end(partEndTs);
      } catch (error) {
        this._diag.warn('Error ending session part span', error);
      }
      this._sessionPartSpan = null;
      this._coldStart = false;
      this._activeSessionPartId = null;
      this._activeSessionPartCounts = null;
      this._sessionPartCounts = null;
      this._userSessionStore.unpin();
      this._limitManager.reset();
    }

    if (endsUserSession) {
      this._previousUserSessionId = partUserSessionId;

      const stored = this._readCurrentUserSession();

      // The user session ended for every tab, unless another tab has already
      // ended it or started the next one.
      if (stored?.userSessionId === partUserSessionId) {
        this._userSessionStore.write(
          createEndedUserSessionState(
            stored,
            partEndTs,
            userSessionEndReason,
            finalSessionPartId,
          ),
        );
      }

      this._clearMaxDurationTimer();
      this._sessionPartHistory = [];
    } else {
      // The user was here until now, unless the part ended because they were
      // idle, so the inactivity timeout counts from when they left this tab, as
      // the deadline does.
      if (sessionPartId !== null && reason !== 'web_foreground_inactivity') {
        this._userSessionStore.recordActivityAfterPartEnd(now, sessionPartId);
      }

      this._continueUserSessionAfterPartEnd(now, partUserSessionId);
    }
  }

  public addBreadcrumb(name: string): void {
    if (!this._sessionPartSpan) {
      this._diag.debug(
        'trying to add breadcrumb, but there is no session part in progress. This is a no-op.',
      );
      return;
    }

    const limitedBreadcrumb = this._limitManager.limitBreadcrumb(name);
    if (limitedBreadcrumb === 'dropped') {
      return;
    }

    this._sessionPartSpan.addEvent(
      'emb-breadcrumb',
      {
        message: limitedBreadcrumb.name,
      },
      this._perf.getNow(),
    );
  }

  public addProperty(
    propertyKey: string,
    value: string,
    options?: PropertyOptions,
  ): void {
    const limitedSessionProperty = this._limitManager.limitUserSessionProperty(
      propertyKey,
      value,
    );

    if (limitedSessionProperty === 'dropped') {
      return;
    }

    const bareKey = limitedSessionProperty.key;
    const bareValue = limitedSessionProperty.value;

    if (options?.lifespan === 'permanent') {
      this._permanentPropertiesStore.write({
        ...this._permanentPropertiesStore.read(),
        [bareKey]: bareValue,
      });
      this._removeFromUserSessionProperties(bareKey);

      return;
    }

    // addProperty can fire before any part has started, so this may create
    // the user session that holds the property.
    const { state } = this._loadOrCreateUserSessionState(this._perf.getNow());

    this._userSessionStore.write({
      ...state,
      userSessionProperties: {
        ...state.userSessionProperties,
        [bareKey]: bareValue,
      },
    });
  }

  public removeProperty(propertyKey: string): void {
    const bareKey = this._limitManager.truncateString(
      'session_property_key',
      propertyKey,
    );

    // Try both stores so a key that was flipped between scopes doesn't
    // linger in the other one.
    this._removeFromPermanentProperties(bareKey);
    this._removeFromUserSessionProperties(bareKey);
  }

  /**
   * Bare-keyed view of properties for the active part. User-session-scoped
   * entries shadow permanent ones, matching the cross-scope flip rule
   * enforced in `addProperty`. Callers apply the wire-format prefix at
   * stamp time.
   */
  public getSessionPartProperties(): Record<string, string> {
    return {
      ...this._permanentPropertiesStore.read(),
      ...(this._readCurrentUserSession()?.userSessionProperties ?? {}),
    };
  }

  public incrSessionPartCountForKey(key: string): void {
    if (!this._sessionPartSpan || !this._activeSessionPartCounts) {
      this._diag.debug(
        'trying to increment a count for the active session part, but there is no session part in progress. This is a no-op.',
      );
      return;
    }
    this._activeSessionPartCounts[key] =
      (this._activeSessionPartCounts[key] || 0) + 1;
  }

  public incrNextSessionPartCountForKey(key: string): void {
    this._nextSessionPartCounts[key] =
      (this._nextSessionPartCounts[key] || 0) + 1;
  }

  public addSessionPartStartedListener(
    listener: (event: SessionPartStartedEvent) => void,
  ): () => void {
    return this._addListener(this._sessionPartStartedListeners, listener);
  }

  public addSessionPartEndedListener(listener: () => void): () => void {
    return this._addListener(this._sessionPartEndedListeners, listener);
  }

  public getSessionId(): string | null {
    return this.getUserSessionId();
  }

  public getPreviousSessionId(): null {
    return null;
  }

  public getSessionStartTime(): number | null {
    return this.getUserSessionStartTime();
  }

  public endSessionSpan(): void {
    this.endUserSession();
  }

  public startSessionSpan(): void {}

  public getSessionSpan(): ExtendedSpan | null {
    return this.getSessionPartSpan();
  }

  public currentSessionAsReadableSpan(): null {
    return null;
  }

  public addSessionStartedListener(_listener: () => void): () => void {
    return () => {};
  }

  public addSessionEndedListener(_listener: () => void): () => void {
    return () => {};
  }

  // An ended user session stays in storage so the next one can follow it, but
  // it's no longer the current one.
  private _readCurrentUserSession(): UserSessionState | null {
    const state = this._userSessionStore.read();

    return state?.ended ? null : state;
  }

  /**
   * Returns the stored user-session state, rotating to the next one if the
   * stored row is missing, expired or ended, and re-arms the max-duration
   * timer. Rotating writes the user-session number counter; the caller
   * persists the state row.
   */
  private _loadOrCreateUserSessionState(
    timestamp: number,
    isRollover = false,
  ): {
    state: UserSessionState;
    created: boolean;
  } {
    let state = this._userSessionStore.read();
    let created = false;
    if (
      !state ||
      isUserSessionEnded(
        state,
        timestamp,
        this._userSessionStore.readLastActivity()?.ts ?? null,
      )
    ) {
      // The user session the next one follows, from the same read that found
      // it over, so another tab's write can't land in between. Every tab that
      // creates the successor derives the same ID and number from it.
      const predecessor = state;

      if (predecessor) {
        this._previousUserSessionId = predecessor.userSessionId;
      }

      const userSessionNumber = getIncrementedCount(
        this._storage,
        EMBRACE_USER_SESSION_NUMBER_KEY,
        this._diag,
        predecessor?.userSessionNumber,
      );

      // Refresh remote config for the next user session. The fetch is async,
      // so it is written to the cache after this session's durations are frozen
      // below; this session uses the currently cached config. Skipped on cold
      // start, where initSDK already refreshes at startup.
      if (!this._coldStart) {
        void this._dynamicConfigManager.refreshRemoteConfig();
      }
      const {
        userSessionMaxDurationSeconds,
        userSessionInactivityTimeoutSeconds,
        userSessionForegroundInactivityTimeoutSeconds,
      } = this._resolveUserSessionDurations();
      state = createUserSessionState({
        now: this._resolveUserSessionStartTs(
          predecessor,
          timestamp,
          isRollover,
        ),
        userSessionId: predecessor?.nextUserSessionId,
        previousUserSessionId: this._previousUserSessionId,
        previousFinalSessionPartId: predecessor
          ? this._userSessionStore.readFinalSessionPartId(
              predecessor.userSessionId,
            )
          : null,
        userSessionMaxDurationSeconds,
        userSessionInactivityTimeoutSeconds,
        userSessionForegroundInactivityTimeoutSeconds,
        userSessionNumber,
      });
      created = true;
    }
    // Re-armed on every call, part starts included: timers don't count time
    // asleep, so one armed before a sleep would fire late by the time slept.
    // Re-arming from now keeps it due at userSessionMaxEndTs.
    this._setupMaxDurationTimer(state, this._perf.getNow());
    return { state, created };
  }

  // A rollover follows its predecessor's end right away, so the next user
  // session starts at that end, the same in every tab that rolls over from it,
  // while each tab's parts keep their own times. A max-duration end counts from
  // the max end: every tab's timer fires for it at about the same moment, and
  // each can write its own end before seeing another's. Any other part start,
  // or a rollover further than the clock-skew tolerance from the end, starts it
  // at the part's start, so a gap between user sessions is never folded in.
  private _resolveUserSessionStartTs(
    predecessor: UserSessionState | null,
    partStartTs: number,
    isRollover: boolean,
  ): number {
    if (!isRollover || !predecessor?.ended) {
      return partStartTs;
    }

    const endTs =
      predecessor.endReason === 'max_duration_reached'
        ? predecessor.userSessionMaxEndTs
        : predecessor.userSessionEndTs;

    return endTs !== undefined &&
      Math.abs(partStartTs - endTs) <= CLOCK_SKEW_TOLERANCE_MS
      ? endTs
      : partStartTs;
  }

  /**
   * Arms the max-duration timer and pins the part's user session. Relies on
   * `_loadOrCreateUserSessionState` to provide a non-null, non-expired state,
   * so `getUserSessionAttributes()` is guaranteed non-null after this.
   */
  private _beginUserSessionForPartStart(
    sessionPartId: string,
    startTimeEpochMillis: number,
    isRollover: boolean,
  ): void {
    const { state } = this._loadOrCreateUserSessionState(
      startTimeEpochMillis,
      isRollover,
    );

    const partState = {
      ...state,
      // A part is active, so any pending inactivity deadline no longer
      // applies; it is rewritten when the part ends.
      inactivityDeadlineTs: null,
    };

    this._userSessionStore.write(partState);
    this._userSessionStore.pin(partState, sessionPartId);
  }

  // Reserves the open part's counters without holding up its start, and sets
  // them on its span once reserved.
  private _reserveSessionPartCounts(): void {
    // Kept for when the increment completes, by which time a later part can
    // be open.
    const sessionPartId = this._activeSessionPartId;
    const state = this._userSessionStore.read();

    if (!sessionPartId || !state) {
      return;
    }

    void this._sessionPartCounters
      .increment({
        userSessionId: state.userSessionId,
        storedUserSessionPartIndex: state.userSessionPartIndex,
      })
      .then((counts) => {
        this._applySessionPartCounts(sessionPartId, counts);
      })
      .catch((error: unknown) => {
        this._diag.warn('Error reserving session part counters', error);
      });
  }

  private _applySessionPartCounts(
    sessionPartId: string,
    counts: SessionPartCounts,
  ): void {
    // The part ended first and goes out without them.
    if (this._activeSessionPartId !== sessionPartId || !this._sessionPartSpan) {
      return;
    }

    this._sessionPartCounts = counts;
    this._sessionPartSpan.setAttributes({
      [KEY_EMB_SESSION_PART_NUMBER]: counts.sessionPartNumber,
      [KEY_EMB_USER_SESSION_PART_INDEX]: counts.userSessionPartIndex,
    });

    const state = this._readCurrentUserSession();

    // Increments in `localStorage`, here and in SDK versions that only count
    // there, start from the row's index. Another tab can have recorded a
    // higher one already.
    if (state && state.userSessionPartIndex < counts.userSessionPartIndex) {
      this._userSessionStore.write({
        ...state,
        userSessionPartIndex: counts.userSessionPartIndex,
      });
    }
  }

  /**
   * Records the inactivity deadline on the user-session row so the next
   * part start can detect expiry, only while storage still holds the part's
   * user session. Otherwise clears the max-duration timer armed for it.
   */
  private _continueUserSessionAfterPartEnd(
    now: number,
    partUserSessionId: string | null,
  ): void {
    const state = this._readCurrentUserSession();

    // The part's user session is gone (site data wiped, quota eviction) or
    // another tab replaced it. Don't recreate or overwrite it: the next part
    // start reads whatever is stored. Carry the part's user session forward
    // so a fresh one can back-link to it, and drop the max-duration timer
    // armed for it so it can't end another tab's user session.
    if (!state || state.userSessionId !== partUserSessionId) {
      this._previousUserSessionId = partUserSessionId;
      this._clearMaxDurationTimer();

      return;
    }

    // TODO: stop writing the deadline once SDK versions that expire user
    // sessions from it, rather than from the shared last activity, are no
    // longer in use.
    this._userSessionStore.write({
      ...state,
      inactivityDeadlineTs:
        now + state.userSessionInactivityTimeoutSeconds * 1000,
    });
  }

  /**
   * Ends the active part as final and starts a fresh part for the next
   * user session. State clearing for the engaged path is handled by
   * endSessionPartInternal's isFinal branch. When no part is active
   * (tab disengaged), the same state-clearing is performed inline so
   * the next engagement creates a fresh user session rather than
   * resuming the just-ended one.
   */
  private _rolloverUserSession(
    userSessionEndReason: UserSessionEndReason,
  ): void {
    if (this._sessionPartSpan) {
      // The paired end/start share one boundary timestamp so the consecutive
      // part spans tile without an artificial gap. Real gaps in the part
      // timeline (page load, hidden tab) stay meaningful because those paths
      // start a part without passing a timestamp. The next user session is
      // created at the same timestamp, so its first part doesn't start before
      // it; timers use the actual call time.
      const boundaryTimestamp = this._perf.getNow();
      this.endSessionPartInternal({
        reason: 'user_session_ended',
        userSessionEndReason,
        timestamp: boundaryTimestamp,
      });

      // A manual end ends the user session that's current now, even one
      // another tab started after this part did, which the part end leaves
      // alone.
      if (userSessionEndReason === 'manual') {
        this._endStoredUserSession(userSessionEndReason, boundaryTimestamp);
      }

      this.startSessionPartInternal({
        reason: 'user_session_rollover',
        timestamp: boundaryTimestamp,
      });

      return;
    }

    this._endStoredUserSession(userSessionEndReason);
    this._clearMaxDurationTimer();
  }

  private _endStoredUserSession(
    userSessionEndReason: UserSessionEndReason,
    endTs = this._perf.getNow(),
  ): void {
    const stored = this._readCurrentUserSession();

    if (stored) {
      this._previousUserSessionId = stored.userSessionId;
      this._userSessionStore.write(
        createEndedUserSessionState(
          stored,
          endTs,
          userSessionEndReason,
          this._userSessionStore.readFinalSessionPartId(stored.userSessionId),
        ),
      );
    }
  }

  /**
   * Ends the active part and starts the next one. When `endReason` doesn't end
   * the user session, the user session is preserved while the part counters
   * advance; when it does, the next part starts in the next user session. Both
   * spans share one boundary timestamp so they tile without a gap; the caller
   * may supply it (for example the timestamp of the triggering event),
   * defaulting to now. A no-op when no part is active: there is nothing to roll
   * over and the next engagement starts one.
   */
  public rolloverSessionPartInternal({
    endReason,
    startReason,
    userSessionEndReason,
    timestamp,
  }: RolloverSessionPartOptions): void {
    if (!this._sessionPartSpan) {
      return;
    }

    const boundaryTimestamp = timestamp ?? this._perf.getNow();

    this.endSessionPartInternal({
      reason: endReason,
      userSessionEndReason,
      timestamp: boundaryTimestamp,
    });

    this.startSessionPartInternal({
      reason: startReason,
      timestamp: boundaryTimestamp,
    });
  }

  private _setupMaxDurationTimer(state: UserSessionState, now: number): void {
    this._clearMaxDurationTimer();

    const remaining = state.userSessionMaxEndTs - now;
    if (remaining <= 0) {
      return;
    }

    const { userSessionId } = state;

    this._maxDurationTimeout = setTimeout(() => {
      this._maxDurationTimeout = null;

      // The timer can outlive its user session, for example when it expired
      // and another tab started the next one. Only end the one it was armed
      // for, which this tab's part may still belong to after another tab
      // cleared it.
      if (this._readCurrentUserSession()?.userSessionId !== userSessionId) {
        return;
      }

      this._rolloverUserSession('max_duration_reached');
    }, remaining);
  }

  /**
   * @internal Would be private but exposed for tests to simulate a page reload
   */
  public _clearMaxDurationTimer(): void {
    if (this._maxDurationTimeout !== null) {
      clearTimeout(this._maxDurationTimeout);
      this._maxDurationTimeout = null;
    }
  }

  /**
   * Detaches browser-activity listeners and clears the foreground inactivity
   * timer. Intended for SDK teardown and tests; in production the manager lives
   * for the page's lifetime.
   */
  public _shutdown(): void {
    removeActivityListeners({
      target: this._target,
      visibilityDoc: this._visibilityDoc,
      activityEvents: this._activityEvents,
      onActivity: this._onActivityThrottled,
      onVisibilityChange: this._onVisibilityChange,
      onFocus: this._onFocus,
    });
    this._removeUserSessionChangeListener?.();
    this._removeUserSessionChangeListener = null;
    this._clearSessionPartInactivityTimer();
    this._clearMaxDurationTimer();
  }

  // Storage no longer holds the open part's live user session.
  private readonly _onUserSessionChange = (change: UserSessionChange): void => {
    if (change.kind === 'ended') {
      const { endReason } = change;

      if (endReason === 'manual' || endReason === 'max_duration_reached') {
        this.rolloverSessionPartInternal({
          endReason: 'user_session_ended',
          startReason: 'user_session_rollover',
          userSessionEndReason: endReason,
        });
      } else {
        // After an inactivity end the user is idle, so the next activity
        // starts the next part.
        this.endSessionPartInternal({
          reason:
            endReason === 'inactivity'
              ? 'web_foreground_inactivity'
              : 'user_session_ended',
          userSessionEndReason: endReason,
        });
      }

      return;
    }

    if (change.kind === 'cleared') {
      // Nothing says why, and there's no user session to follow, so the next
      // activity starts the next part.
      this.endSessionPartInternal({ reason: 'user_session_ended' });

      return;
    }

    // The replaced user session's end didn't reach this tab. The common cause
    // is it passing its max end while this tab's timer was late after sleep.
    const part = this._userSessionStore.read();

    this.rolloverSessionPartInternal({
      endReason: 'user_session_ended',
      startReason: 'user_session_rollover',
      userSessionEndReason:
        part && this._perf.getNow() >= part.userSessionMaxEndTs
          ? 'max_duration_reached'
          : undefined,
    });
  };

  private readonly _onActivity = (): void => {
    try {
      if (!isTabEngaged(this._visibilityDoc)) {
        return;
      }
      if (this._activeSessionPartId === null) {
        this.startSessionPartInternal({ reason: 'web_activity' });
        return;
      }
      this._userSessionStore.recordActivity(
        this._perf.getNow(),
        this._activeSessionPartId,
      );
      this._startSessionPartInactivityTimer();
    } catch (e) {
      this._diag.warn('Error handling activity event', e);
    }
  };

  // Tab visibility flipped (switch tabs, minimize, OS app switch). Drives
  // the engagement transition off the current visibilityState. pagehide and
  // pageshow are not listened to: on unload, visibilitychange to hidden fires
  // in the same task as pagehide and ends the part (see README "Unload and
  // BFCache handling" for the verified cross-engine ordering). The part end
  // doubles as the unload flush via
  // EmbraceSessionPartBatchedSpanProcessor.onEnd's synchronous keepalive
  // export.
  // https://developer.chrome.com/docs/web-platform/page-lifecycle-api
  private readonly _onVisibilityChange = (): void => {
    this._handleEngagementTransition('visibilitychange');
  };

  // Window focus arrived (alt-tab back, clicked into the document). The user
  // is present, so a visible tab starts a part or records activity on its
  // open one.
  private readonly _onFocus = (): void => {
    this._handleEngagementTransition('focus');
  };

  private _handleEngagementTransition(source: string): void {
    try {
      const engaged = isTabEngaged(this._visibilityDoc);
      const sessionPartId = this._activeSessionPartId;
      const active = sessionPartId !== null;
      if (!engaged && active) {
        this._diag.debug(`tab disengaged via ${source}; ending current part`);
        this.endSessionPartInternal({ reason: 'background' });
        return;
      }
      if (engaged && !active) {
        this._diag.debug(`tab engaged via ${source}; starting new part`);
        this.startSessionPartInternal({ reason: 'foreground' });
        return;
      }
      if (engaged && active) {
        // A focus event, or a redundant visibility fire, while a part is open.
        // It implies presence, so it counts as activity, which also makes a
        // tab the user switches back to the one with the latest activity.
        this._userSessionStore.recordActivity(
          this._perf.getNow(),
          sessionPartId,
        );
        this._startSessionPartInactivityTimer();
      }
    } catch (e) {
      this._diag.warn('Error handling engagement change', e);
    }
  }

  private readonly _onSessionPartInactivity = (): void => {
    this._sessionPartInactivityTimer = null;
    try {
      if (this._activeSessionPartId === null) {
        return;
      }

      // This tab's part is idle. The user session ends too only when no tab
      // had activity within its timeout.
      const state = this._userSessionStore.read();
      const lastActivityTs = this._userSessionStore.readLastActivity()?.ts;

      if (
        !state ||
        lastActivityTs === undefined ||
        this._perf.getNow() >=
          getUserSessionInactivityEndTs(state, lastActivityTs)
      ) {
        this._diag.debug(
          'foreground inactivity timer fired; ending current part and user session',
        );
        this.endSessionPartInternal({
          reason: 'web_foreground_inactivity',
          userSessionEndReason: 'inactivity',
        });

        return;
      }

      this._diag.debug(
        'foreground inactivity timer fired while another tab is active; ending current part',
      );
      this.endSessionPartInternal({ reason: 'web_foreground_inactivity' });
    } catch (e) {
      this._diag.warn('Error handling foreground inactivity timer', e);
    }
  };

  private _startSessionPartInactivityTimer(): void {
    this._clearSessionPartInactivityTimer();

    const timeoutSeconds =
      this._userSessionStore.read()
        ?.userSessionForegroundInactivityTimeoutSeconds ??
      DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS;

    this._sessionPartInactivityTimer = setTimeout(
      this._onSessionPartInactivity,
      timeoutSeconds * 1000,
    );
  }

  private _clearSessionPartInactivityTimer(): void {
    if (this._sessionPartInactivityTimer !== null) {
      clearTimeout(this._sessionPartInactivityTimer);
      this._sessionPartInactivityTimer = null;
    }
  }

  private _addListener<T>(list: T[], listener: T): () => void {
    list.push(listener);
    return () => {
      const i = list.indexOf(listener);
      if (i !== -1) {
        list.splice(i, 1);
      }
    };
  }

  private _fireListeners<T>(
    list: Array<(arg: T) => void>,
    kind: string,
    arg: T,
  ): void {
    for (const listener of list) {
      try {
        listener(arg);
      } catch (error) {
        this._diag.warn(
          `Error while executing session part ${kind} listener`,
          error,
        );
      }
    }
  }

  private _removeFromPermanentProperties(bareKey: string): void {
    const permanentProperties = this._permanentPropertiesStore.read();

    if (!(bareKey in permanentProperties)) {
      return;
    }

    const pruned = { ...permanentProperties };
    delete pruned[bareKey];
    this._permanentPropertiesStore.write(pruned);
  }

  private _removeFromUserSessionProperties(bareKey: string): void {
    const state = this._readCurrentUserSession();

    if (!state || !(bareKey in state.userSessionProperties)) {
      return;
    }

    const pruned = { ...state.userSessionProperties };
    delete pruned[bareKey];
    this._userSessionStore.write({ ...state, userSessionProperties: pruned });
  }
}
