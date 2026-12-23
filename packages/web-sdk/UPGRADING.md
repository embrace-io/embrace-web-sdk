# Upgrading

## 2.x to 3.0

We made a lot of updates with the 3.0 release, however we expect most apps instrumented with 2.x to be able to upgrade without requiring code changes.

### TL;DR upgrading in the common case

Update the SDK with

```
npm install @embrace-io/web-sdk@3
```

or

```
yarn add @embrace-io/web-sdk@^3.0.0
```

or update to the 3.0.0 version in your CDN script tag.

Then load your app and check the console. TypeScript reports removed options and methods at compile time. At runtime, `initSDK` logs errors for the most common removed options, and calling a removed method throws a `TypeError`.

### Changes that may be required

| If you...                                                                                         | Read                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Support browsers older than Baseline Widely available                                             | [Clarified browser support](#clarified-browser-support)                                                                                              |
| Use CommonJS                                                                                      | [Removed CommonJS support](#removed-commonjs-support)                                                                                                |
| Use Node.js older than 22.15, an older bundler, or an older TypeScript `moduleResolution` setting | [Updated build tooling requirements](#updated-build-tooling-requirements)                                                                            |
| Set `defaultInstrumentationConfig`                                                                | [Removed `defaultInstrumentationConfig` fields](#removed-defaultinstrumentationconfig-fields)                                                        |
| Call older `session` methods, such as `getSessionId()` or `endSessionSpan()`                      | [Removed `session` methods](#removed-session-methods)                                                                                                |
| Use `createReactRouterNavigationInstrumentation`                                                  | [Removed `createReactRouterNavigationInstrumentation`](#removed-createreactrouternavigationinstrumentation)                                          |
| Set `additionalQueryParamsToScrub`                                                                | [`additionalQueryParamsToScrub`](#additionalqueryparamstoscrub)                                                                                      |
| Use any `@opentelemetry/*` package, including for custom exporters or processors                  | [OpenTelemetry JS 3](#opentelemetry-js-3)                                                                                                            |
| Set `instrumentations`                                                                            | [Custom instrumentations](#custom-instrumentations)                                                                                                  |
| Query exported telemetry outside Embrace                                                          | [Exported telemetry](#exported-telemetry), [resource fetch attributes](#renamed-and-removed-resource-fetch-attributes) and [Attributes](#attributes) |
| Set `diagLogger`                                                                                  | [`diagLogger` and `logLevel`](#diaglogger-and-loglevel)                                                                                              |
| Use Jest, Metro or Parcel                                                                         | [Jest, Metro and Parcel](#jest-metro-and-parcel)                                                                                                     |

[Other behavior changes](#other-behavior-changes) covers smaller changes and edge cases.

### Clarified browser support

- The SDK supports browsers with [Baseline Widely available](https://web.dev/baseline) features: Chrome, Edge, Firefox and Safari versions released in roughly the 30 months before the SDK release. This clarifies the specific APIs the SDK expects to be available, since 2.x gave no minimum.
- The CDN bundle now targets ES2022 instead of ES6. Browsers that cannot parse it leave `window.EmbraceWebSdk` undefined, so guard initialization (`if (window.EmbraceWebSdk) { window.EmbraceWebSdk.initSDK(...); }`). Browsers that parse ES2022 syntax but lack a newer runtime API such as `Object.hasOwn` can throw or drop telemetry.

### Removed CommonJS support

The package is ESM only. Load it with `import`, or with dynamic `import()` from a CommonJS file. `require('@embrace-io/web-sdk')` is unsupported.

### Updated build tooling requirements

- Installing from npm requires Node.js 22.15 or later.
- Your bundler must support the `imports` and `exports` fields of `package.json`, such as webpack 5.54 or later.
- TypeScript projects need `moduleResolution` set to `bundler`, `node16` or `nodenext`.

### Removed `defaultInstrumentationConfig` fields

| Removed                                             | Replacement                                        |
| --------------------------------------------------- | -------------------------------------------------- |
| `omit`                                              | `enabled: false` on each entry                     |
| `'@opentelemetry/instrumentation-fetch'`            | `fetch`, with the same options                     |
| `'@opentelemetry/instrumentation-xml-http-request'` | `xhr`, with the same options                       |
| `network`                                           | `ignoreUrls` on both the `fetch` and `xhr` entries |

```typescript
// 2.x
defaultInstrumentationConfig: {
  omit: new Set(['web-vital']),
  network: { ignoreUrls: ['https://example.com/health'] },
}

// 3.0
defaultInstrumentationConfig: {
  'web-vital': { enabled: false },
  fetch: { ignoreUrls: ['https://example.com/health'] },
  xhr: { ignoreUrls: ['https://example.com/health'] },
}
```

These four fields are typed `never` in TypeScript. In JavaScript, `initSDK` logs an error and ignores them. Pay particular attention to:

- `omit`: the instrumentations it names are on again.
- `network`: requests to its URLs are recorded. If they include your exporters' URLs, each export creates a span that is exported in turn.
- The package-name keys: their options, such as `ignoreUrls` and `propagateTraceHeaderCorsUrls`, do not apply.

`ignoreUrls` must be an array of strings and RegExps. Any other value, such as a single string, makes `initSDK` log an error and return `false`.

`initSDK` also silently ignores removed internal instrumentation options (such as per-entry `diag`, `perf`, manager, and test hooks) and the deprecated no-op `trackingLevel` on `web-vital`. Configure logging with `logLevel` and `diagLogger` on `initSDK` instead.

### Removed `session` methods

The deprecated `session` methods from 2.21.0 are removed. Methods with a replacement:

| Removed                          | Replacement                          |
| -------------------------------- | ------------------------------------ |
| `session.getSessionId()`         | `session.getUserSessionId()`         |
| `session.getSessionStartTime()`  | `session.getUserSessionStartTime()`  |
| `session.endSessionSpan()`       | `session.endUserSession()`           |
| `session.getSessionSpan()`       | `session.getSessionPartSpan()`       |
| `session.getPreviousSessionId()` | `session.getPreviousUserSessionId()` |

`session.startSessionSpan()`, `session.currentSessionAsReadableSpan()`, `session.addSessionStartedListener()` and `session.addSessionEndedListener()` were no-ops from 2.21.0 and have no replacement.

### Removed `createReactRouterNavigationInstrumentation`

`createReactRouterNavigationInstrumentation()` is removed from `@embrace-io/web-sdk/react-instrumentation`. From 2.24.0 it was deprecated and did nothing, because the SDK captures soft navigations by default. Remove it from the `instrumentations` option of `initSDK`. If you passed it `shouldCleanupPathOptionsFromRouteName`, set that option in `defaultInstrumentationConfig.navigation` instead. For templated route names, use `withEmbraceRouting`, `withEmbraceRoutingLegacy` or `listenToRouterChanges`, as described in [REACT.md](./REACT.md).

### `additionalQueryParamsToScrub`

Names are now matched literally and case-insensitively instead of as regular expressions. Replace any regex pattern such as `session_.*` with explicit parameter names; special characters such as `user[password]` now match as written.

### OpenTelemetry JS 3

The SDK depends on OpenTelemetry JS 3.x (`@opentelemetry/api` 1.10, the 3.x SDK packages and the 0.3xx experimental packages). See the [OpenTelemetry JS 3.x migration guide](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md) for the upstream changes.

- Upgrade all `@opentelemetry/*` packages in your app to OpenTelemetry JS 3.x. Any custom processors, exporters, or resources passed to `initSDK` must be built on 3.x.
- Do not mix `@opentelemetry/api` 1.9 or earlier with 3.0 in the same app; see [OpenTelemetry JS 2.x in the same app](#opentelemetry-js-2x-in-the-same-app).
- The SDK APIs (`trace`, `log`) and `initSDK` instrumentations always use the SDK's own tracer and logger providers, even when your app registers another global `TracerProvider` or `LoggerProvider` before `initSDK`. To keep sending SDK telemetry to your own provider, pass its processors in `spanProcessors` and `logProcessors` (only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` use the global provider).
- Import tracing classes from `@opentelemetry/sdk-trace`. It replaces `@opentelemetry/sdk-trace-web` and `@opentelemetry/sdk-trace-base`, which have no 3.x release.
- Pass exporters to span and log processors as an option: `new BatchSpanProcessor({ exporter })` instead of `new BatchSpanProcessor(exporter)`. In JavaScript, a processor that is passed the exporter directly exports nothing.
- `@opentelemetry/api-logs` is removed. Import `logs`, `SeverityNumber` and the other Logs API types from `@opentelemetry/api`, with `Attributes` replacing `LogAttributes` and `AnyValueMap`, and `AnyValue` replacing `LogBody`. A logger from `@opentelemetry/api-logs` does not reach Embrace.
- In `@opentelemetry/sdk-logs`, use `ReadWriteLogRecord` instead of `SdkLogRecord`, and `LoggerProviderOptions` instead of `LoggerProviderConfig`.

### Custom instrumentations

The `instrumentations` option of `initSDK` uses the `Instrumentation` interface from `@opentelemetry/browser-api` instead of the one from `@opentelemetry/instrumentation`:

- Build a custom instrumentation by extending `InstrumentationBase` from [`@opentelemetry/browser-api`](https://www.npmjs.com/package/@opentelemetry/browser-api). `initSDK` calls `enable()` with its tracer and logger providers, plus a propagator when you set `propagator` or [Network Span Forwarding](./README.md#network-span-forwarding) is on (otherwise the instrumentation uses the global propagator).
- `initSDK` rejects and skips instrumentations built on `@opentelemetry/instrumentation` (logging an error at runtime). Remove them from `instrumentations` and do one of the following:
  - Switch to the equivalent from `@opentelemetry/browser-instrumentation` where one exists.
  - Keep using one by creating it yourself after calling `initSDK`, instead of passing it in `instrumentations`. This needs the `registerGlobally` option of `initSDK` to be `true`, which is the default.
  - If you construct it with `enabled: false`, enable it after `initSDK` with `registerInstrumentations` from `@opentelemetry/instrumentation`.

### Exported telemetry

- Span attributes keep plain object, mixed-type array, `Uint8Array` and `null` values, which 2.x dropped, and export them as OTLP `kvlistValue`, `arrayValue`, `bytesValue` and empty values. Attribute scrubbing (the default scrubbers and `attributeScrubbers`) changes only string values, as with 2.x, so strings inside an object or array value are exported unscrubbed. Set values that need scrubbing as string attributes.
- A span ended with `fail()` has status `ERROR`, with or without a `code`. With 2.x it kept status `UNSET` and only `emb.error_code` marked it as failed. A status of `OK` set before `fail()` is kept, as OpenTelemetry treats it as final.
- Any span with `http.request.method` and a `url.full` containing `://` now reaches Embrace as a network request and counts against the network request limit instead of the span limit (2.x also required a numeric `http.response.status_code`). This includes custom spans you create and XHRs that fail with a network error, time out, or are aborted.
- `emb.is_tab_engaged` is replaced by `emb.is_visible` and `emb.is_focused` on log records (read when emitted) and session part spans (read when the session part starts).

### Renamed and removed resource fetch attributes

The document fetch and resource fetch spans now use [client-side semantic conventions](https://github.com/open-telemetry/semantic-conventions-client-side/blob/main/docs/attributes/browser.md) attribute names. Values are unchanged, except `browser.resource_timing.decoded_body_size` is always set (2.x set `http.response_content_length_uncompressed` only when it differed from `http.response_content_length`).

| Removed                                     | Replacement                                      |
| ------------------------------------------- | ------------------------------------------------ |
| `http.request.initiator_type`               | `browser.resource_timing.initiator_type`         |
| `http.response.size`                        | `browser.resource_timing.transfer_size`          |
| `http.response.body.size`                   | `browser.resource_timing.encoded_body_size`      |
| `http.response.decoded_body_size`           | `browser.resource_timing.decoded_body_size`      |
| `http.request.render_blocking_status`       | `browser.resource_timing.render_blocking_status` |
| `http.response.delivery_type`               | `browser.resource_timing.delivery_type`          |
| `http.response_content_length`              | `browser.resource_timing.encoded_body_size`      |
| `http.response_content_length_uncompressed` | `browser.resource_timing.decoded_body_size`      |

### `diagLogger` and `logLevel`

- `initSDK` installs `diagLogger` as the global `diag` logger (replacing the console logger), so it also receives diagnostics from instrumentations and OpenTelemetry components.
- `logLevel` filters `diagLogger`: with the default `DiagLogLevel.ERROR`, it receives only errors.
- Component loggers pass their namespace as the first argument (`('embrace-sdk', message)` for `initSDK`, or `(instrumentationName, message, error)` for instrumentations), so log all arguments.
- Do not pass a logger from `diag.createComponentLogger()` as `diagLogger`: it writes back to global `diag`, so `initSDK` falls back to the console logger.

### Jest, Metro and Parcel

- Jest: use 29.4 or later. Jest does not transform `node_modules` by default, so add `@embrace-io/web-sdk` and `@opentelemetry/browser-api` as exceptions to `transformIgnorePatterns`, or run Jest with [ECMAScript module support](https://jestjs.io/docs/ecmascript-modules). Jest 30 with `jsdom` also needs the OpenTelemetry [bundler requirements](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/3.x/migration-guide.md#-bundler-requirements-for-packages-with-platform-specific-code).
- Metro: use 0.81.3 or later. Before 0.82, set `resolver.unstable_enablePackageExports` to `true`.
- Parcel: [enable package exports](https://parceljs.org/features/dependency-resolution/#enabling-package-exports).

### Other behavior changes

#### Attributes

- Spans and log records drop any attribute whose value is or contains an object other than a plain object, array, or `Uint8Array` (such as a `Date`).
- Span event attributes now drop `null` and `undefined` values instead of exporting empty values.
- Because `@opentelemetry/api` 1.10 widens `AttributeValue` to `unknown`, TypeScript no longer rejects objects, mixed-type arrays, `Uint8Array`, or `null` in `log.message()` and `log.logException()` attributes. The SDK still exports them as strings (`null` and `undefined` become `""`; other values use `String()`).
- `undefined` attribute values are now dropped from `logs.getLogger()` records and SDK-set attributes instead of being exported as empty values (for example `app.surface.name` on web vital logs without a route).
- `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` redact URL credentials and sensitive query parameters from the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) in `url.full`, even when `enableDefaultAttributeScrubbing` is `false`.
- The SDK's default attribute scrubbers now also redact `browser.url.full` (the page URL on every span and log), `emb.element_timing.url`, script URLs in the `emb-loaf-scripts` log body and `emb.web_vital.attribution.loaf_scripts`, and the LCP image `url` in the web vital log body.
- The default attribute scrubbers now match query parameter names case-insensitively, redact parameters in URL fragments (such as `#access_token=`, keeping the rest of the fragment when a query value ends at `#`), and additionally redact `X-Amz-Signature`, `X-Amz-Credential`, `X-Amz-Security-Token`, `X-Goog-Signature`, `code`, `api_key`, and any parameter whose name ends in `token` (such as `access_token`, `id_token`, and `csrfToken`). Credentials are redacted only in `user:password@` directly after `//`.

#### Instrumentations

- The `view.name` of a click on a `contenteditable` element no longer includes the text the user typed, unless your `innerTextForElement` callback returns it.

#### OpenTelemetry JS 2.x in the same app

Avoid mixing OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9 or earlier) and 3.x in the same app: both share one global registry, and whichever copy registers a global first blocks every global registration from the other copy. OpenTelemetry JS 2.x also registers its logger provider on a separate `@opentelemetry/api-logs` global that the SDK does not read.

- **2.x registers first:** The SDK still exports its own telemetry to Embrace, but its providers, propagator, context manager, and `diag` logger are not registered globally. Active-context parenting breaks (document load does not continue `<meta name="traceparent">`, and document fetch is not a child of document load), and global `diag` drops SDK messages.
- **`initSDK` runs first:** Even with `registerGlobally: false`, `initSDK` registers `diag`, so all 2.x global registrations fail. 2.x code can still read globals that `initSDK` registered (such as the tracer provider under `registerGlobally: true`), but only for tracers obtained after `initSDK`.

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
