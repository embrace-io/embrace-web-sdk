# Embrace Web SDK Integration Tests

Integration tests verify that the SDK builds correctly across multiple bundlers and functions correctly in real-world scenarios.

## Running Integration Tests

The suite runs only in a podman container, from the repo root. It installs packages, builds platforms and starts servers, so it exits when run outside a container. `DEVELOPING.md` covers podman setup and the faster serve/test loop.

To run the full test suite (build tests + end-to-end tests):

```bash
npm run test:integration
```

To update golden files after intentional SDK changes:

```bash
npm run test:integration:update-golden
```

## Test Structure

The integration tests consist of two phases:

### 1. Build Tests

Build tests verify the SDK can be built correctly for each platform and checks bundle sizes.

**Platforms tested:**

- Webpack 5 (es2015)
- Vite 6 (es2015)
- Vite 7 (es2015)
- Vite 8 (es2015)
- Next.js 15 (Webpack, Turbopack) with Pages Router and App Router
- Next.js 16 (Webpack, Turbopack) with Pages Router and App Router

**What they verify:**

- SDK builds without errors
- Bundle sizes are within expected ranges (via Sonda)
- Generated output is placed in the correct location for e2e tests

Build test results are stored in `tests/integration/build-test-results/`.

### 2. End-to-End Tests

End-to-end tests verify the built SDK works in real applications and communicates with the Embrace backend correctly.

**Platforms tested:**

- Next.js 15 (Webpack, Turbopack) with Pages Router and App Router
- Next.js 16 (Webpack, Turbopack) with Pages Router and App Router
- CDN (IIFE bundle)

**Run only e2e tests** against prebuilt platforms (`npm run test:integration:serve` first):

```bash
npm run test:integration:test
```

**What they verify:**

- Page loads without errors
- SDK auto-instruments correctly (expected number of spans created)
- Sessions can be manually ended and are sent to the server
- Logs can be manually sent to the server
- Sessions auto-end on:
  - Page visibility change (blur/focus)
  - Page navigation
  - Page refresh
  - Page close
- Server receives spans and logs with correct attributes

E2E tests run in three browsers:

- Chromium
- Firefox
- WebKit (Safari)

Test results are compared against golden files stored in `tests/__golden__/`.

## Golden Files

Golden files verify that SDK output matches the expected structure. They're stored in `tests/__golden__/` and organized by browser and test scenario (e.g., `chromium-vite-7-es2015-session.json`).

Golden files hold the raw OTLP payload. For the comparison, `utils/canonicalize-otlp.ts` reduces both the golden and the received payload to a canonical form and deep-compares the two, so every field the canonical form keeps must match:

- Resources, scopes (name and version) and their counts. Scopes are matched by name rather than position. Upstream `@opentelemetry/*` scope versions are not compared, so dependency updates do not require new goldens.
- Every span, span event, link and log record, with attribute values compared together with their OTLP value type.
- Span nesting: each span's parent and each link's target are compared by span name, or as `<root>` / `<external>`.

The comparison drops or normalizes only values that change from run to run:

- Trace and span IDs, and all timestamps. A span must still end at or after its start.
- ID attributes (`emb.session_part_id`, `emb.user_session_id`, `app.surface.id`, ...). Each one is replaced by its first-seen ordinal, so records that share an ID must still share it.
- Attributes in `IGNORED_VALUE_KEYS`. Only their key and value type are compared.
- Vite content hashes in asset URLs, and the byte sizes of hashed assets.
- Numbers in the web-vital attribution body.
- The favicon and the SDK's own export and config requests.
- `documentLoad` paint events, which depend on whether paint happens before the load event ends, and its unload events, which Firefox occasionally adds for the initial `about:blank`.
- Stack traces (`emb.stacktrace.js`, `exception.stacktrace`): only whether one was captured is compared.
- Long animation frame script summaries (the `emb-loaf-scripts` body and `emb.web_vital.attribution.loaf_scripts`): only their script URLs are compared, without the hashed bundle's, which load-time frames add on some runs only.
- A log record's span is compared by name, or as `<external>` when the span is not in the compared payloads, or `<none>` without a span context.
- A network span's `emb.w3c_traceparent` is compared by whether it names the span's own context (`<own span context>`) or another one, with its trace flags.

