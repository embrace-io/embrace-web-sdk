import type { PropagateTraceHeaderCorsUrls } from '../../network/types.ts';
import type {
  FetchCustomAttributeFunction,
  FetchRequestHookFunction,
} from '../../network/upstream/fetch/types.ts';

export type {
  FetchCustomAttributeFunction,
  FetchError,
  FetchRequestHookFunction,
} from '../../network/upstream/fetch/types.ts';

export interface FetchInstrumentationConfig {
  /**
   * Clears the resource timing buffer when no traced fetch is in flight.
   * Browsers stop recording resource timings when the buffer is full.
   */
  clearTimingResources?: boolean;
  /** Cross-origin URLs that also get trace headers. */
  propagateTraceHeaderCorsUrls?: PropagateTraceHeaderCorsUrls;
  /**
   * Requests are not traced when their URL equals a string here, or matches a
   * RegExp.
   */
  ignoreUrls?: Array<string | RegExp>;
  /** Adds attributes once the response or error is known. */
  applyCustomAttributesOnSpan?: FetchCustomAttributeFunction;
  /** Runs before the trace headers are added. */
  requestHook?: FetchRequestHookFunction;
  /** Skips the resource timing events. */
  ignoreNetworkEvents?: boolean;
  /** Records `http.request.body.size`. */
  measureRequestSize?: boolean;
}
