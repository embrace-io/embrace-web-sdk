import type { InstrumentationDeps } from '@opentelemetry/browser-api';
import type { LogManager } from '../../api-logs/index.ts';
import type { PageManager } from '../../api-page/index.ts';
import type {
  LimitManagerInternal,
  UserSessionManagerInternal,
} from '../../managers/index.ts';
import type { SignalBuffer } from '../../processors/utils/SignalBuffer.ts';
import type { PerformanceManager } from '../../utils/index.ts';

export interface EmbraceInstrumentationBaseArgs {
  instrumentationName: string;
  instrumentationVersion: string;
}

/**
 * The Embrace managers that initSDK passes to `enable()`, so an instance gets
 * the SDK's own managers under `registerGlobally: false` too. The first
 * `enable()` locks them. A missing user session, log or page manager falls back
 * to the global proxy, whose listeners attach to the manager that is global at
 * that `enable()`. A missing `limitManager` means no limits, a missing `perf`
 * a new `OTelPerformanceManager`, a missing `signalBuffer` no
 * soft-navigation correlation, and a missing `scrubURL` unscrubbed URLs.
 */
export interface EmbraceInstrumentationDeps extends InstrumentationDeps {
  readonly userSessionManager?: UserSessionManagerInternal;
  readonly logManager?: LogManager;
  readonly limitManager?: LimitManagerInternal;
  readonly perf?: PerformanceManager;
  readonly pageManager?: PageManager;
  readonly signalBuffer?: SignalBuffer;
  /** Scrubs a URL that an instrumentation exports outside a URL-keyed attribute, such as inside a log body. */
  readonly scrubURL?: (url: string) => string;
}