A missing golden file fails the test unless `UPDATE_GOLDEN=1` is set.

When SDK changes affect the test output, update golden files:

```bash
npm run test:integration:update-golden
```

Golden files are still recorded with actual values so you can verify the changes are intentional.

### Golden page

`tests/e2e/vite-7-golden-*.spec.ts` drive a page of their own, `platforms/vite-7/golden.html`, instead of the shared runner's `index.html`. `vite.golden.config.ts` builds it into `dist/golden` as part of `build:es2015`, with no React and no Sonda report, so `index.html`, its bundle and its size report stay exactly as they are. The mock server serves it at `http://localhost:3001/platforms/vite-7/golden/golden.html`.

- Its markup is static, with fixed-size, absolutely positioned targets, so click coordinates, selectors and bounding rects do not depend on fonts.
- `src/golden/otel.ts` initializes the SDK with the options in `src/sdkConfig.ts`, which the shared runner's `src/otel.ts` also uses, plus a span processor that lists every ended span on `window.GOLDEN.endedSpans`, and lets user-timing entries named `golden-*` through.
- Query flags turn on one configuration variant each: `keep-path-options` keeps path options in route names, `no-title-label` stops using the document title as the page label, `click-options` skips clicks on `.rage` and replaces each clicked element's text with `golden <tag>`, `loaf` turns on the long animation frame instrumentation, which the page otherwise omits because load-time frames pass its threshold on some runs only, `empty-root` watches `#root` with the empty-root instrumentation, and `propagate-cross-origin` sends trace headers to `127.0.0.1:3001`, the cross-origin network URLs. `openGoldenPage(flags, { query })` appends any other query string, such as a sensitive parameter for the scrubbers.
- `window.GOLDEN` also exposes the global `@opentelemetry/api` (`logs`, `trace`) and helpers that throw or reject in a task of the page's own bundle.
- `golden-public/` is served next to the page at fixed, unhashed URLs. `golden-helpers.js` is a classic script that `loadHelpers()` adds to the page, so long animation frames attribute its work to its own URL rather than to the hashed bundle. It defines long frames, a button whose handler blocks or makes a soft navigation, and a box to shift for CLS. `golden-element.svg` is a 40x30 image for element timing, `golden-resource.css` is a stylesheet that requests it as a background image, for resource fetch spans, and `golden-throw.js` is a classic script that throws while it runs. Loaded from `127.0.0.1:3001`, a different origin than the page, the browser mutes its error to `Script error.`, except in Playwright's Firefox, which reports the error with its details.

`utils/golden-page.ts` provides the `testGolden` fixtures (`openGoldenPage`, `endUserSession`, `waitForSessionPart`, `waitForPartEndRecords`, ...) and `goldenFile(browserName, area, scenario)`, which names goldens `<browser>-vite-7-golden-<area>-<scenario>.json`. For network and performance tests it also provides:

- `waitForEndedSpans(matchers)`, which waits until spans with a given name, scope or `url.full` have ended.
- `armEntryBarrier(barrier)`, a PerformanceObserver registered after the SDK's, so once it has seen the entries the SDK has processed them. `drainIdleCallbacks()` then waits for the idle callback in which web-vitals processes Event Timing entries.
- `holdRoute(url)`, which leaves the first request to the URL unanswered so the page can abort it or time it out, and `delayed(handler)`, which answers a route after 20ms so each network span lasts well over a millisecond.
- `holdLoad(release)`, which adds an image once the document is parsed and answers it once `release` resolves, so the page paints before its load event.
- `GOLDEN_NETWORK_URL` and `GOLDEN_CROSS_ORIGIN_NETWORK_URL`, same-origin and cross-origin paths no server route answers, for URLs a test routes itself. Playwright cannot fulfill a route with a redirect status and does not route the requests a redirect leads to, so `redirectURL(target)` points at the mock server's `/redirect`, which redirects to a fixed URL on `127.0.0.1:3001` for that target. WebKit fires no `XMLHttpRequest` timeout for a request Playwright holds, so a timeout test requests the mock server's `/delay?ms=<n>`, which answers after the delay.

