/** URLs whose cross-origin requests still get trace headers. */
export type PropagateTraceHeaderCorsUrls =
  | string
  | RegExp
  | Array<string | RegExp>;

export interface MatchedResource {
  mainRequest?: PerformanceResourceTiming;
  corsPreFlightRequest?: PerformanceResourceTiming;
}
