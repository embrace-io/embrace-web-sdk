# Embrace Web SDK

Observability SDK for web applications built on OpenTelemetry. Captures Spans (traces) and Logs to help debug and monitor user experiences.

## Behavior Guidelines

**NEVER**:

- Reference change-history in code, comments, or commits (`updated`, `legacy`, `old`, `previously`, "renamed from"). Describing a freshly-created runtime entity as `new` (e.g. "the new span") is fine
- Name competing observability vendors in source or docs

**ALWAYS**:

- Review existing patterns and prefer editing an existing file over creating a new one
- After committing, update PR body if one exists

## Quick Reference

```bash
# Build all packages (turbo)
npm run build

# Lint with Biome (add :fix to auto-fix)
npm run lint
npm run lint:fix

# Typecheck + ESLint baseline (tsc + eslint --max-warnings 0)
npm run check

# Validate built artifacts (es-check, bundle size, no-require check); run after build
npm run validate

# Run demo dev server (http://localhost:4847)
npm run dev
```

Run `lint`/`check` from the repo root so turbo and Biome cover every workspace. Scoping them to one package leaves the others unchecked.

## Architecture

Turbo + npm-workspaces monorepo (`packages/*`, `demo/*`, `server`, `tests/integration`). The published SDK is `packages/web-sdk`, and the source layout below is rooted there.

### Source Layout (`packages/web-sdk/src/`)

```
api-*/          Public APIs with no-op defaults (traces, logs, sessions, users, page)
managers/       Concrete implementations (EmbraceTraceManager, EmbraceLogManager, etc.)
processors/     Span/Log processing chain (scrubbing, batching, session correlation)
exporters/      OTLP serialization for Embrace backend
instrumentations/  Auto-capture plugins (web-vitals, clicks, rage-click, navigation, exceptions, etc.); fetch and XHR come from `@opentelemetry/browser-instrumentation`
sdk/            Entry point (initSDK) and configuration
semconv/        Attribute constants weaver generates from the embrace-semconv registry; never hand-edit, run `make generate` in `packages/web-sdk/semconv/`
transport/      HTTP transport with retry logic
```

### Key Patterns

**Proxy/No-Op Pattern**: Public APIs (`trace`, `log`, `session`, `user`, `page`) default to no-ops until SDK initializes. Safe to call before initialization.

**Processor Chain**: Spans and logs flow through processors that add attributes, scrub sensitive data, and batch for export.

**Layered Architecture**: `api-*` (interfaces/proxies) → `managers/` (implementations) → `processors/exporters/` (infrastructure)

### Distribution

| Format | Target | Use Case                                |
| ------ | ------ | --------------------------------------- |
| ESM    | ES2022 | npm package (import, ESM-only)          |
| IIFE   | ES2022 | CDN script tag (`window.EmbraceWebSdk`) |

## Code Conventions

### TypeScript

- **Import extensions required**: Always use `.ts` extension in imports
- **Type imports**: Use `import type` for type-only imports
- **No re-exports**: `export * from` forbidden (use explicit exports)

### Naming

- **Classes**: PascalCase with `Embrace` prefix for implementations
- **Static-only classes**: Used for API singletons (OTel convention)
- **Attributes**: `emb.` prefix for Embrace-specific
- **Session terminology**: never write bare "session". Use **user session** or **session part**, in prose and in identifiers (`UserSession*`, `SessionPart*`). They are distinct concepts
- **No abbreviations**: spell identifiers out: `terminationInfo` not `termInfo`, `timestamp` not `ts`
- **`Id` casing**: never mix `ID` and `Id` suffixes. Pick one and stay consistent

### File Organization

- **Co-located tests**: `*.test.ts` next to implementation
- **Index files**: Each module has `index.ts` for exports
- **Types**: Separate `types.ts` files for interfaces

### Comments

- **TSDoc** on public APIs. **WHY-only** on internals (the code shows the what)
- No performance trivia, and no bare "§X.Y" / "per section N" spec reference without a link (drop the marker if there is none)
- Plain, literal prose in comments and docs: no "Note that" / "keep in mind" frames, no "This ensures" riders, no labels that restate the code ("Helper function"), and no metaphors ("travels", "lands", "sits") where a literal verb fits
- Keep each comment to the shortest text that still holds every fact (constraint, edge case, reason, link)

## Testing

### Unit Tests

Framework: @web/test-runner + Playwright + Mocha + Chai

```bash
npm run test                  # Headless (from packages/web-sdk/)
npm run test:manual           # Browser with DevTools
npm run test:watch            # Watch mode
```

**Run a single test file** (paths are workspace-relative, i.e. relative to `packages/web-sdk/`):

```bash
npx turbo run test --filter=@embrace-io/web-sdk -- --files "src/utils/throttle.test.ts"
```

### Integration Tests

Test SDK against bundlers (Webpack 5, Vite 6/7, Next.js 15/16). The suite installs packages, builds platforms and starts servers, so it runs only in a podman container and exits on the host. The container also matches CI, so goldens show no OS differences. `DEVELOPING.md` covers the faster `serve` / `test` loop.