For user session lifecycle tests it also provides:

- `dispatchActivity()`, a `mousemove` only the user session manager listens to. The manager handles one activity event per 30s.
- `seedRemoteConfig(config)`, which writes the cached remote config before the page loads and routes every refresh to the same config, since the first user session takes its durations from the cache at init.
- `installClock()`, which installs `page.clock` once the page has settled. The fake `performance` returns no entries, so no web vital may be reported after it, and helpers that poll with `requestAnimationFrame` refuse to run. Timers armed before it stay native, so `rearmForegroundInactivityTimer()` re-arms the foreground inactivity timer with a `focus` event, and a user-session property re-arms the max-duration timer.
- `reloadGoldenPage()`, `openGoldenPageBeforeLoad()`, which holds the load event until `releaseLoad()`, and `failNextSpanExport(status)`, which answers the next spans export with an error and resolves `counted()` with the failed part once the SDK has counted the failure.
- `partTimeline(requests, scopeNames, keep)`, which orders the spans requests by part number, follows each with that part's records, and ends with the records of no exported part, for `toMatchGoldenSequence`. `keep` leaves out records a browser reports on some runs only.
- `isStartedBy(reason)` and `isEndedBy(reason)` for `waitForSessionPart`, and `hasBody(body)` and `isFirstInteraction(type)` for `waitForLogRecordMatching`.
- `receivedPayloadsOf(userSessionId)` and `waitForReceivedPayloads(userSessionId, description, isComplete)`, which read back from the mock server every payload a user session sent. A test that unloads the page uses them instead of `requests`: request interception does not reliably pass on the keepalive requests a page sends while it unloads, so the unload tests (`vite-7-golden-unload.spec.ts`) install no route.

The shared runner's `utils/test-with-mock-api.ts` adds `setPageFocus(focused, { dispatch })` next to `setPageVisibility`. It fakes `document.hasFocus()` and dispatches `focus` or `blur`, since Playwright keeps every page focused. A part starts only while the page is visible and focused, so a test restores focus without dispatching before it dispatches activity.

Lifecycle tests (`vite-7-golden-lifecycle.spec.ts`) also depend on these behaviours:

- Their timelines leave out TTFB, which Firefox omits on some runs, and INP, which a key press reports only once web-vitals has processed its Event Timing entry in an idle callback.
- A page reload ends the part with the untrusted `visibilitychange` first, and the reload test presses a key before it, so no record depends on an export during unload.
- Tests that use `page.clock` report no web vital after `installClock()`, and end the last part with `endUserSession()` rather than by hiding the page.

Performance tests (`vite-7-golden-perf.spec.ts`) also depend on these browser behaviours:

- Long animation frames, element timing and layout shifts exist only in Chromium, so those tests skip Firefox and WebKit and name the missing entry type in the reason. Chromium reports a native soft navigation, and the other two browsers get the SDK's polyfill, so the soft navigation test runs in all three.
- web-vitals reports LCP only after a trusted input or `visibilitychange`, and the event `setPageVisibility` dispatches is not trusted, so a test presses a key to get LCP.
- Playwright's browsers do not restore pages from the back-forward cache and cannot discard or prerender a page. The back-forward cache test dispatches a `pageshow` event with `persisted: true`, and the restore and prerender tests override `document.wasDiscarded` and `activationStart` before the page loads.

Each golden covers only the signals under test:

- `toMatchGoldenFile(onlyScopes(request, scopeNames), file)` keeps the scopes under test, so a change in an unrelated instrumentation does not change the golden. `{ keepPaintEvents: true }` compares the `documentLoad` paint events, for a test that holds the load event until both paint entries exist. `{ ignoreResourceTimingEvents: true }` leaves out the resource timing events of fetch and XHR spans, which WebKit on a loaded machine attaches on some runs only.
- `toMatchGoldenLogRecord(record, file)` and `toMatchGoldenLogRecords(records, file)` compare records on their own. A list is compared in the order given, and its IDs are numbered across the whole list.
- `toMatchGoldenSequence([spansRequest, logsRequest], file)` compares several payloads as one, with IDs numbered across the whole sequence, so an ID shared between a span and a record must stay shared. A record's span, and a span's parent or link target, resolves to its name when the sequence includes it.

