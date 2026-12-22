# Upgrading

## 2.x to 3.0

The sections before [Other behavior changes](#other-behavior-changes) list what an integration has to change.

### TL;DR for CDN apps

A TypeScript project gets a compile error for every removed or renamed option below. A CDN app (`window.EmbraceWebSdk`) gets none: `initSDK` ignores an option it does not know, and only the cases marked as logged report an error through `diag`, which reaches the console at the default `logLevel`.

- `defaultInstrumentationConfig.omit`: logged and ignored, so every instrumentation the set names is on again, and a set that named both fetch and XHR no longer turns Network Span Forwarding off. `omit: new Set(['web-vital', '@opentelemetry/instrumentation-fetch'])` becomes `'web-vital': { enabled: false }, fetch: { enabled: false }`.
- The `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` entries: logged and ignored. Fetch and XHR spans are still recorded, with the instrumentations' defaults, so options set there, such as `ignoreUrls`, `propagateTraceHeaderCorsUrls` and `applyCustomAttributesOnSpan`, do not apply: a request listed only in that `ignoreUrls` is recorded, and a request to another origin listed only in that `propagateTraceHeaderCorsUrls` is sent without the `traceparent` header. Move the options to the `fetch` and `xhr` entries.
- `defaultInstrumentationConfig.network`: logged and ignored, so fetch and XHR spans are recorded for its URLs. When those are your exporters' URLs, each export then creates a span that is exported in turn. Add them to the `ignoreUrls` of both the `fetch` and `xhr` entries. An entry's `ignoreUrls` must be an array of strings and RegExps: any other value except `null`, or any other item, makes `initSDK` log an error and return `false`.
- `diag`, `perf`, `limitManager`, `pageManager`, `listeners`, `urlDocument`, `trackingLevel`, `navigationHost` and `signalBuffer` on any entry: ignored silently. The instrumentations log through the global `diag` and get the SDK's managers from `initSDK`.
- An instrumentation from `@opentelemetry/instrumentation` in `instrumentations`: logged and skipped, left as it is. One constructed with `enabled: false` stays off. One constructed enabled is built before `initSDK` with its own copy of `@opentelemetry/api`, so if it patches `fetch` or `XMLHttpRequest` it still wraps them but records nothing. Remove it.
- `session.getSessionId()`, `getSessionStartTime()`, `endSessionSpan()`, `getSessionSpan()`, `getPreviousSessionId()`, `startSessionSpan()`, `currentSessionAsReadableSpan()`, `addSessionStartedListener()` and `addSessionEndedListener()`: a call throws `TypeError: ... is not a function`. Use the replacements in [Removed `session` methods](#removed-session-methods); the last four have none.
- Browsers below the floor in [Requirements](#requirements): the CDN bundle has no build step to lower it. A browser that cannot parse the ES2022 bundle leaves `window.EmbraceWebSdk` undefined, so call `window.EmbraceWebSdk?.initSDK`. On one that parses it but lacks a newer API the SDK calls, such as `Object.hasOwn`, `initSDK` returns normally and SDK calls can throw `TypeError` into your code.

### Requirements

- The package is ESM only. Load it with `import` or a bundler; from a CommonJS file, use dynamic `import()`. `require('@embrace-io/web-sdk')` fails with `ERR_REQUIRE_ESM` on Node versions that cannot `require()` ES modules, and is unsupported where it loads. TypeScript projects need `moduleResolution` set to `bundler`, `node16` or `nodenext` to resolve the package's types.
- The SDK supports browsers with [Baseline Widely available](https://web.dev/baseline) features, from npm and from the CDN: Chrome, Edge, Firefox and Safari versions released in roughly the 30 months before the SDK release. 2.x gave no minimum and its CDN bundle targeted ES6, so an older browser that ran 2.x may not run 3.0.
- The CDN bundle (`embrace-web-sdk.js`) is built for ES2022 instead of ES6.
- Installs need Node.js 22.15 or later. On earlier versions, npm reports `EBADENGINE`, installs fail when `engine-strict` is set, and Yarn 1 fails them by default.
- Your bundler and test runner must support the `imports` and `exports` fields of `package.json`: webpack 5.54, Jest 29.4 and Metro 0.81.3 or later. The OpenTelemetry packages select their browser code with `#platform` subpath imports, and `@embrace-io/web-sdk` and `@opentelemetry/browser-api` have no `main` or `module` field. Metro before 0.82 needs `resolver.unstable_enablePackageExports` set to `true`, and Parcel needs [package exports enabled](https://parceljs.org/features/dependency-resolution/#enabling-package-exports).
- Jest does not transform `node_modules` by default, so add `@embrace-io/web-sdk` and `@opentelemetry/browser-api` as exceptions to `transformIgnorePatterns`, or run Jest with [ECMAScript module support](https://jestjs.io/docs/ecmascript-modules).

### OpenTelemetry JS 3

The SDK depends on OpenTelemetry JS 3.x (`@opentelemetry/api` 1.10, the 3.1 SDK packages and the 0.302 experimental packages). See the [OpenTelemetry JS 3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md) for the upstream changes.

- Upgrade the other OpenTelemetry packages in your app to OpenTelemetry JS 3.x. Span and log processors, exporters and resources that you pass to `initSDK` must be built on it, such as those from `@opentelemetry/sdk-trace`, `@opentelemetry/sdk-logs`, `@opentelemetry/resources`, `@opentelemetry/exporter-trace-otlp-http` and `@opentelemetry/exporter-logs-otlp-http`. When `@opentelemetry/api` 1.9 or earlier registers anything before `initSDK`, the SDK's providers, propagator and context manager are not global; see [OpenTelemetry JS 2.x in the same app](#opentelemetry-js-2x-in-the-same-app).
- `@opentelemetry/api-logs` is removed. Import `logs`, `SeverityNumber` and the other Logs API types from `@opentelemetry/api`, with `Attributes` replacing `LogAttributes` and `AnyValueMap`, and `AnyValue` replacing `LogBody`. A logger from `@opentelemetry/api-logs` does not reach Embrace.
- In `@opentelemetry/sdk-logs`, use `ReadWriteLogRecord` instead of `SdkLogRecord`, and `LoggerProviderOptions` instead of `LoggerProviderConfig`.

### Exported telemetry

- The spans of `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` have a `0.302.x` instrumentation scope version instead of `0.2xx`, such as `0.223.0`. Update queries and filters that match on it.
- The SDK APIs (`trace`, `log`) and the instrumentations that `initSDK` enables always use the SDK's own tracer and logger providers. With 2.x under `registerGlobally: true`, they used the global providers, so when another `TracerProvider` or `LoggerProvider` was already registered, their telemetry went there. To keep sending it there too, pass that provider's processors in the `spanProcessors` and `logProcessors` options. Only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` reach the global provider.
- Span attributes keep plain object, mixed-type array, `Uint8Array` and `null` values, which 2.x dropped, and export them as OTLP `kvlistValue`, `arrayValue`, `bytesValue` and empty values. Attribute scrubbing (the default scrubbers and `attributeScrubbers`) changes only string values, as with 2.x, so strings inside an object or array value are exported unscrubbed. Set values that need scrubbing as string attributes.
- A span ended with `fail()` has status `ERROR`, with or without a `code`. With 2.x it kept status `UNSET` and only `emb.error_code` marked it as failed. A status of `OK` set before `fail()` is kept, as OpenTelemetry treats it as final.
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
  - `perf` is removed from the `click`, `document-load`, `dom-state`, `element-timing`, `empty-root`, `exception`, `first-interaction`, `loaf`, `max-scroll-depth`, `rage-click`, `server-timing`, `soft-navigation-performance`, `user-timing` and `web-vital` entries.
  - `limitManager` is removed from the `element-timing`, `server-timing`, `soft-navigation-performance` and `user-timing` entries.
  - `pageManager` is removed from the `navigation` and `web-vital` entries.
- `listeners`, `urlDocument` and `trackingLevel` are removed from the `web-vital` entry. `trackingLevel` did nothing.
- `navigationHost` and `signalBuffer` are removed from the `soft-navigation-performance` entry, so it accepts only `enabled`. The instrumentation reads the Navigation API from `window` and gets the SDK's correlation buffer from `initSDK`.
- The `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` entries are renamed `fetch` and `xhr`, with the same options. The package-name keys are typed `never`, and `initSDK` logs an error through `diag` when it finds them and ignores them.
- `network` is removed. Add its `ignoreUrls` to the `ignoreUrls` of both the `fetch` and `xhr` entries: `network: { ignoreUrls: [a] }, '@opentelemetry/instrumentation-fetch': { ignoreUrls: [b] }` becomes `fetch: { ignoreUrls: [a, b] }, xhr: { ignoreUrls: [a] }`. An entry's `ignoreUrls` must be an array of strings and RegExps: any other value except `null`, or any other item, makes `initSDK` log an error and return `false`. `network` is typed `never`, and `initSDK` logs an error through `diag` when it finds it and ignores it.
- `omit` is removed. Every instrumentation entry accepts `enabled: false` instead, so `omit: new Set(['web-vital', '@opentelemetry/instrumentation-fetch'])` becomes `'web-vital': { enabled: false }, fetch: { enabled: false }`. `omit` is typed `never`, so TypeScript reports it, and `initSDK` logs an error through `diag` when it finds it and ignores it, so every instrumentation the set names is on. The `exception`, `rage-click`, `max-scroll-depth`, `first-interaction`, `loaf`, `element-timing`, `server-timing` and `dom-state` entries accept only `enabled`.
- `navigation` accepts `enabled: false` too; with 2.x it could not be turned off. `empty-root` still runs only when its entry is set, and the entry needs `rootNode`.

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
- `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` replace the credentials and the sensitive query parameter values that the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) list, such as `X-Amz-Signature`, with `REDACTED` in `url.full`, even when `enableDefaultAttributeScrubbing` is `false`. With 2.x, only their 0.223.2 release did this, which no 2.x CDN bundle includes.
- The SDK's default attribute scrubbers also redact the `X-Amz-Signature`, `X-Amz-Credential` and `X-Amz-Security-Token` query values in every `url.full`, such as on the document load and resource fetch spans, whose URL the fetch and XHR instrumentations do not redact. 2.x did not redact these three there. With `enableDefaultAttributeScrubbing: false`, only the fetch and XHR spans redact them.
- The default attribute scrubbers also redact `browser.url.full`, the page URL on every span and log, `emb.element_timing.url`, the script URLs in the `emb-loaf-scripts` log body and in `emb.web_vital.attribution.loaf_scripts`, and the LCP image `url` in the web vital log body, which 2.x exported unredacted. Script URLs that differ only in a redacted value are counted as one script. They redact credentials only in the URL's authority: with 2.x, a URL with a port and an `@` later on, such as `https://example.com:8443/@jane`, lost its host and path to `REDACTED:REDACTED@`.
- The default attribute scrubbers match query parameter names case-insensitively, also redact `code`, `api_key` and any parameter whose name ends in `token` (such as `access_token`, `id_token` and `csrfToken`), and redact parameters in the fragment, such as `#access_token=`. A redacted value ends at `#`, so the rest of the fragment is kept. Names in `additionalQueryParamsToScrub` match literally: with 2.x they were read as regular expressions, so `user[password]` did not match that name, a pattern such as `session_.*` matched other names, and a name such as `c++` stopped `initSDK` from starting.

- Log records carry `emb.is_visible` and `emb.is_focused`, read when the record is emitted, in place of `emb.is_tab_engaged`, which 2.x set. Session part spans carry the same two attributes, read when the part starts.

#### Diagnostics

- On a browser that does not support navigation entries, the document load instrumentation stays off and logs a debug message through `diag`. When the browser supports them but the instrumentation cannot create its observer, it logs an error and stays off. With 2.x, both cases logged a warning.
- When the `empty-root` entry has no `rootNode`, or it is null, the SDK logs an error through `diag` instead of a warning.
- When the SDK cannot register its global `TracerProvider` or `LoggerProvider`, such as when another provider is already registered, it logs a warning through `diag`.
- `initSDK` logs one error through `diag` that names the removed `defaultInstrumentationConfig` options it finds, `omit`, `network` and the `'@opentelemetry/instrumentation-fetch'` and `'@opentelemetry/instrumentation-xml-http-request'` entries, and ignores them.

#### Instrumentations

- `initSDK` recognizes an `@opentelemetry/instrumentation` instrumentation by its `setTracerProvider()` method.
- `initSDK` enables an instrumentation built on any copy of `@opentelemetry/browser-api`, including one bundled separately from the CDN script. It skips an entry that is not an object with an `enable()` method, and logs an error with the reason `not an instrumentation`.
- The default fetch and XHR instrumentations stay on `@opentelemetry/instrumentation`. `initSDK` gives them its tracer and logger providers under both `registerGlobally` settings, and they use the global propagator.
- Under `registerGlobally: false`, the document load instrumentation reads a `<meta name="traceparent">` tag with the `propagator` option. Without it, it uses the global propagator, as with 2.x. The document load span continues that trace only when your app registers a global context manager, because the SDK registers its own only under `registerGlobally: true`.

#### OpenTelemetry JS 2.x in the same app

If your app also loads OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9 or earlier), both API copies share one global object. The first copy to register something on it (a `diag` logger, tracer provider, meter provider, propagator or context manager, or the SDK's logger provider) creates it with its own version, and every registration from the other copy fails. OpenTelemetry JS 2.x registers its logger provider through `@opentelemetry/api-logs`, on a separate global object that the SDK does not read.

- When the 2.x copy registers first, the SDK APIs and instrumentations still export to Embrace, but the SDK's tracer provider, logger provider, propagator and context manager are not global. Spans that find their parent through the active context start their own traces: the document load span does not continue the trace of a `<meta name="traceparent">` tag, and the document fetch span is not a child of the document load span. The global `diag` drops the SDK's messages.
- `initSDK` registers its `diag` logger under both `registerGlobally` settings, so when `initSDK` runs first, every registration from the 2.x copy fails, such as its tracer provider, propagator and context manager. The 2.x copy still reads the globals that the SDK registers, such as the SDK's tracer provider under `registerGlobally: true`, but only for a tracer obtained after `initSDK`: one obtained from the 2.x copy before `initSDK` records nothing.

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