```bash
npm run test:integration                  # Build the image and run all tests
npm run test:integration:update-golden    # Regenerate golden files
```

Golden files are the wire-format contract with the backend, so account for every semantic change in a golden diff. They are nondeterministic: instance IDs, trace/span IDs, and timestamps regenerate on every run. Never hand-edit them.

A golden diff shows what changed in the payload, not that the change works. A passing or regenerated golden is never the verification of a change.

### Verifying in a Browser

Verify every behavior change in a real browser. Run the demo dev server (`npm run dev`, http://localhost:4847), exercise the change and inspect the exported telemetry. If the demo pages cannot exercise the change, extend them (`demo/frontend`) on the same branch as the change.

### Conventions

- Hardcode contract / wire-format values in tests (attribute keys, payload shapes). Importing them defeats the test. Importing purely-internal constants is fine
- No test-only escape hatches (`_setX`/`_resetX`). If defensive code is unreachable, delete it rather than expose a hook to cover it
- Instrumentations log through a component logger on the global `diag`. Install `setupTestDiagLogger({ namespace: 'RageClickInstrumentation' })` with the instrumentation's name, since other components log to the same channel, and assert `messages(level)` with `deep.equal`. Assert `calls(level)` instead where an argument after the message matters, such as the caught error. `initSDK` installs its `diagLogger` as the global logger, so pass it `setupTestDiagLogger({ namespace: 'embrace-sdk' })`. Use `InMemoryDiagLogger` only where a `diag` is injected (managers, processors)

## Constraints

### Browser Compatibility

- Baseline Widely Available APIs only (eslint-plugin-baseline-js enforced)
- CDN bundle targets ES2022

### Error Handling

- Catch all exceptions in public APIs
- Log via `diag` diagnostic channel
- Never throw to user code

### Transport

- Telemetry on the unload path (`pagehide` / `visibilitychange` to hidden) is sent via keepalive `fetch` (the SDK does not use `sendBeacon`). The browser only grants a synchronous budget during unload, so async work (Promises, timers) may not run before teardown. Prefer synchronous work here and avoid adding `await`s. Note: gzip compression currently uses `CompressionStream` (async), a known teardown-race fragility, not a pattern to copy

### Time

- Read `packages/web-sdk/src/utils/PerformanceManager/README.md` first — it defines the two reference frames (time origin vs zero time) and which method fits each case
- Timing attributes and performance-entry timings convert through `OTelPerformanceManager` (`this.perf`), never by hand. Pass the entry's `startTime` as `entryStart` for every timing of one entry, so the entry keeps its duration
- For "now", omit the log timestamp or span time: the SDK's logger and tracer providers fill it in. Anything that happened earlier needs its real time, as epoch ms or a raw `performance.now()` offset
- Never pass `performance.timeOrigin + performance.now()` or OTel's `hrTime()`: both read as epoch values but are not corrected for time asleep
- Take both ends of a span from the same clock: both explicit `getNow()` (as session parts do), or both omitted

## Common Tasks

### Adding an Instrumentation

1. Create in `packages/web-sdk/src/instrumentations/<name>/`
2. Extend `EmbraceInstrumentationBase`
3. Export from `packages/web-sdk/src/instrumentations/index.ts`
4. Register in `sdk/setupDefaultInstrumentations.ts` if auto-enabled
5. Catalog its timing frame (zero-time / time-origin / none) in `packages/web-sdk/src/utils/PerformanceManager/README.md`

### Adding a Processor

1. Create in `packages/web-sdk/src/processors/<Name>Processor/`
2. Implement `SpanProcessor` or `LogRecordProcessor`
3. Export from `packages/web-sdk/src/processors/index.ts`
4. Wire into processor chain in `initSDK.ts`

## Git Workflow

### Branches

- Ask for ticket number and description
- With ticket: `(gituser)/EMBR-(ticket)-(description)`
- Without: `(gituser)/(description)`

### Commits

**Format**: `(type)[(scope)]: imperative-subject`

**Examples**:

- `feat(fetch): add custom span attributes`
- `fix(sdk): handle missing window object`
- `EMBR-1234 refactor(processors): simplify scrubbing logic`

**Types**: `release|deploy|build|ci|feat|fix|docs|style|refactor|perf|test|chore|revert|breaking`

**Rules**:

- Max 150 characters
- Title only, no body, no credits
- Optional EMBR-XXXX ticket prefix

### Pull Requests

**Format**: `EMBR-(ticket) (type)[(scope)]: subject`

Fill the sections in `.github/PULL_REQUEST_TEMPLATE.md` (What problem / Short description / How tested / Checklist). As a rough guide, scale the body to the size of the diff: a small change can be a line or two, a large one can run fuller. Avoid exhaustive or commit-by-commit detail. Cover the full diff vs `main` (not just the latest commit), and tick checklist items to reflect reality.