CI compares goldens in the Playwright container, so regenerate them there with `npm run test:integration:update-golden`.

## Platform Setup

Each platform is a separate directory under `platforms/` with its own:

- `package.json` with build scripts
- `src/` directory with the test app
- `dist/` output (created during build tests)

### Dependencies

The parent `tests-integration` package is a workspace package and declares `@embrace-io/web-sdk` and `@embrace-io/web-cli` as workspace dependencies (using `*` wildcards).

Individual platform directories under `platforms/` are not workspace packages and use `file:` references:

```json
{
  "@embrace-io/web-sdk": "file:../../../../packages/web-sdk",
  "@embrace-io/web-cli": "file:../../../../packages/web-cli"
}
```

## Adding a New Platform

> **All paths in this section are relative to `tests/integration/`**

### Adding Build Tests

Create a new platform directory under `platforms/<platform-name>/` with a `package.json` containing these scripts:

```json
{
  "scripts": {
    "build": "npm run build:clean && npm run build:es2015",
    "build:clean": "emb-rm dist .sonda",
    "build:es2015": "your-build-command && npm run process-sourcemaps",
    "process-sourcemaps": "embrace-web-cli upload -a NOEMB -p ./dist/es2015 --no-upload"
  }
}
```

Ensure the platform includes these dependencies:

```json
{
  "dependencies": {
    "@embrace-io/web-sdk": "file:../../../../packages/web-sdk"
  },
  "devDependencies": {
    "@embrace-io/web-cli": "file:../../../../packages/web-cli"
  }
}
```

Create a test file at `tests/build-platform/<platform-name>-tests.test.ts`:

```typescript
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPlatformBuildSmokeTest } from '../../utils/index.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const platformDir = resolve(__dirname, '../../platforms/<platform-name>');

await runPlatformBuildSmokeTest(platformDir, {
  targets: ['es2015'],
  platformName: '<platform-name>',
});
```

### Adding End-to-End Tests

1. **Add web server to `playwright.config.ts`:**

For non-Next.js platforms (Webpack, Vite), the built output is automatically served by the main API server at `http://localhost:3001/platforms/<platform-name>/<target>/index.html` (no server entry needed in playlist.config.ts).

For custom dev servers, add a web server entry to `playwright.config.ts`:

```typescript
{
  name: '<platform-name>',
  command: 'cd platforms/<platform-name> && npm run build && your-serve-command -p 3020',
  url: 'http://localhost:3020',
  reuseExistingServer: false,
}
```

2. **Create test file at `tests/e2e/<platform-name>-tests.spec.ts`:**

```typescript
import { runE2ETests } from '../../utils/index.ts';

runE2ETests({
  name: '<Platform Name> ES2015',
  url: 'http://localhost:3001/platforms/<platform-name>/es2015/index.html', // or custom server URL
  numberOfExpectedSpans: 3, // Adjust based on your app's auto-instrumentation
});
```

3. **Ensure the test app includes these buttons:**

```jsx
<button onClick={handleEndSession}>End Session</button>
<button onClick={handleSendLog}>Send Log</button>
<button onClick={handleNavigate}>Navigate to Another Page</button>
```

4. **Expose session ID on window:**

```javascript
window.EMBRACE_CURRENT_USER_SESSION_ID = getCurrentUserSessionId();
```

## Troubleshooting

### Tests fail after SDK changes

`npm run test:integration` rebuilds the SDK in the container image. For the serve/test loop, rerun `npm run test:integration:serve` after changing SDK or platform code.

### E2E tests timeout

Check that:

1. Build tests passed (required for e2e setup)
2. The correct number of spans is set in `numberOfExpectedSpans`
3. Required buttons are present and use correct labels
4. Session ID is exposed on `window.EMBRACE_CURRENT_USER_SESSION_ID`

### Golden file mismatches

Verify the SDK change in a browser on the demo dev server, then update golden files:

```bash
npm run test:integration:update-golden
```

### Platform dependencies not linked

The container image installs workspace and platform dependencies. Force a rebuild of the image:

```bash
bash scripts/e2e-reset-deps.sh
```
