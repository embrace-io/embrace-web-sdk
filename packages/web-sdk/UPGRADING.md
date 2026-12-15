# Upgrading

## 2.x to 3.0

The sections before [Other behavior changes](#other-behavior-changes) list what an integration has to change.

### TL;DR for CDN apps

A TypeScript project gets a compile error for every removed or renamed option below. A CDN app (`window.EmbraceWebSdk`) gets none: `initSDK` ignores an option it does not know, and only the cases marked as logged report an error through `diag`, which reaches the console at the default `logLevel`.

- `defaultInstrumentationConfig.omit`: logged and ignored, so every instrumentation the set names is on again, and a set that named both fetch and XHR no longer turns Network Span Forwarding off. `omit: new Set(['web-vital', '@opentelemetry/instrumentation-fetch'])` becomes `'web-vital': { enabled: false }, fetch: { enabled: false }`.
- The `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` entries: logged and ignored. Fetch and XHR spans are still recorded with defaults plus `network.ignoreUrls`; the entry's `ignoreUrls`, `propagateTraceHeaderCorsUrls`, `applyCustomAttributesOnSpan` and `requestHook` do not apply, so a request to another origin listed only there gets no `traceparent` header and Network Span Forwarding skips it. Move the options to the `fetch` and `xhr` entries.
- `diag`, `perf`, `limitManager`, `pageManager`, `listeners`, `urlDocument`, `trackingLevel`, `navigationHost` and `signalBuffer` on any entry, and `clearTimingResources` and `ignoreNetworkEvents` on `fetch` and `xhr`: ignored silently. The instrumentations log through the global `diag`, get the SDK's managers from `initSDK` and do not clear the resource timing buffer, and the SDK adds the resource timing events even with `ignoreNetworkEvents: true`.
- An instrumentation from `@opentelemetry/instrumentation` in `instrumentations`: logged and skipped, left as it is. One that patched `fetch` or `XMLHttpRequest` records network spans next to the SDK's own, so remove it.
- `session.getSessionId()`, `getSessionStartTime()`, `endSessionSpan()`, `getSessionSpan()`, `getPreviousSessionId()`, `startSessionSpan()`, `currentSessionAsReadableSpan()`, `addSessionStartedListener()` and `addSessionEndedListener()`: a call throws `TypeError: ... is not a function`. Use the replacements in [Removed `session` methods](#removed-session-methods); the last four have none.
- Browsers below the floor in [Requirements](#requirements) (Chrome and Edge 93, Firefox 92, Safari 15.4, Samsung Internet 17): the CDN bundle has no build step to lower it. Below Chrome 85, Firefox 79 or Safari 14.1 the script does not parse and `window.EmbraceWebSdk` is undefined; on Chrome and Edge 85 to 92, `initSDK` returns normally and every attribute write throws `TypeError: Object.hasOwn is not a function` into your code.

### Requirements

- The package is ESM only. Load it with `import` or a bundler; from a CommonJS file, use dynamic `import()`. `require('@embrace-io/web-sdk')` fails with `ERR_REQUIRE_ESM` on Node versions that cannot `require()` ES modules, and is unsupported where it loads. TypeScript projects need `moduleResolution` set to `bundler`, `node16` or `nodenext` to resolve the package's types.
- The SDK supports browsers with [Baseline Widely available](https://web.dev/baseline) features, from npm and from the CDN: Chrome, Edge, Firefox and Safari versions released in roughly the 30 months before the SDK release. 2.x gave no minimum and its CDN bundle targeted ES6, so an older browser that ran 2.x may not run 3.0.
- The CDN bundle (`embrace-web-sdk.js`) is built for ES2022 instead of ES6.
- Installs need Node.js 22.15 or later. On earlier versions, npm reports `EBADENGINE`, installs fail when `engine-strict` is set, and Yarn 1 fails them by default.
- Your bundler and test runner must support the `imports` and `exports` fields of `package.json`: webpack 5.54, Jest 29.4 and Metro 0.81.3 or later. The OpenTelemetry packages select their browser code with `#platform` subpath imports, and `@embrace-io/web-sdk` and `@opentelemetry/browser-api` have no `main` or `module` field. Metro before 0.82 needs `resolver.unstable_enablePackageExports` set to `true`, and Parcel needs [package exports enabled](https://parceljs.org/features/dependency-resolution/#enabling-package-exports).
- Jest does not transform `node_modules` by default, so add `@embrace-io/web-sdk` and `@opentelemetry/browser-api` as exceptions to `transformIgnorePatterns`, or run Jest with [ECMAScript module support](https://jestjs.io/docs/ecmascript-modules).

### OpenTelemetry JS 3

The SDK depends on OpenTelemetry JS 3.x (`@opentelemetry/api` 1.10, the 3.1 SDK packages and the 0.301 experimental packages). See the [OpenTelemetry JS 3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md) for the upstream changes.

- Upgrade the other OpenTelemetry packages in your app to OpenTelemetry JS 3.x. Span and log processors, exporters and resources that you pass to `initSDK` must be built on it, such as those from `@opentelemetry/sdk-trace`, `@opentelemetry/sdk-logs`, `@opentelemetry/resources`, `@opentelemetry/exporter-trace-otlp-http` and `@opentelemetry/exporter-logs-otlp-http`. When `@opentelemetry/api` 1.9 or earlier registers anything before `initSDK`, the SDK's providers, propagator and context manager are not global; see [OpenTelemetry JS 2.x in the same app](#opentelemetry-js-2x-in-the-same-app).
- `@opentelemetry/api-logs` is removed. Import `logs`, `SeverityNumber` and the other Logs API types from `@opentelemetry/api`, with `Attributes` replacing `LogAttributes` and `AnyValueMap`, and `AnyValue` replacing `LogBody`. A logger from `@opentelemetry/api-logs` does not reach Embrace.
- In `@opentelemetry/sdk-logs`, use `ReadWriteLogRecord` instead of `SdkLogRecord`, and `LoggerProviderOptions` instead of `LoggerProviderConfig`.

### Fetch and XHR spans come from OpenTelemetry Browser

The SDK records fetch and XHR spans with `FetchInstrumentation` and `XhrInstrumentation` from [`@opentelemetry/browser-instrumentation`](https://www.npmjs.com/package/@opentelemetry/browser-instrumentation) instead of `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request`. It no longer depends on those two packages or on `@opentelemetry/instrumentation`, so add them to your own dependencies if your app imports them. Their `defaultInstrumentationConfig` entries are `fetch` and `xhr` instead of `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'`.

- The spans have the instrumentation scope name `@opentelemetry/browser-instrumentation/fetch` or `@opentelemetry/browser-instrumentation/xhr` and the version of `@opentelemetry/browser-instrumentation` (`0.15.0` at this release), instead of `@opentelemetry/instrumentation-fetch` or `@opentelemetry/instrumentation-xml-http-request` with a `0.2xx` version (`0.223.x` on 2.30.1 to 2.33). Update queries and filters that match on the scope name or version.
- The `clearTimingResources` and `ignoreNetworkEvents` options are removed from both entries, both entries accept `sanitizeUrl`, and the XHR entry accepts `requestHook`. The option types of both entries take only a list for `propagateTraceHeaderCorsUrls` and `ignoreUrls`; a single string or RegExp from JavaScript still works.
- The SDK adds the `fetchStart` to `responseEnd` resource timing events to each fetch and XHR span, so Network Span Forwarding still sends per-phase timings. A fetch that Chromium aborts or times out also gets `fetchStart` and `responseEnd` events, which 2.x did not add. The SDK finds the request's resource timing entry by `url.full`, so a span whose `url.full` a `sanitizeUrl` function changed gets no events. When the browser records the entry after the span ends, as Chromium does for a fetch with an empty body and every browser can once its resource timing buffer is full, the SDK adds the events when the entry arrives, up to 1 s later: an exporter of your own that exports each span as it ends receives the span without them, and so does the SDK's own export when a session part ends in between. The XHR `open`, `send`, `loaded`, `error`, `abort` and `timeout` events and the `CORS Preflight` child span are gone.
- A fetch that gets no response, such as a network error or `AbortSignal.timeout()`, has no `http.response.status_code`, span status `ERROR` and `error.type` set to the error's name, such as `TypeError` or `TimeoutError`. With 2.x it had `http.response.status_code` `0`, status `UNSET` and no `error.type`. It still reaches Embrace as a network request. A fetch aborted with `AbortController.abort()` keeps status `UNSET` and has no `error.type`. A fetch whose response body fails to read keeps the response's status code and gets status `ERROR` and `error.type` from the error's name, unless the read failed because the request was aborted, in which case it stays `UNSET`; with 2.x it had `http.response.status_code` `0`.
- An XHR that ends with the `error` or `timeout` event has `error.type` `Error` or `TimeoutError` instead of `error` or `timeout`, no status message, and still no `http.response.status_code`. An XHR ended by `abort()` keeps status `UNSET` and has no `error.type` or `http.response.status_code`. All three now reach Embrace as network requests; with 2.x they arrived as plain spans named after the HTTP method, such as `GET`.
- Any span with `http.request.method` and an absolute `url.full` reaches Embrace as a network request, including a span your code creates. With 2.x it also needed a numeric `http.response.status_code`, so one that ended without a status arrived as a plain span.
- Fetch spans set `server.address` and `server.port` from the request URL when they start. With 2.x they came from the response URL when the span ended, so a redirected request named the final host.
- The instrumentations do not redact `url.full` themselves, as with 2.x. The SDK's default attribute scrubbers redact credentials and the `AWSAccessKeyId`, `Signature`, `sig`, `X-Goog-Signature`, `X-Amz-Signature`, `X-Amz-Credential` and `X-Amz-Security-Token` query values, which the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) list; 2.x did not redact the three `X-Amz-*` values. With `enableDefaultAttributeScrubbing: false`, pass a `sanitizeUrl` function in both entries or an `attributeScrubbers` entry for `url.full`.
- The fetch and XHR instrumentations inject the headers of the `propagator` option under both `registerGlobally` settings. With 2.x they used the global propagator only.
- With Network Span Forwarding on, the fetch and XHR instrumentations inject only the SDK's W3C trace context propagator: a request carries `traceparent`, and `tracestate` when the context has one, and gets `emb.w3c_traceparent`. With 2.x, a global propagator your app registered before `initSDK`, such as a B3 or `baggage` one, kept the SDK's from registering, so requests carried that propagator's headers and Network Span Forwarding forwarded none of them. To keep sending those headers, pass that propagator as the `propagator` option, which turns Network Span Forwarding off.
- With Network Span Forwarding on, a request to another origin that is not in `propagateTraceHeaderCorsUrls` has no `emb.w3c_traceparent`, because no `traceparent` header is sent for it, and Network Span Forwarding skips it. With 2.x the attribute held a traceparent that was never sent, so the forwarded span had no server side. To forward such a request, add its URL to `propagateTraceHeaderCorsUrls`; the server must allow the `traceparent` header in CORS.
- An XHR span starts at `send()` instead of `open()`, in the context active at `send()`.
- A request whose method is not a known HTTP method has `http.request.method` `_OTHER`, as with 2.x, and the span name `HTTP` instead of `_OTHER`. List extra methods in the `knownMethods` option of both entries to record them by name.
- `applyCustomAttributesOnSpan` in both entries runs after the instrumentation sets `http.response.status_code`, `error.type` and the span status, so a value it sets for any of them is kept. With 2.x the instrumentation set them after the hook.
- A span ends, and reaches the span processors, as soon as the request settles, instead of 300 ms later after the resource timing lookup. End timestamps are unchanged, and a fetch span still ends only after the response body is read. A request that settles shortly before its session part ends, when the page is hidden or loses focus, is sent with that session part, including the last export before the page unloads. With 2.x it was lost when the page unloaded, and otherwise sent with the next session part, which can belong to a new user session.

### Exported telemetry

- The SDK APIs (`trace`, `log`) and the instrumentations that `initSDK` enables always use the SDK's own tracer and logger providers. With 2.x under `registerGlobally: true`, they used the global providers, so when another `TracerProvider` or `LoggerProvider` was already registered, their telemetry went there. To keep sending it there too, pass that provider's processors in the `spanProcessors` and `logProcessors` options. Only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` reach the global provider.
- Span attributes keep plain object, mixed-type array, `Uint8Array` and `null` values, which 2.x dropped, and export them as OTLP `kvlistValue`, `arrayValue`, `bytesValue` and empty values. Attribute scrubbing (the default scrubbers and `attributeScrubbers`) changes only string values, as with 2.x, so strings inside an object or array value are exported unscrubbed. Set values that need scrubbing as string attributes.
- An XHR that fails with a network error, times out or is aborted reaches Embrace as a network request and counts against the network request limit, still without `http.response.status_code`. With 2.x it arrived as a plain span named after the HTTP method, such as `GET`, and counted against the span limit.
- Any span with `http.request.method` and an absolute `url.full` reaches Embrace as a network request, including a span your code creates. With 2.x it also needed a numeric `http.response.status_code`.

### Custom instrumentations

The `instrumentations` option of `initSDK` uses the `Instrumentation` interface from `@opentelemetry/browser-api` instead of the one from `@opentelemetry/instrumentation`:

- Build a custom instrumentation by extending `InstrumentationBase` from [`@opentelemetry/browser-api`](https://www.npmjs.com/package/@opentelemetry/browser-api). `initSDK` calls `enable()` on each one with its tracer provider, logger provider and a propagator: the `propagator` option when you set it, or the SDK's W3C trace context propagator when Network Span Forwarding is on. Otherwise, the instrumentation uses the global propagator.
- `initSDK` skips an instrumentation built on `@opentelemetry/instrumentation` and logs an error, and the option type rejects one. Remove it from `instrumentations`, and use its OpenTelemetry Browser equivalent from `@opentelemetry/browser-instrumentation` where one exists. To keep using it, create it yourself outside `instrumentations`: it turns itself on and sends its spans to the SDK when `registerGlobally` is `true`. If your app has its own copy of `@opentelemetry/api`, as it always does with the CDN build, create the instrumentation after calling `initSDK`. Created before, it records nothing. With 2.x, `initSDK` enabled one constructed with `enabled: false`; enable it yourself with `registerInstrumentations` from `@opentelemetry/instrumentation` after `initSDK`.

### `diagLogger` and `logLevel`

`initSDK` installs the `diagLogger` option as the global `diag` logger in place of its console logger, so it also receives the diagnostics of the instrumentations and the OpenTelemetry components. `logLevel` applies to it: with the default `DiagLogLevel.ERROR`, it receives only errors. Component loggers pass their namespace first, so the SDK's own messages arrive as `('embrace-sdk', message)`. A logger from `diag.createComponentLogger` cannot be the `diagLogger`, because it writes back to the global `diag`; passed as one, it sends its messages to the console.

### Removed `defaultInstrumentationConfig` fields

- `diag` is removed from every entry that configures an Embrace instrumentation, such as `document-load` and `web-vital`. Instrumentations log through the global `diag` channel, so set the verbosity with the `logLevel` option of `initSDK`. To send them to your own logger, pass it as the `diagLogger` option of `initSDK`.
- The SDK passes its own managers to its instrumentations, so the entries no longer accept them:
  - `perf` is removed from the `click`, `document-load`, `empty-root`, `soft-navigation-performance`, `user-timing` and `web-vital` entries.
  - `limitManager` is removed from the `soft-navigation-performance` and `user-timing` entries.
  - `pageManager` is removed from the `navigation` and `web-vital` entries.
- `listeners`, `urlDocument` and `trackingLevel` (which did nothing) are removed from the `web-vital` entry.
- `navigationHost` and `signalBuffer` are removed from the `soft-navigation-performance` entry. The instrumentation reads the Navigation API from `window` and gets the SDK's correlation buffer from `initSDK`.
- `omit` is removed. Every instrumentation entry accepts `enabled: false` instead, so `omit: new Set(['web-vital', '@opentelemetry/instrumentation-fetch'])` becomes `'web-vital': { enabled: false }, fetch: { enabled: false }`. `omit` and the `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` keys are typed `never`, so TypeScript reports them, and `initSDK` logs an error through `diag` for each one it finds and ignores it. The `exception`, `rage-click`, `max-scroll-depth`, `first-interaction`, `loaf`, `element-timing`, `soft-navigation-performance`, `server-timing` and `dom-state` entries accept only `enabled`, because these instrumentations have no other options left.
- `navigation` accepts `enabled: false` too; with 2.x it could not be turned off. `empty-root` is set up like every other default instrumentation: without `rootNode` it stays off and says so at debug level, instead of needing its entry to exist.

### Removed `createReactRouterNavigationInstrumentation`

`createReactRouterNavigationInstrumentation()` is removed from `@embrace-io/web-sdk/react-instrumentation`. From 2.24.0 it was deprecated and did nothing, because the SDK captures soft navigations by default. Remove it from the `instrumentations` option of `initSDK`. If you passed it `shouldCleanupPathOptionsFromRouteName`, set that option in `defaultInstrumentationConfig.navigation` instead. For templated route names, use `withEmbraceRouting`, `withEmbraceRoutingLegacy` or `listenToRouterChanges`, as described in [REACT.md](./REACT.md).

### Renamed and removed resource fetch attributes

The document fetch and resource fetch spans use the [client-side semantic conventions](https://github.com/open-telemetry/semantic-conventions-client-side/blob/main/docs/attributes/browser.md) names for six attributes. The values do not change.

| Removed                               | Replacement                                      |
| ------------------------------------- | ------------------------------------------------ |
| `http.request.initiator_type`         | `browser.resource_timing.initiator_type`         |
| `http.response.size`                  | `browser.resource_timing.transfer_size`          |
| `http.response.body.size`             | `browser.resource_timing.encoded_body_size`      |
| `http.response.decoded_body_size`     | `browser.resource_timing.decoded_body_size`      |
| `http.request.render_blocking_status` | `browser.resource_timing.render_blocking_status` |
| `http.response.delivery_type`         | `browser.resource_timing.delivery_type`          |

The spans no longer set `http.response_content_length` and `http.response_content_length_uncompressed`. Read `browser.resource_timing.encoded_body_size` and `browser.resource_timing.decoded_body_size` instead, which carry the same values. 2.x set `http.response_content_length_uncompressed` only when it differed from `http.response_content_length`, while `browser.resource_timing.decoded_body_size` is always set.

### Removed `session` methods

The deprecated `session` methods from 2.21.0 are removed. Methods with a replacement:

| Removed                          | Replacement                          |
| -------------------------------- | ------------------------------------ |
| `session.getSessionId()`         | `session.getUserSessionId()`         |
| `session.getSessionStartTime()`  | `session.getUserSessionStartTime()`  |
| `session.endSessionSpan()`       | `session.endUserSession()`           |
| `session.getSessionSpan()`       | `session.getSessionPartSpan()`       |
| `session.getPreviousSessionId()` | `session.getPreviousUserSessionId()` |

`session.startSessionSpan()`, `session.currentSessionAsReadableSpan()`, `session.addSessionStartedListener()` and `session.addSessionEndedListener()` did nothing from 2.21.0 and have no replacement.

### Other behavior changes

#### Attributes

- Log records that you emit through `logs.getLogger()` kept object, mixed-type array, `Uint8Array` and `null` values with 2.x too. Spans and log records drop an attribute whose value is or contains an object other than a plain object, array or `Uint8Array`, such as a `Date`.
- Span event attributes still accept only strings, numbers, booleans and arrays of one of these types. They drop a `null` or `undefined` value, which 2.x kept and exported with an empty value.
- `@opentelemetry/api` 1.10 makes `AttributeValue` an alias of `AnyValue` (`unknown`), so the `attributes` option of `log.message()` and `log.logException()` accepts objects, mixed-type arrays, `Uint8Array` and `null` without a type error. The SDK converts each value to a string with `toString()`: an object becomes `'[object Object]'`, an array or `Uint8Array` becomes its elements separated by commas, and `null` becomes an empty string.
- An attribute whose value is `undefined` is dropped from log records that you emit through `logs.getLogger()` and from attributes that the SDK sets. With 2.x, the log record kept it and the SDK exported it with an empty value, for example `app.surface.name` on the web vital logs of a page without a route. The `attributes` option of `log.message()` and `log.logException()` still exports `undefined` as an empty string.

#### Diagnostics

- On a browser that does not support navigation entries, the document load instrumentation stays off and logs a debug message through `diag`. When the browser supports them but the instrumentation cannot create its observer, it logs an error and stays off. With 2.x, both cases logged a warning.
- When the `rootNode` of `defaultInstrumentationConfig['empty-root']` is null, the SDK logs an error through `diag` instead of a warning.
- When the SDK cannot register its global `TracerProvider` or `LoggerProvider`, such as when another provider is already registered, it logs a warning through `diag`.
- `initSDK` logs an error through `diag` for `defaultInstrumentationConfig.omit` and the `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` entries, which it ignores.

#### Instrumentations

- `initSDK` recognizes an `@opentelemetry/instrumentation` instrumentation by its `setTracerProvider()` method.
- `initSDK` enables an instrumentation built on any copy of `@opentelemetry/browser-api`, including one bundled separately from the CDN script. It skips an entry that is not an object with an `enable()` method, and logs an error with the reason `not an instrumentation`.
- Under `registerGlobally: false`, the document load instrumentation reads a `<meta name="traceparent">` tag with the `propagator` option. Without it, it uses the global propagator, as with 2.x. The document load span continues that trace only when your app registers a global context manager, because the SDK registers its own only under `registerGlobally: true`.

#### OpenTelemetry JS 2.x in the same app

If your app also loads OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9 or earlier), both API copies share one global object. The first copy to register something on it (a `diag` logger, tracer provider, meter provider, propagator or context manager, or the SDK's logger provider) creates it with its own version, and every registration from the other copy fails. OpenTelemetry JS 2.x registers its logger provider through `@opentelemetry/api-logs`, on a separate global object that the SDK does not read.

- When the 2.x copy registers first, the SDK APIs and instrumentations still export to Embrace, but the SDK's tracer provider, logger provider, propagator and context manager are not global. Spans that find their parent through the active context start their own traces: the document load span does not continue the trace of a `<meta name="traceparent">` tag, and the document fetch span is not a child of the document load span. The global `diag` drops the SDK's messages.
- `initSDK` registers its `diag` logger under both `registerGlobally` settings, so when `initSDK` runs first, every registration from the 2.x copy fails, such as its tracer provider, propagator and context manager. The 2.x copy still reads the globals that the SDK registers, such as the SDK's tracer provider under `registerGlobally: true`.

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
