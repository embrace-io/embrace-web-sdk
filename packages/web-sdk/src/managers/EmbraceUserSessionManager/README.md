# User Session Manager

`EmbraceUserSessionManager` is the source of truth for user-session and
session-part state across all tabs in this browser.

This document describes the model, the observable behavior, and the stable
contracts: public API, emitted attributes, storage keys, and configuration.
It deliberately avoids naming private methods or walking through internal
algorithms, which drift as the implementation evolves. Read the source for
those.

## Two-level model

The manager tracks two distinct things:

- **User session.** An identity container with a UUID, a monotonic number, a
  start timestamp, a max-duration deadline, and a property map. Persisted as one
  JSON blob in `localStorage` under `embrace_user_session_state`. It spans tabs
  and outlives any single page load.
- **Session part.** A contiguous foreground engagement window on one tab,
  represented as a span with `emb.type = ux.session_part`. Each visible tab
  holds its own session part, so several can be open at once across tabs.

A user session contains one or more session parts, indexed within the user
session by `emb.user_session_part_index`. Each session part also has
`emb.session_part_number`, a monotonically increasing counter across all
parts ever generated in this browser since the first visit. Both are handed out
from IndexedDB, so parts in different tabs don't share them (see
[Session part counters](#session-part-counters)). Each session part is bound to
a user session at start time.

## Public API surface

The `UserSessionManager` interface exposes the following methods.

### Active

| Method                              | Behavior                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getUserSessionId()`                | Returns the current user session UUID or `null`.                                                                                                                                                                                                                                                                                                                                                         |
| `getPreviousUserSessionId()`        | Returns the prior user session UUID or `null`.                                                                                                                                                                                                                                                                                                                                                           |
| `getUserSessionStartTime()`         | Returns wall-clock milliseconds since Unix epoch, or `null`.                                                                                                                                                                                                                                                                                                                                             |
| `endUserSession()`                  | Ends the current user session, including one another tab started after this tab's part did. Subject to a 5 second cooldown. No-op if no user session is stored and no part is active. If no session part is active when called, the user session ends silently because there is no part span to carry the termination reason.                                                                            |
| `addBreadcrumb(name)`               | Adds an `emb-breadcrumb` event to the active session-part span. Dropped if no part is active.                                                                                                                                                                                                                                                                                                            |
| `addProperty(key, value, options?)` | Stores a key-value pair. `lifespan: 'permanent'` writes to the `embrace_permanent_properties` blob and survives user-session boundaries. Without `lifespan`, the entry is stored in the user-session state row and is cleared on user-session end. Safe to call before the first session part starts; the call eagerly creates a user-session row so the value is stamped on the part span when it ends. |
| `removeProperty(key)`               | Removes the key from all stores. If a session part is active, also removes the corresponding span attribute.                                                                                                                                                                                                                                                                                             |

### Deprecated forwarders

These exist for source compatibility with the prior API. Some forward to the
current equivalents; others are inert (return `null` or no-op).

| Method                           | Behavior                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `getSessionId()`                 | Forwards to `getUserSessionId()`.                                                    |
| `getSessionStartTime()`          | Forwards to `getUserSessionStartTime()` (returns milliseconds since the Unix epoch). |
| `getSessionSpan()`               | Forwards to the active session-part span.                                            |
| `endSessionSpan()`               | Forwards to `endUserSession()`.                                                      |
| `getPreviousSessionId()`         | Always returns `null`. Use `getPreviousUserSessionId()`.                             |
| `currentSessionAsReadableSpan()` | Always returns `null`.                                                               |
| `startSessionSpan()`             | No-op. User sessions start implicitly on first engagement, not via a public API.     |
| `addSessionStartedListener()`    | Returns a no-op unsubscribe. The listener is never called.                           |
| `addSessionEndedListener()`      | Returns a no-op unsubscribe. The listener is never called.                           |

### Internal interface

`UserSessionManagerInternal` extends the public interface with members used by
instrumentations and processors inside the SDK only: driving the session-part
lifecycle (start and end), reading the active part's id, span, and session part
counters once reserved, incrementing per-part counts, subscribing to part
start/end, and wiring the tracer provider (required before the first part).
Customer code only ever sees `UserSessionManager`.

The SDK init flow also reports its startup timings once, via
`recordSDKStartupTimings`. They are page-scoped constants, so they are stamped
only on the end span of the cold-start part, the one part that covers the load
they describe. See the end-attribute table below for each key.

If `initSDK` throws before recording them, the cold-start part omits the keys
entirely. Zeros would read as "loaded at navigation start".

## Session-part lifecycle

### Start

A session part starts only when the tab is engaged at call time, meaning
`document.visibilityState === 'visible'`. Focus isn't required, so tabs side by
side or behind a focused window each hold a part.

A start request while a part is already active is a warn-level no-op. A request
while the tab is not engaged is a debug-level no-op. Parts are foreground-only
by design.

### Start triggers

`SessionPartStartReason` enumerates every reason a session part can begin:

| Value                   | Trigger                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `init`                  | SDK init flow on page load.                                                                                                                   |
| `foreground`            | `visibilitychange` to visible or `focus` while no part is active and the tab is engaged. Also covers the BFCache restore path.                |
| `web_activity`          | `keydown`, `mousedown`, `mousemove`, or `scroll` while no part is active and the tab is engaged. Subject to the 30 second activity throttle.  |
| `web_soft_navigation`   | A soft navigation rolled the active part over, starting the next part in the same user session. Stamped on the new part.                      |
| `user_session_rollover` | Begins the next user session's first part immediately after a user session ends, in this tab or, after a manual or max-duration end, another. |

### End triggers

`SessionPartEndReason` enumerates every reason a session part can end:

| Value                       | Trigger                                                                                                                                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `background`                | `visibilitychange` to hidden. Also covers hard-nav unload and BFCache freeze, since `visibilitychange` to hidden fires with `pagehide`, or earlier, and ends the part.                                                                                                                       |
| `web_foreground_inactivity` | The foreground inactivity timer (`userSessionForegroundInactivityTimeoutSeconds`, default 30 minutes) fires because this tab received no user input for that long. Also ends the user session when no tab had activity within `userSessionInactivityTimeoutSeconds`, in this tab or another. |
| `web_soft_navigation`       | A soft navigation rolled the active part over. Not a final reason: the enclosing user session continues and a new part starts immediately.                                                                                                                                                   |
| `user_session_ended`        | The active part is ended because its user session ended: a rollover triggered by manual `endUserSession()` or max-duration expiry, in this tab or another, or another tab replacing or clearing the user session.                                                                            |

The part-level `web_foreground_inactivity` is distinct from the
user-session-level `inactivity` reason in the
[`UserSessionEndReason`](#termination) table below: when the foreground
inactivity timer ends the user session it stamps `web_foreground_inactivity` as
the part end reason and `inactivity` as the enclosing user session's termination
reason on the same span, when it's the final part. When it ends only the part,
the span gets just `web_foreground_inactivity`.

### End behavior

On end, the manager reads the permanent properties and the part's user-session
properties (see [Reads during a part](#reads-during-a-part)), so values other
tabs wrote are included, builds the end attributes, and applies them to the
part span before ending it. A throwing attribute write is
isolated from the span end, so a poisoned property value cannot prevent the span
from ending. Part-end subscribers are notified.

If the end reason doesn't end the user session (in practice `background`), the
user session continues: the part end is recorded as the latest activity, so the
inactivity timeout counts from when the user left the tab, and a part that was
the final candidate releases it (see [Last activity](#last-activity)). An
inactivity deadline of `now + userSessionInactivityTimeoutSeconds * 1000` is
also written into the state blob for SDK versions that expire user sessions
from it. Both use the actual call time rather than any anchored span-end
timestamp, so an anchored part end cannot move them earlier. The
max-duration deadline is fixed at creation and keeps running, so it is not
re-armed.

Each part remembers the user session it started in. The deadline is written,
and a part end that ends the user session marks the stored user session as
ended, only while the stored user session is still that one. If another tab has replaced or ended it,
or site data was cleared, the part end leaves storage alone.

When the part end also ends the user session (`user_session_ended`, or
`web_foreground_inactivity` with the `inactivity` termination reason), every
tab's open part ends with it, but only the final candidate when the user session
ended is the final one (see [Last activity](#last-activity)). The tab that ends
it records that part on the ended marker (`finalSessionPartId`), and the next
user session copies it (`previousFinalSessionPartId`), so a part that starts in
the next user session first can't take the flag from one that ends after it. The
final part's span is additionally stamped
`emb.is_final_session_part = 1` and, when a `userSessionEndReason` is supplied,
`emb.user_session_termination_reason`.

## User-session lifecycle

### Creation

User-session creation is lazy. Between the end of a user session and the next
engaged part start, storage holds the ended user session and the getters report
none. On that start the manager reads the stored state; if it is missing,
expired or ended, it creates the next user session from it: the stored
user session's `nextUserSessionId` as the ID, its number plus one, and its ID as
the previous ID. Every tab that creates the successor therefore gives it the
same ID, number and previous ID. The next user session starts at the part's
start, so its first part never starts before it. One created by a rollover
starts at the ended user session's end instead: its max end after a
max-duration end, otherwise the ended marker's end time, which for the tab that
ended it is the rollover's own boundary. Tabs rolling over from the same end
therefore agree on its start time and max end, even when several tabs'
max-duration timers fire together (see
[Reacting to other tabs](#reacting-to-other-tabs)). With no predecessor, or one
stored by an SDK version without `nextUserSessionId`, the ID is random, and with
no predecessor the number comes from the `embrace_user_session_number` counter.
It then marks a part active, persists the state, arms the max-duration timer,
and starts reserving the part's counters (see
[Session part counters](#session-part-counters)).

### Expiry

A stored user session is treated as over when any of the following holds:

- It is an ended marker.
- The clock jumped backwards: `now` is more than a minute before the recorded
  start timestamp. Each tab's clock can be up to a second off the wall clock, so
  a user session another tab just created can start slightly in this tab's
  future.
- The max-duration boundary has passed.
- No tab has had activity for `userSessionInactivityTimeoutSeconds` since the
  latest activity or the user session's start, whichever is later. Without a
  stored last activity, for example on the first load after an upgrade, the
  inactivity deadline written at the last part end decides instead.

No timer runs for `userSessionInactivityTimeoutSeconds`. Expiry is checked at
the next part start, and when a part's foreground inactivity timer fires (see
[Timers](#timers)). A part span that has already been exported never
retroactively receives `emb.is_final_session_part`.

### Last activity

Every tab records the latest activity in `embrace_last_activity` (`ts`), with
the final candidate: the open session part with the latest activity of its own
(`sessionPartId`, `sessionPartActivityTs`). It's written:

- at part start
- on throttled user input, and on a focus or redundant visibility event, while
  a part is open
- at a part end that doesn't end the user session

`ts` keeps the later of the stored and new times. A part's activity makes it the
final candidate when it's at least as recent as the candidate's, so a part
starting at a rollover's boundary wins over the part that ended there.

When the candidate's part ends without ending the user session, it releases the
candidate. Every other tab receives that write as a `storage` event, and a tab
whose open part has later activity of its own than the named candidate, or
finds none named, writes its part in instead. So the candidate stays an open
part when the part with the latest activity ends first, when another tab writes
from a stale read, and when tab clocks disagree.

When a user session ends, the candidate is the final part. While none is named
yet, for example in the milliseconds before another tab's claim arrives, the
part of the tab that ends the user session is final. An inactivity end records
nothing, since the user was idle.

### Termination

A user session ends and immediately attempts to start a part for the next one.
This happens on a manual `endUserSession()` (reason `manual`) and when the
max-duration timer fires (reason `max_duration_reached`).

The foreground inactivity timer ends a user session differently, when no tab
had activity within `userSessionInactivityTimeoutSeconds`: it ends the active
part directly with the `inactivity` termination reason rather than going
through a rollover.

`UserSessionEndReason` defines all possible values:

| Value                  | Trigger                                                                                                                        | Emitted by web SDK                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual`               | `endUserSession()` API call.                                                                                                   | Yes                                                                                                                                                                                                                                                                                                                                     |
| `max_duration_reached` | Max-duration timer fires.                                                                                                      | Yes                                                                                                                                                                                                                                                                                                                                     |
| `inactivity`           | Foreground inactivity timer fires while a part is active and no tab had activity within `userSessionInactivityTimeoutSeconds`. | Yes, stamped as the user-session termination reason on the final part span, paired with that part's `web_foreground_inactivity` end reason. When the inactivity deadline is instead found expired at the next part start (no part was active to run the timer), the prior part span has already been exported, so no reason is stamped. |

On rollover the manager samples one boundary timestamp, ends the active part
with that timestamp, marks the stored user session as ended at it, and starts
the next part with the same timestamp so the two part spans tile without a gap.
The follow-up start creates the next user session at that timestamp, or at the
ended user session's max end after a max-duration end, if the tab is still
engaged, or silently no-ops if not (the next engagement event will create it).

An ended user session stays in storage as an ended marker: the same row with
`ended: true`, `endReason` set to the `UserSessionEndReason`,
`finalSessionPartId` set to the final part, `userSessionEndTs` and
`inactivityDeadlineTs` set to the end time, and no properties. A tab that missed
the end can still create the same successor from it, other tabs end their parts
with the same reason, and SDK versions that don't know `ended` read it as
expired.

## Timers

| Timer                     | Constant                                                     | Default    | Range                                                                                                                            | Effect on fire                                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Max duration              | `DEFAULT_USER_SESSION_MAX_DURATION_SECONDS`                  | 12 hours   | `MIN_USER_SESSION_MAX_DURATION_SECONDS` (1h) to `MAX_USER_SESSION_MAX_DURATION_SECONDS` (24h)                                    | Ends the user session and rolls into the next (`max_duration_reached`).                                                                                                                                                                                                  |
| User-session inactivity   | `DEFAULT_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS`            | 30 minutes | `MIN_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS` (30s) to `MAX_USER_SESSION_INACTIVITY_TIMEOUT_SECONDS` (24h)                       | Not a live timer. Stored as `userSessionInactivityTimeoutSeconds`; at part end the manager records `now + userSessionInactivityTimeoutSeconds * 1000` as the inactivity deadline (from the actual call time, not the anchored span end), checked on the next part start. |
| Foreground inactivity     | `DEFAULT_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS` | 30 minutes | `MIN_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS` (30s) to `MAX_USER_SESSION_FOREGROUND_INACTIVITY_TIMEOUT_SECONDS` (24h) | Live `setTimeout` armed from `userSessionForegroundInactivityTimeoutSeconds` while a part is active; on fire it ends the part (`web_foreground_inactivity`), and the user session (`inactivity`) when no tab had activity within its timeout.                            |
| Activity throttle         | `DEFAULT_ACTIVITY_THROTTLE_MS`                               | 30 seconds | n/a                                                                                                                              | At most one foreground inactivity timer reset per throttle interval; input inside the interval is ignored. Overridable with `activityThrottleMs`.                                                                                                                        |
| `endUserSession` cooldown | `END_USER_SESSION_COOLDOWN_MS`                               | 5 seconds  | n/a                                                                                                                              | Calls within 5 seconds of the last call are silently ignored.                                                                                                                                                                                                            |

`userSessionMaxDurationSeconds`, `userSessionInactivityTimeoutSeconds`, and
`userSessionForegroundInactivityTimeoutSeconds` are set by remote config
(`DynamicConfigManager.getConfig()`), read at each user-session creation. Each
value is clamped to its own range; out-of-range values fall back to their
default and emit a warning. Each inactivity timeout must also be `<=`
`userSessionMaxDurationSeconds`; if remote config violates that, the offending
timeout falls back to its default, not to the max-duration value.
`userSessionForegroundInactivityTimeoutSeconds` sets the foreground inactivity
timer delay. `userSessionInactivityTimeoutSeconds` sets how long a user session
lasts after the latest activity in any tab.

The max-duration timer is armed at user-session creation, and re-armed on every
part start and whenever a manager loads existing state (for example on page
reload). Timers count only awake time, so a timer armed before the machine
sleeps would fire late by the time slept; re-arming from the current time keeps
it due at `userSessionMaxEndTs`. It is not re-armed on session-part end. The
delay is computed as the time remaining until that deadline, not the full
duration value.

The foreground inactivity timer is restarted on this tab's activity events,
subject to the 30 second throttle, and cleared on session-part end. When it
fires, this tab's part is idle:

- If no tab had activity within `userSessionInactivityTimeoutSeconds`, it ends
  the part and the user session, with the `inactivity` termination reason.
- Otherwise it ends just the part, and the user session continues.

An idle part's end isn't recorded as activity.

## Storage

### Keys

| Key                            | Contents                                                                                                                                                    | Lifetime                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embrace_user_session_state`   | JSON-serialized `UserSessionState` (id, next id, previous id, start ts, max-end ts, numbers, durations, deadline, properties, ended flag, end reason)       | Replaced by an ended marker when the user session ends (final part end, or rollover with no active part), and by the next user session when it starts. Written on every part start, when a part's counters are reserved, on a non-final part end while it still holds that part's user session (to update `inactivityDeadlineTs`), and on every user-session-scoped `addProperty` / `removeProperty` call while a user session exists. |
| `embrace_user_session_number`  | Monotonic integer string.                                                                                                                                   | Persisted across visits. Set to each new user session's number; incremented when a user session has no predecessor.                                                                                                                                                                                                                                                                                                                    |
| `embrace_session_part_number`  | Monotonic integer string.                                                                                                                                   | Persisted across visits. Set to each part's number when IndexedDB hands it out, and incremented when IndexedDB can't be used.                                                                                                                                                                                                                                                                                                          |
| `embrace_permanent_properties` | JSON object mapping each permanent property key, without the `emb.properties.` prefix, to its string value.                                                 | Persisted across visits. Survives user-session boundaries. Written on every permanent `addProperty`, and on `removeProperty` when the key is a permanent property. Removed when the last permanent property is removed.                                                                                                                                                                                                                |
| `embrace_last_activity`        | JSON `{ ts, sessionPartId, sessionPartActivityTs }`: epoch milliseconds of the latest activity in any tab; the final candidate and its own latest activity. | Persisted across visits. Written at part start, on throttled input and redundant engagement events while a part is open, at a part end that doesn't end the user session, and when another tab's open part claims the final candidate.                                                                                                                                                                                                 |

`userSessionMaxDurationSeconds`, `userSessionInactivityTimeoutSeconds`, and `userSessionForegroundInactivityTimeoutSeconds` are frozen into the state blob at
session creation. A remote-config change does not affect a user session already
in progress. It takes effect when the next user session is created. To keep the
cached config current, the manager fires a remote-config refresh whenever it
creates a new user session (except on cold start, where `initSDK` already
refreshes at startup). That fetch is async, so its result is stored in the cache for
the following user session rather than the one being created.

### Failure handling

`NamespacedStorage` wraps `localStorage` access. The first `setItem` throw flips
a sticky write-disabled flag and logs one error. Writes from then on are kept in
memory for the page and read before storage, so the tab keeps its user session.
Removals still reach storage, and everything else is still read from it.

When the page can't access `localStorage` at all (the browser blocks storage for
the page and the getter throws, or a webview returns null),
`NamespacedStorage.fromWindow` uses an in-memory store from the start. In both
cases nothing this tab writes afterward reaches other tabs or the next page
load.

Storage is the manager's source of truth: every read goes to storage, and every
mutating call (`addProperty`, `removeProperty`, lifecycle bookkeeping) reads the
stored state, changes what it needs, and writes it back. Writes that only reach
memory, property writes included, are kept for the page: other tabs can't
persist anything either, so rejecting them would only drop telemetry.

In `addProperty(key, val, { lifespan: 'permanent' })`, the user-session-scoped
entry for the same key is removed, so a key lives in one scope at a time.

A storage write failure never terminates the user session.

### Session part counters

`emb.session_part_number` and `emb.user_session_part_index` are incremented in
one IndexedDB `readwrite` transaction, in the
`<namespace>__embrace_session_part_counters` database
(`embrace_session_part_counters` without an app ID). Browsers run those
transactions one at a time across tabs, so two parts started at once in
different tabs get different values. `localStorage` has no such guarantee: two
tabs can read the same value and write back the same increment.

The database holds the part number and one part index, recorded with the user
session it counts. A part in another user session starts its index over. Each
increment starts from the `localStorage` values instead when they're higher, so
numbering continues from SDK versions that count only there.

When IndexedDB can't be used, `IndexedDBSessionPartCounters` increments the
counters in `localStorage` instead (`LocalStorageSessionPartCounters`): the
part number in `embrace_session_part_number`, and the part index from the
user-session row's.

The manager takes the counters as a required `sessionPartCounters` argument;
`initSDK` passes `IndexedDBSessionPartCounters`. The increment runs
asynchronously, so a part start doesn't wait on it:

- Once it completes, the store writes the part number back to
  `embrace_session_part_number`. If the part is still open, the manager sets
  both counters on its span and records the index on the user-session row,
  unless the row already holds a higher one. SDK versions that count only in
  `localStorage` stay in step.
- A part that ends first, for example at an unload right after it started, goes
  out without either counter rather than with a guess that could repeat another
  part's values. Its index isn't recorded on the row.

## Cross-tab behavior

### Concurrent parts

A session part can start in any visible tab, focused or not, so tabs side by
side or behind a focused window each hold their own part. Losing focus doesn't
end a part; hiding the tab does. The open parts share one user session:

- When it ends or is replaced in one tab, every other tab ends or rolls over its
  part (see [Reacting to other tabs](#reacting-to-other-tabs)).
- The open part with the latest activity of its own is the final one (see
  [Last activity](#last-activity)).
- Their counters stay distinct (see
  [Session part counters](#session-part-counters)).

### Property visibility

When Tab A calls `addProperty('k', 'v')` during an active part, the value is
written into the state blob's `userSessionProperties` and stamped on Tab A's
part span at part end. Tab B reads storage on every access, so it sees the value
right away: it's stamped on Tab B's next part end. Permanent properties work the
same way.

### Reads during a part

While a part is open, the manager reports the part's own user session: from
storage while it still holds that one, otherwise from the last value this tab
read or wrote for it. `getUserSessionId()`, `getPreviousUserSessionId()`,
`getUserSessionStartTime()`, and the user-session attributes and properties
stamped on the part and on log records all follow this rule, so a part's
telemetry is stamped with the user session it started in, even after another
tab replaced, ended or cleared it. Property changes made during the part from then on
apply to the part's user session in this tab only, and are never written onto
the stored one. Once the part ends, reads follow storage again.

### Reacting to other tabs

The manager listens for `storage` events on the user-session key, which fire
when another tab writes it. With no part open it does nothing, since reads
already follow storage. With a part open:

- A write of the part's own live user session refreshes the pinned copy, so a
  property another tab adds reaches the part even when that tab replaces the
  user session right after.
- When the part's user session ends in another tab, the part ends the same way:
  `user_session_ended`, or `web_foreground_inactivity` for an inactivity end,
  with the termination reason from the ended marker when it's the final part.
  After a manual or max-duration end, the next part starts right away with
  `user_session_rollover`, in the next user session, created from the ended
  one if no tab has written it yet. Each tab's parts keep its own times, but a
  next user session created by a rollover starts at the ended user session's
  end, so every tab rolling over from the same end creates it with the same
  start time and max end. After a max-duration end that's the max end
  (`userSessionMaxEndTs`): every tab's timer fires for it at about the same
  moment, and each can write its own end time before seeing another's. After a
  manual end it's the marker's end time (`userSessionEndTs`). When the end is
  more than the clock-skew tolerance (1 minute) from the rollover, for example
  because the tab learns of it late or its timer fired late, the next user
  session starts at the rollover instead. Only rollovers use the end time: a
  user session created at any other part start, after a gap, starts at that
  part's start.
- When another user session replaces the part's without its end reaching this
  tab, the part ends with `user_session_ended`, as a max-duration end when its
  user session is past its max end, and the next part starts in the stored user
  session.
- When storage is cleared, the part ends with `user_session_ended` and no
  termination reason, and the next activity starts the next part.
- A write of the user session the part's follows is stale, since the part's only
  exists because that one ended. The manager writes the part's user session
  back over it.

The listener never creates a user session other than the stored one's
pre-generated successor, so tabs reacting to the same change end up in the same
user session. Each reaction writes the user-session key at most once, when it
starts the next part, and other tabs only refresh their pinned copy from that
write, so reactions don't loop.

### Rollover cascade

When one tab ends a user session, the state row becomes an ended marker, and
other tabs with an open part end it. The next tab to attempt a part start
creates the next user session from the marker, and the rollover propagates
naturally. Tabs that start a
part at the same moment, or reach max duration together, create the same next
user session, linked to the ended one through `previousUserSessionId`.

### Dead tab

If a tab dies mid-part without ending its part, the state blob remains in
storage with `inactivityDeadlineTs = null`, but the last activity it recorded
still counts. Once no tab has had activity for
`userSessionInactivityTimeoutSeconds`, the next tab to engage creates the next
user session. Before that, it continues the dead tab's user session. SDK
versions without the shared last activity continue it until its max duration.

### Cross-tab safety hardening

Several specific edge cases are handled:

- Part finalization isolates a throwing `setAttributes` call from the span end,
  so a poisoned permanent-property value cannot drop the part span from the
  export.
- A part end never writes onto, or ends, a user session another tab has
  started. It writes the inactivity deadline, or marks the stored row as ended
  on a final end, only while the stored user session is still the one the part
  started in. When it isn't, the part end also drops the max-duration timer
  armed for the old user session, so that timer can't end the new one.

## Unload and BFCache handling

There is no BFCache-specific code in the manager and no `pagehide`/`pageshow`
listener. Behavior is absorbed by the engagement-transition events the manager
already listens to (`focus`, `visibilitychange`), per the HTML
[unload a document][unload-spec] algorithm and the event ordering observed in
the browsers below:

- **Active-tab unload** (hard nav OR BFCache freeze). At navigation commit,
  `pagehide` and `visibilitychange` to hidden fire in the same task, and the
  `visibilitychange` listener ends the part as `background`. A navigation that
  moves focus first (address-bar typing, omnibox suggestion) fires `blur` while
  the tab is still visible, which doesn't end the part.
- **Backgrounded-tab unload**. `visibilitychange` to hidden already fired
  earlier (when the user switched away), ending the part as `background`
  at that moment. The later `pagehide` is on an already-ended part.
- **BFCache restore**. Per the spec, `focus` and `visibilitychange` to
  `'visible'` fire before `pageshow`. The `visibilitychange` to `'visible'`
  starts a new part as `foreground`; `pageshow` would be redundant. This
  path is spec-derived rather than empirically verified here because Playwright
  suppresses BFCache (`pageshow.persisted` is always `false` on `goBack()`).

The in-memory state survives the freeze-restore cycle because BFCache
preserves the JS heap.

### Verified event ordering

Verified 2026-05 on macOS under Chromium 148, Firefox 150, and WebKit 26.4.
On a plain `location.href` hard nav, all three engines fire `beforeunload`,
then `pagehide` (with `visibilityState='visible'`, `hasFocus=true`,
`persisted=false`), then `visibilitychange` to `hidden`, all within the same
task. `pagehide` and `visibilitychange` share a `performance.now()` timestamp,
with `pagehide` ordered first per the HTML spec's unload steps.

No `blur` fires in any engine for the programmatic `location.href` case.
`blur` is observed on the active-tab path only when the navigation itself
shifts focus out of the document (URL bar typing, alt-tab away, click into
another window).

[unload-spec]: https://html.spec.whatwg.org/multipage/document-lifecycle.html#unload-a-document

## Attributes

### Stamped at session-part start

| Attribute                                                | Value                                                                            |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `emb.type`                                               | `ux.session_part`                                                                |
| `emb.state`                                              | `foreground`                                                                     |
| `emb.session_part_id`                                    | UUID unique to this part.                                                        |
| `emb.session_part_start_reason`                          | One of `SessionPartStartReason`.                                                 |
| `emb.cold_start`                                         | `true` on the first part started by this manager instance, `false` thereafter.   |
| `emb.user_session_id`                                    | UUID of the enclosing user session.                                              |
| `emb.user_session_previous_id`                           | UUID of the prior user session; `''` on the first user session for this browser. |
| `emb.user_session_number`                                | 1-indexed monotonic count across all visits since the first visit.               |
| `emb.user_session_start_ts`                              | Milliseconds since Unix epoch.                                                   |
| `emb.user_session_max_duration_seconds`                  | Whole seconds, frozen at session creation.                                       |
| `emb.user_session_inactivity_timeout_seconds`            | Whole seconds, frozen at session creation.                                       |
| `emb.user_session_foreground_inactivity_timeout_seconds` | Whole seconds, frozen at session creation.                                       |

### Stamped once reserved

Set on the part span once its counters are reserved, shortly after part start.
A part that ends first goes out without them. See
[Session part counters](#session-part-counters).

| Attribute                     | Value                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `emb.session_part_number`     | 1-indexed monotonic count across all visits since the first visit, incremented per session part. |
| `emb.user_session_part_index` | 1-indexed within the user session.                                                               |

### Stamped at session-part end

| Attribute                             | Condition                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `emb.session_part_end_reason`         | Always. One of `SessionPartEndReason`.                                                                                                        |
| `emb.sdk_startup_duration`            | Cold-start part only, once `initSDK` records it. Milliseconds, ceiled. The `initSDK` duration.                                                |
| `emb.sdk_load_origin_offset`          | Cold-start part only, once `initSDK` records it. Milliseconds since time origin when the SDK's code first ran.                                |
| `emb.sdk_init_origin_offset`          | Cold-start part only, once `initSDK` records it. Milliseconds since time origin when `initSDK` was entered.                                   |
| `emb.page_load`                       | Cold-start part only. `true` when `document.readyState` was `complete` at part end.                                                           |
| `emb.is_final_session_part = 1`       | When the end reason ends the user session (`user_session_ended` or `web_foreground_inactivity`) and the part is the final candidate.          |
| `emb.user_session_termination_reason` | On the final part, when the end reason is known: always for this tab's own ends, and for another tab's end when its ended marker records one. |
| `emb.properties.*`                    | Refreshed from storage to capture cross-tab writes to the part's user session.                                                                |
| `emb.app.applied_limit.*`             | Diagnostic counts from the limit manager.                                                                                                     |
| Counter keys                          | Per-part counts populated by instrumentations.                                                                                                |

### Stamped on every other span

Nothing. Non-part spans are correlated server-side via the batched envelope
emitted by `EmbraceSessionPartBatchedSpanProcessor`, not by per-span ID stamping.

### Stamped on log records

`UserSessionLogRecordProcessor` writes exactly these four:

| Attribute                      | Value                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `log.record.uid`               | Fresh UUID per record.                                                                                       |
| `emb.user_session_id`          | UUID of the active part's user session, otherwise the stored one; `''` when there is none.                   |
| `emb.user_session_previous_id` | UUID of the prior user session; `''` on the first.                                                           |
| `emb.session_part_id`          | Part active at emit time, keeping a value an earlier processor already stamped; `''` when no part is active. |

### Never stamped

The OTel semantic-convention keys `session.id` and `session.previous_id`, on
spans or on logs. That key space is left free for customers, who may carry their
own notion of a session there; values they set pass through untouched.

## Known gaps

### Cold-load orphan window

`emb.session_part_id` ships as `''` on telemetry produced between SDK init
and the first session-part start. The user-session id is populated; only
the part id is empty.

Why it happens:

1. Wiring the tracer provider materializes the user-session state, so
   `getUserSessionId()` returns a real id immediately.
2. The init flow then requests an `'init'` part, but that request no-ops when
   the tab is hidden (`visibilityState === 'hidden'`, for example a page opened
   in a background tab), because parts are foreground-only by design.
3. Until the tab becomes visible, no part is active. Logs that pass through
   `UserSessionLogRecordProcessor` in that window end up with
   `emb.session_part_id: ''`. Spans are not affected; only the session-part span
   itself has IDs, and other spans are correlated server-side via the batched
   envelope.

How to reproduce: open the demo in a background tab. The vite dev server stamps
`Server-Timing` headers on every served file; `ServerTimingInstrumentation`
turns each into an `emb-server-timing` log. The log batch flushed when the tab
first becomes visible has `emb.user_session_id` but `emb.session_part_id=''`,
while subsequent batches in the same collector flush have a real part id.

The wire contract still holds (key is always present; `''` means "no part
active"), so this is not a serialization bug. Open question whether to
relax the engagement gate for the very first `'init'` part so cold-load
telemetry gets a real part id.
