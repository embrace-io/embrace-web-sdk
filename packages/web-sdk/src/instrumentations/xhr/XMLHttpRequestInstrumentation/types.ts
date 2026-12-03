import type { PropagateTraceHeaderCorsUrls } from '../../network/types.ts';
import type { XhrCustomAttributeFunction } from '../../network/upstream/xhr/types.ts';

export type { XhrCustomAttributeFunction as XHRCustomAttributeFunction } from '../../network/upstream/xhr/types.ts';

export interface XMLHttpRequestInstrumentationConfig {
  /**
   * Clears the resource timing buffer when no traced request is in flight.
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
  /** Adds attributes once the request has ended. */
  applyCustomAttributesOnSpan?: XhrCustomAttributeFunction;
  /** Skips the resource timing events. */
  ignoreNetworkEvents?: boolean;
  /** Records `http.request.body.size`. */
  measureRequestSize?: boolean;
}
