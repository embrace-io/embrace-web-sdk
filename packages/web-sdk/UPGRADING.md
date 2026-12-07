# Upgrading

## 2.x to 3.0

This section covers what an integration has to change. [CHANGELOG.md](./CHANGELOG.md) lists every behavior change in 3.0, including changes to the telemetry the SDK exports.

### Requirements

- The package is ESM only. Load it with `import` or a bundler; from a CommonJS file, use dynamic `import()`. TypeScript projects need `moduleResolution` set to `bundler`, `node16` or `nodenext`.
- The SDK needs Chrome and Edge 93 and Samsung Internet 17 or later, and sends nothing on older versions. The CDN bundle (`embrace-web-sdk.js`) is built for ES2022 and also needs Firefox 113 and Safari 16.4.
- Installs need Node.js 22.15 or later.
- Your bundler must support the `imports` and `exports` fields of `package.json`: webpack 5.54, Jest 29.4 and Metro 0.81.3 or later. Parcel needs [package exports enabled](https://parceljs.org/features/dependency-resolution/#enabling-package-exports).

### OpenTelemetry JS 3

The SDK depends on OpenTelemetry JS 3.x (`@opentelemetry/api` 1.10, the 3.1 SDK packages and the 0.301 experimental packages). See the [OpenTelemetry JS 3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md) for the upstream changes.

- Upgrade the other OpenTelemetry packages in your app to 3.x. Span and log processors, exporters and resources that you pass to `initSDK` must come from the 3.x SDK packages (`@opentelemetry/sdk-trace`, `@opentelemetry/sdk-logs` and `@opentelemetry/resources`). An app that still loads `@opentelemetry/api` 1.9 can lose the SDK's global providers, as [CHANGELOG.md](./CHANGELOG.md#opentelemetry-js-2x-in-the-same-app) describes.
- `@opentelemetry/api-logs` is removed. Import `logs`, `SeverityNumber` and the other Logs API types from `@opentelemetry/api`. A logger from `@opentelemetry/api-logs` does not reach Embrace.
- In `@opentelemetry/sdk-logs`, use `ReadWriteLogRecord` instead of `SdkLogRecord`, and `LoggerProviderOptions` instead of `LoggerProviderConfig`.

### Custom instrumentations

The `instrumentations` option of `initSDK` takes OpenTelemetry Browser instrumentations:

- Build a custom instrumentation by extending `InstrumentationBase` from [`@opentelemetry/browser-api`](https://www.npmjs.com/package/@opentelemetry/browser-api). `initSDK` calls `enable()` on each one with its tracer provider, logger provider and propagator.
- `initSDK` skips an instrumentation built on `@opentelemetry/instrumentation` and logs an error, and the option type rejects one. Use its OpenTelemetry Browser equivalent from `@opentelemetry/browser-instrumentation` where one exists, or register it yourself with `registerInstrumentations` from `@opentelemetry/instrumentation` after `initSDK`, which needs `registerGlobally: true`.

### `diagLogger` and `logLevel`

`initSDK` installs the `diagLogger` option as the global `diag` logger, so it also receives the diagnostics of the instrumentations and the OpenTelemetry components. `logLevel` applies to it: with the default `DiagLogLevel.ERROR`, it no longer receives warnings or lower levels. Messages from component loggers arrive with the namespace first, such as `('embrace-sdk', message)`. A logger from `diag.createComponentLogger` cannot be the `diagLogger`.

### Removed `defaultInstrumentationConfig` fields

- `diag` is removed from every entry that configures an Embrace instrumentation, such as `document-load` and `web-vital`. Instrumentations log through the global `diag` channel, so set the verbosity with the `logLevel` option of `initSDK`. To send them to your own logger, pass it as the `diagLogger` option of `initSDK`.
- The SDK passes its own managers to its instrumentations, so the entries no longer accept them:
  - `perf` is removed from the `click`, `document-load`, `empty-root`, `soft-navigation-performance`, `user-timing` and `web-vital` entries.
  - `limitManager` is removed from the `soft-navigation-performance` and `user-timing` entries.
  - `pageManager` is removed from the `navigation` and `web-vital` entries.
- The `exception`, `rage-click`, `max-scroll-depth`, `first-interaction`, `loaf`, `element-timing`, `server-timing` and `dom-state` entries are removed, because these instrumentations have no options left. To turn one of them off, add its name to `defaultInstrumentationConfig.omit`.

### Removed `createReactRouterNavigationInstrumentation`

`createReactRouterNavigationInstrumentation()` is removed from `@embrace-io/web-sdk/react-instrumentation`. It was deprecated and did nothing, because the SDK captures soft navigations by default. Remove it from the `instrumentations` option of `initSDK`. For templated route names, use `withEmbraceRouting`, `withEmbraceRoutingLegacy` or `listenToRouterChanges`, as described in [REACT.md](./REACT.md).

### Removed HTTP response size attributes

The document fetch and resource fetch spans no longer set `http.response_content_length` and `http.response_content_length_uncompressed`. Read `http.response.body.size` and `http.response.decoded_body_size` instead, which carry the same values.

### Removed session methods

The deprecated `session` methods from 2.21.0 are removed. Methods with a replacement:

| Removed                          | Replacement                          |
| -------------------------------- | ------------------------------------ |
| `session.getSessionId()`         | `session.getUserSessionId()`         |
| `session.getSessionStartTime()`  | `session.getUserSessionStartTime()`  |
| `session.endSessionSpan()`       | `session.endUserSession()`           |
| `session.getSessionSpan()`       | `session.getSessionPartSpan()`       |
| `session.getPreviousSessionId()` | `session.getPreviousUserSessionId()` |

`session.startSessionSpan()`, `session.currentSessionAsReadableSpan()`, `session.addSessionStartedListener()` and
`session.addSessionEndedListener()` did nothing in 2.x and have no replacement.

## 2.x to 2.21.0

The session API now distinguishes between a **user session** (the full period of user engagement, which can span
multiple foregrounds of the page) and a **session part** (a single foreground period within a user session). Methods
on `session` were renamed to make this explicit. The old names still work as deprecated forwarders and will be
removed in a future version.

### Renamed methods

| Deprecated                      | Replacement                         |
| ------------------------------- | ----------------------------------- |
| `session.getSessionId()`        | `session.getUserSessionId()`        |
| `session.getSessionStartTime()` | `session.getUserSessionStartTime()` |
| `session.endSessionSpan()`      | `session.endUserSession()`          |
| `session.getSessionSpan()`      | `session.getSessionPartSpan()`      |

For example:

```typescript
import { session } from '@embrace-io/web-sdk';

// Before
session.endSessionSpan();

// After
session.endUserSession();
```

A new user session begins with the next session part: immediately if the tab is still foregrounded, otherwise
the next time it is foregrounded. The call is subject to a 5-second cooldown.

`getSessionPartSpan()` is provided for backwards compatibility only: direct access to the span will be removed
entirely in a future version. The SDK owns the span's lifecycle and can end it at any moment, so do not end it
yourself or hold long-lived references to it.

### Deprecated methods with changed behavior

- `session.getPreviousSessionId()` always returns `null`. Use `session.getPreviousUserSessionId()` instead.
- `session.startSessionSpan()` is a no-op. A session part starts automatically when the page is foregrounded, this
  is no longer exposed as an API.
- `session.currentSessionAsReadableSpan()` always returns `null`.
- `session.addSessionStartedListener()` and `session.addSessionEndedListener()` are no-ops, the listeners are never
  invoked and the returned unsubscribe functions do nothing.

## 1.x to 2.x

See the breaking changes outlined in the [2.0.0 Release notes](https://github.com/embrace-io/embrace-web-sdk/releases/tag/2.0.0).

If your app has direct dependencies on OTel JS packages ensure they are updated to the 2.x versions, see
[the compatibility table](./README.md#compatibility-with-otel-packages) for more info.

### Moved exports from under `sdk` to the top-level

1.x version:

```typescript
import { sdk } from '@embrace-io/web-sdk';

sdk.initSDK({
  appID: 'YOUR_EMBRACE_APP_ID',
  appVersion: 'YOUR_APP_VERSION',
  logLevel: sdk.DiagLogLevel.INFO,
});

const myMethod = (span: sdk.Span) => {
  /* ... */
};
```

2.x version:

```typescript
import { initSDK, DiagLogLevel, Span } from '@embrace-io/web-sdk';

initSDK({
  appID: 'YOUR_EMBRACE_APP_ID',
  appVersion: 'YOUR_APP_VERSION',
  logLevel: DiagLogLevel.INFO,
});

const myMethod = (span: Span) => {
  /* ... */
};
```

### CLI now operates on a build folder rather than individual files

1.x version:

```shell
npx embrace-web-cli upload --app-version "APP_VERSION" -a "YOUR_EMBRACE_APP_ID" -t "YOUR_EMBRACE_UPLOAD_API_TOKEN" -b "BUNDLE_PATH" -m "SOURCE_MAP_PATH"
```

2.x version:

```shell
npx embrace-web-cli upload --app-version "APP_VERSION" -a "YOUR_EMBRACE_APP_ID" -t "YOUR_EMBRACE_UPLOAD_API_TOKEN" -p "JS_BUILD_PATH"
```

## 0.x to 1.x

See the breaking changes outlined in the [1.0.0 Release notes](https://github.com/embrace-io/embrace-web-sdk/releases/tag/1.0.0).

In order to upgrade you will need to:

- Update Embrace trace API calls from `startPerformanceSpan` to `startSpan`
- Update any optional arguments being passed to `log.message` or `log.logException`

### Update start span calls

0.x version:

```typescript
import { trace } from '@embrace-io/web-sdk';

const span = trace.startPerformanceSpan('span-name');
```

1.x version:

```typescript
import { trace } from '@embrace-io/web-sdk';

const span = trace.startSpan('span-name');
```

### Update logging arguments

0.x version:

```typescript
import { log } from '@embrace-io/web-sdk';

log.message(
  'Loading not finished in time.',
  'error',
  {
    keyA: 'valueA',
    keYB: 'valueB',
  },
  true,
);

// ...

log.logException(err, true, { keyA: 'valueA' }, ts);
```

1.x version:

```typescript
import { log } from '@embrace-io/web-sdk';

log.message('Loading not finished in time.', 'error', {
  attributes: {
    keyA: 'valueA',
    keYB: 'valueB',
  },
  includeStacktrace: true,
});

// ...

log.logException(err, {
  handled: true,
  attributes: { keyA: 'valueA' },
  timestamp: ts,
});
```
