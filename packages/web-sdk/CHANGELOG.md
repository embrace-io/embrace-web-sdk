# Changelog

The [GitHub releases](https://github.com/embrace-io/embrace-web-sdk/releases) list the pull requests in each version. This file describes the behavior changes of a major version in detail. [UPGRADING.md](./UPGRADING.md) covers what an integration has to change.

## 3.0.0

### Exported telemetry

- Span attributes keep object, mixed-type array, `Uint8Array` and `null` values and export them as nested OTLP values. With 2.x, the span dropped these values. Log records that you emit through `logs.getLogger()` kept them with 2.x too. Span event attributes still accept only strings, numbers, booleans and arrays of one of these types.
- `@opentelemetry/api` 1.10 makes `AttributeValue` an alias of `AnyValue`, which is `unknown`. The `attributes` option of `log.message()` and `log.logException()` accepts objects, mixed-type arrays, `Uint8Array` and `null` without a type error. The SDK converts every value of this option to a string with `toString()`: an object becomes `'[object Object]'`, an array or `Uint8Array` becomes its elements separated by commas, and `null` becomes an empty string.
- An attribute whose value is `undefined` is dropped from log records that you emit through `logs.getLogger()` and from attributes that the SDK sets. With 2.x, the log record kept it and the SDK exported it with an empty value, for example `app.surface.name` on the web vital logs of a page without a route. The `attributes` option of `log.message()` and `log.logException()` still exports `undefined` as an empty string.
- Attribute scrubbing, both the default scrubbers and your `attributeScrubbers`, only changes an attribute whose value is a string. The SDK does not scrub an object or array value, or the strings inside it.
- The SDK APIs (`trace`, `log`) and instrumentations always use the SDK's own tracer and logger providers. When another `TracerProvider` or `LoggerProvider` is already registered globally, their spans and logs go to Embrace instead of to that provider; only `trace.getTracer()` and `logs.getLogger()` from `@opentelemetry/api` reach it.
- The spans of `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` have a `0.301` instrumentation scope version, such as `0.301.2`, instead of `0.223.0`. Update queries and filters that match on this version.
- `@opentelemetry/instrumentation-fetch` and `@opentelemetry/instrumentation-xml-http-request` replace the credentials and the sensitive query parameter values that the [URL semantic conventions](https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/) list, such as `X-Amz-Signature`, with `REDACTED` in `url.full`. This applies even when `attributeScrubbers` replaces the default scrubbers.
- Under `registerGlobally: false`, the document load span continues the trace of a `<meta name="traceparent">` tag through the `propagator` option. Without it, it uses the global propagator, as it did with 2.x.

### Diagnostics

- The LoAF, element timing, soft navigation and document load instrumentations stay off and log a debug message through `diag` on a browser that lacks the API they observe. When the browser supports navigation entries but the document load instrumentation cannot create its observer, it logs an error and stays off until a later `enable()` succeeds. With 2.x, both cases logged a warning.
- When the `rootNode` of `defaultInstrumentationConfig['empty-root']` is null, the SDK logs an error through `diag` instead of a warning.
- When the SDK cannot register its global `TracerProvider` or `LoggerProvider`, such as when another provider is already registered, it logs a warning through `diag`.
- A logger from `diag.createComponentLogger` writes back to the global `diag`. Passed as the `diagLogger`, the messages it would loop back go to the console.

### Instrumentations

- `initSDK` enables an instrumentation that extends `InstrumentationBase` from its own copy of `@opentelemetry/browser-api`, even when it also has `@opentelemetry/instrumentation` methods such as `setTracerProvider`. Any other entry that has `setTracerProvider`, `setMeterProvider`, `setConfig` and `getConfig` counts as built on `@opentelemetry/instrumentation`, including a subclass of another `@opentelemetry/browser-api` copy, such as one bundled separately from the CDN script. `initSDK` also skips an entry without `enable()` and `disable()` methods, with the same error.
- `initSDK` does not change an `@opentelemetry/instrumentation` instrumentation that it skips. That instrumentation enables itself when constructed and reports through the global providers.
- The default fetch and XHR instrumentations stay on `@opentelemetry/instrumentation`, and `initSDK` gives them its tracer and logger providers under both `registerGlobally` settings.

### OpenTelemetry JS 2.x in the same app

If your app also loads OpenTelemetry JS 2.x (`@opentelemetry/api` 1.9), both API copies share one global object. The copy that registers something first (a `diag` logger, tracer provider, logger provider, propagator or context manager) owns it, and every registration from the other copy fails. When the 2.x copy registers first, the SDK APIs and instrumentations still export to Embrace, but the SDK's tracer provider, logger provider, propagator and context manager are not global: spans that find their parent through the active context start their own traces, such as the child spans of the document load span, and the global `diag` drops the SDK's messages.

### Packaging

- `require('@embrace-io/web-sdk')` fails with `ERR_REQUIRE_ESM` on Node versions that cannot load ES modules, and any case where it loads is unsupported.
- On Node versions before 22.15, npm reports `EBADENGINE`, installs fail when `engine-strict` is set, and Yarn 1 fails them by default.
- The OpenTelemetry packages select their browser code with `#platform` subpath imports, which is why bundlers need `imports` and `exports` support.
- The CDN bundle targets ES2022 instead of ES6. OpenTelemetry JS 3 calls `Object.hasOwn`, which sets the Chrome, Edge and Samsung Internet minimums for both the npm package and the CDN bundle.
