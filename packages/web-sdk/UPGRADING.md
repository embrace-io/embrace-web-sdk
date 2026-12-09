# Upgrading

## 2.x to 3.0

### ESM only

CommonJS is not supported. The package is ESM only: `require('@embrace-io/web-sdk')` fails with `ERR_REQUIRE_ESM` on Node versions that cannot load ES modules, and any case where it loads is unsupported. Load the SDK with `import` or a bundler; from a CommonJS file, use dynamic `import()`. TypeScript projects need `moduleResolution` set to `bundler`, `node16` or `nodenext` to resolve the package's types.

### CDN bundle targets ES2022

The CDN bundle (`embrace-web-sdk.js`) is built for ES2022 instead of ES6. Sending to Embrace needs at least Chrome and Edge 93, Firefox 113, Safari 16.4 and Samsung Internet 17.

### OpenTelemetry JS 3

The SDK depends on OpenTelemetry JS 3.x (`@opentelemetry/api` 1.10, the 3.1 SDK packages and the 0.301 experimental packages). See the [OpenTelemetry JS 3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md) for the full list of upstream changes.

- `@opentelemetry/api-logs` is removed. Import `logs`, `SeverityNumber` and the other Logs API types from `@opentelemetry/api`. A `logs.getLogger()` call made through `@opentelemetry/api-logs` gets a no-op logger, so its logs do not reach Embrace.
- Objects that you pass to `initSDK`, such as span and log processors, exporters and resources, must come from the 3.x SDK packages (`@opentelemetry/sdk-trace`, `@opentelemetry/sdk-logs` and `@opentelemetry/resources`). `@opentelemetry/sdk-logs` removes two type aliases: use `ReadWriteLogRecord` instead of `SdkLogRecord`, and `LoggerProviderOptions` instead of `LoggerProviderConfig`.
- If your app also loads OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9), both API copies share one global object. The copy that registers something first (a `diag` logger, tracer provider, logger provider, propagator or context manager) owns it, and every registration from the other copy fails. When the 2.x copy registers first, the SDK APIs and instrumentations still export to Embrace, but the SDK's tracer provider, logger provider, propagator and context manager are not global: spans that find their parent through the active context start their own traces, such as the child spans of the document load span, and the global `diag` drops the SDK's messages. Upgrade the other OpenTelemetry packages in the app to 3.x. When the SDK cannot register its global `TracerProvider` or `LoggerProvider` for another reason, such as a provider that is already registered, it logs a warning through `diag`.
- `@opentelemetry/api` 1.10 makes `AttributeValue` an alias of `AnyValue`, which is `unknown`. The `attributes` option of `log.message()` and `log.logException()` now accepts objects, mixed-type arrays, `Uint8Array` and `null` without a type error. The SDK converts every value of this option to a string with `toString()`: an object becomes `'[object Object]'`, an array or `Uint8Array` becomes its elements separated by commas, and `null` becomes an empty string.
- Span attributes keep object, mixed-type array, `Uint8Array` and `null` values and export them as nested OTLP values. With 2.x, the span dropped these values. Log records that you emit through `logs.getLogger()` kept them with 2.x too. Span event attributes still accept only strings, numbers, booleans and arrays of one of these types.
- The SDK APIs (`trace`, `log`) and instrumentations always use the SDK's own tracer and logger providers. When another `TracerProvider` or `LoggerProvider` is already registered globally, their spans and logs now go to Embrace instead of to that provider; only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` reach it.
- An attribute whose value is `undefined` is dropped from log records that you emit through `logs.getLogger()` and from attributes that the SDK sets. With 2.x, the log record kept it and the SDK exported it with an empty value, for example `app.surface.name` on the web vital logs of a page without a route. The `attributes` option of `log.message()` and `log.logException()` still exports `undefined` as an empty string.
- Attribute scrubbing, both the default scrubbers and your `attributeScrubbers`, only changes an attribute whose value is a string. The SDK does not scrub an object or array value, or the strings inside it.
- OpenTelemetry JS 3 calls `Object.hasOwn`, so the SDK needs Chrome and Edge 93 and Samsung Internet 17 or later, from npm and from the CDN. On older browsers, it sends nothing.
- Installs need Node.js 22.15 or later. On earlier versions, npm reports `EBADENGINE`, installs fail when `engine-strict` is set, and Yarn 1 fails them by default.
- The OpenTelemetry packages select their browser code with `#platform` subpath imports, so your bundler must support the `imports` and `exports` fields of `package.json`. This needs webpack 5.54 or later, Jest 29.4 or later, and Metro 0.81.3 or later. Parcel needs [package exports enabled](https://parceljs.org/features/dependency-resolution/#enabling-package-exports).

### Instrumentations follow the OpenTelemetry browser lifecycle

The `instrumentations` option of `initSDK` uses the `Instrumentation` interface from `@opentelemetry/browser-api` instead of the one from `@opentelemetry/instrumentation`:

- Build a custom instrumentation by extending `InstrumentationBase` from [`@opentelemetry/browser-api`](https://www.npmjs.com/package/@opentelemetry/browser-api). `initSDK` calls `enable()` on each one with its tracer provider, logger provider and propagator: the `propagator` option, or the SDK's W3C trace context propagator when Network Span Forwarding is on.
- `initSDK` skips an instrumentation built on `@opentelemetry/instrumentation` and logs an error, and the option type rejects one. It does not change the instrumentation, which enables itself when constructed and reports through the global providers. Use its OpenTelemetry Browser equivalent from `@opentelemetry/browser-instrumentation` where one exists, or register it yourself with `registerInstrumentations` from `@opentelemetry/instrumentation` after `initSDK`. It reaches the SDK through the global providers, so this needs `registerGlobally: true`. An instrumentation built on any copy of `@opentelemetry/browser-api` works, including one bundled separately from the CDN script.
- Under `registerGlobally: false`, the document load span continues the trace of a `<meta name="traceparent">` tag through the `propagator` option. Without it, it uses the global propagator, as it did with 2.x.
- When the `rootNode` of `defaultInstrumentationConfig['empty-root']` is null, the SDK logs an error through `diag` instead of a warning.
- When the browser does not support navigation entries, the document load instrumentation stays off and logs a debug message through `diag`, instead of logging a warning. When it supports them but cannot create the navigation observer, it logs an error instead of a warning and stays off until a later `enable()` succeeds.

### Fetch and XHR spans come from OpenTelemetry Browser

The SDK records fetch and XHR spans with `FetchInstrumentation` and `XhrInstrumentation` from [`@opentelemetry/browser-instrumentation`](https://www.npmjs.com/package/@opentelemetry/browser-instrumentation) instead of `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request`. It no longer depends on those two packages or on `@opentelemetry/instrumentation`, so add them to your own dependencies if your app imports them. The `defaultInstrumentationConfig` keys stay `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'`.

- The spans have the instrumentation scope `@opentelemetry/browser-instrumentation/fetch` or `@opentelemetry/browser-instrumentation/xhr`, with the installed version of `@opentelemetry/browser-instrumentation` (`0.13.1` at this release), instead of `@opentelemetry/instrumentation-fetch` or `@opentelemetry/instrumentation-xml-http-request` `0.223.0`. Update queries and filters that match on the scope name or version.
- The `clearTimingResources`, `ignoreNetworkEvents` and `semconvStabilityOptIn` options are removed from both entries, and `sanitizeUrl` is not accepted: the SDK replaces the credentials and the sensitive query parameter values that the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) list, such as `X-Amz-Signature`, with `REDACTED` in `url.full`, even when the default attribute scrubbers are off. The XHR entry accepts `requestHook`. `propagateTraceHeaderCorsUrls` still accepts a single string or RegExp as well as a list.
- The spans carry no events: the `fetchStart` to `responseEnd` resource timing events and the XHR `open`, `send`, `loaded`, `error`, `abort` and `timeout` events are gone, and so is the `CORS Preflight` child span. Spans that Network Span Forwarding sends no longer carry the per-phase timing attributes.
- A fetch that gets no response, such as a network error, `AbortSignal.timeout()` or `abort(reason)` with a reason not named `AbortError`, has no `http.response.status_code`, span status `ERROR` and `error.type` set to the error's name, such as `TypeError` or `TimeoutError`. With 2.x it had `http.response.status_code` `0`, status `UNSET` and no `error.type`. A fetch aborted with `AbortController.abort()` keeps status `UNSET` without `error.type`. An XHR that ends with the `error` or `timeout` event has `error.type` `Error` or `TimeoutError` instead of `error` or `timeout`, and no status message.
- A fetch or XHR request that ends without a response reaches Embrace as a network request even though its span has no `http.response.status_code`. With 2.x, only a span with a numeric status code did, so XHR failures arrived as plain spans. `error.type` on a network span is cut to 64 characters.
- When reading a response body fails, or a fetch is aborted while its body streams, the span keeps the response's status code instead of `0`. A failed read also sets status `ERROR` and `error.type` `TypeError`.
- `emb.w3c_traceparent` is set only when the `traceparent` header is sent, so Network Span Forwarding covers a cross-origin request only when its URL matches `propagateTraceHeaderCorsUrls`. With 2.x the SDK also recorded it on cross-origin requests whose header was never sent.
- Under `registerGlobally: false`, fetch and XHR inject the headers of the `propagator` option; with 2.x they used the global propagator only.
- An XHR span starts at `send()` instead of `open()`, in the context active at `send()`. The XHR `applyCustomAttributesOnSpan` hook runs after the status code, span status and `error.type` are set, so the values it sets win.
- `server.address` and `server.port` come from the request URL; with 2.x a redirected fetch reported the final URL's.
- Fetch and XHR spans end when the request settles, without the 300 ms wait for the resource timing entry. A fetch or XHR made while tracing is suppressed with `suppressTracing` from `@opentelemetry/core` produces no span.
- `measureRequestSize`: for a body of 0 bytes, fetch records `http.request.body.size` as `0` instead of leaving it out, and XHR leaves it out instead of recording `0`. XHR measures a `Document` body as the length of its own serialization instead of the page's document.

### `diagLogger` is the global `diag` logger

`initSDK` installs the `diagLogger` option as the global `diag` logger in place of its console logger, so it also receives the diagnostics of the instrumentations and the OpenTelemetry components:

- `logLevel` applies to `diagLogger`. With the default `DiagLogLevel.ERROR`, it no longer receives warnings or lower levels.
- A call from a component logger passes the component's namespace first, so the SDK's own messages arrive as `('embrace-sdk', message)`.
- A logger from `diag.createComponentLogger` writes back to the global `diag`, so it cannot be the `diagLogger`. Passed as the `diagLogger`, the messages it would loop back go to the console.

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
