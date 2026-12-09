# Changelog

The [GitHub releases](https://github.com/embrace-io/embrace-web-sdk/releases) list the pull requests in each version. This file describes the behavior changes of a major version in detail. [UPGRADING.md](./UPGRADING.md) covers what an integration has to change.

## 3.0.0

### Exported telemetry

- Span attributes keep plain object, mixed-type array, `Uint8Array` and `null` values and export them as OTLP `kvlistValue`, `arrayValue`, `bytesValue` and empty values. With 2.x, the span dropped these values. Log records that you emit through `logs.getLogger()` kept them with 2.x too. Both drop an attribute whose value is or contains an object other than a plain object, array or `Uint8Array`, such as a `Date`. Span event attributes still accept only strings, numbers, booleans and arrays of one of these types, and drop a `null` or `undefined` value, which 2.x kept and exported with an empty value.
- `@opentelemetry/api` 1.10 makes `AttributeValue` an alias of `AnyValue`, which is `unknown`. The `attributes` option of `log.message()` and `log.logException()` accepts objects, mixed-type arrays, `Uint8Array` and `null` without a type error. The SDK converts every value of this option to a string with `toString()`: an object becomes `'[object Object]'`, an array or `Uint8Array` becomes its elements separated by commas, and `null` becomes an empty string.
- An attribute whose value is `undefined` is dropped from log records that you emit through `logs.getLogger()` and from attributes that the SDK sets. With 2.x, the log record kept it and the SDK exported it with an empty value, for example `app.surface.name` on the web vital logs of a page without a route. The `attributes` option of `log.message()` and `log.logException()` still exports `undefined` as an empty string.
- Attribute scrubbing, both the default scrubbers and your `attributeScrubbers`, only changes an attribute whose value is a string, as it did with 2.x. The SDK does not scrub an object or array value, or the strings inside it, including the object and mixed-type array values that spans now keep.
- The SDK APIs (`trace`, `log`) and the instrumentations that `initSDK` enables always use the SDK's own tracer and logger providers. Under `registerGlobally: true`, when another `TracerProvider` or `LoggerProvider` is already registered globally, their spans and logs go to Embrace instead of to that provider; only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` reach it.
- The spans of `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` have a `0.301` instrumentation scope version, such as `0.301.2`, instead of a `0.2xx` version, such as `0.223.0`. Update queries and filters that match on this version.
- `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` replace the credentials and the sensitive query parameter values that the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) list, such as `X-Amz-Signature`, with `REDACTED` in `url.full`, even when `enableDefaultAttributeScrubbing` is `false`. With 2.x, only their 0.223.2 release did this, which no 2.x CDN bundle includes.
- Under `registerGlobally: false`, the document load instrumentation reads a `<meta name="traceparent">` tag with the `propagator` option. Without it, it uses the global propagator, as it did with 2.x. The document load span continues that trace only when your app registers a global context manager, because the SDK registers its own only under `registerGlobally: true`.

### Diagnostics

- On a browser that does not support navigation entries, the document load instrumentation stays off and logs a debug message through `diag`. When the browser supports them but the instrumentation cannot create its observer, it logs an error and stays off until a later `enable()` succeeds. With 2.x, both cases logged a warning.
- When the `rootNode` of `defaultInstrumentationConfig['empty-root']` is null, the SDK logs an error through `diag` instead of a warning.
- When the SDK cannot register its global `TracerProvider` or `LoggerProvider`, such as when another provider is already registered, it logs a warning through `diag`.
- A logger from `diag.createComponentLogger` writes back to the global `diag`. Passed as the `diagLogger`, the messages it would loop back go to the console.

### Instrumentations

- `initSDK` counts an entry of `instrumentations` with a `setTracerProvider()` method as built on `@opentelemetry/instrumentation`, so it skips the entry and logs an error. It enables an instrumentation built on any copy of `@opentelemetry/browser-api`, including one bundled separately from the CDN script. It also skips an entry that is not an object with an `enable()` method, and logs an error that gives `not an instrumentation` as the reason.
- `initSDK` does not change an `@opentelemetry/instrumentation` instrumentation that it skips. That instrumentation enables itself when constructed, unless its config sets `enabled: false`, and reports through the global providers. With 2.x, `initSDK` enabled one constructed with `enabled: false`.
- The default fetch and XHR instrumentations stay on `@opentelemetry/instrumentation`, and `initSDK` gives them its tracer and logger providers under both `registerGlobally` settings.

### OpenTelemetry JS 2.x in the same app

If your app also loads OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9 or earlier), both API copies share one global object. The first copy to register something on it (a `diag` logger, tracer provider, meter provider, propagator or context manager, or the SDK's logger provider) creates it with its own version, and every registration from the other copy fails. OpenTelemetry JS 2.x registers its logger provider through `@opentelemetry/api-logs`, on a separate global object that the SDK does not read. When the 2.x copy registers first, the SDK APIs and instrumentations still export to Embrace, but the SDK's tracer provider, logger provider, propagator and context manager are not global. Spans that find their parent through the active context start their own traces: the document load span does not continue the trace of a `<meta name="traceparent">` tag, and the document fetch span is not a child of the document load span. The global `diag` drops the SDK's messages. `initSDK` registers its `diag` logger under both `registerGlobally` settings, so when `initSDK` runs first, every registration from the 2.x copy fails, such as its tracer provider, propagator and context manager. The 2.x copy still reads the globals that the SDK registers, such as the SDK's tracer provider under `registerGlobally: true`.

### Packaging

- `require('@embrace-io/web-sdk')` fails with `ERR_REQUIRE_ESM` on Node versions that support ES modules but cannot `require()` them, and any case where it loads is unsupported.
- On Node versions before 22.15, npm reports `EBADENGINE`, installs fail when `engine-strict` is set, and Yarn 1 fails them by default.
- The OpenTelemetry packages select their browser code with `#platform` subpath imports, which is why bundlers need `imports` support. `@embrace-io/web-sdk` and `@opentelemetry/browser-api` have no `main` or `module` field, which is why bundlers need `exports` support.
- The CDN bundle targets ES2022 instead of ES6. OpenTelemetry JS 3 calls `Object.hasOwn`, which sets the Chrome, Edge and Samsung Internet minimums for both the npm package and the CDN bundle.
