import type { Tracer } from '@opentelemetry/api';

/** URLs whose cross-origin requests still get trace headers. */
export type PropagateTraceHeaderCorsUrls =
  | string
  | RegExp
  | Array<string | RegExp>;

export interface MatchedResource {
  mainRequest?: PerformanceResourceTiming;
  corsPreFlightRequest?: PerformanceResourceTiming;
}

export interface ResourceTimingConfig {
  clearTimingResources?: boolean;
  ignoreNetworkEvents?: boolean;
}

export interface ResourceTimingTrackerOptions {
  initiatorType: 'fetch' | 'xmlhttprequest';
  getTracer: () => Tracer;
  getConfig: () => ResourceTimingConfig;
  onClearResources?: () => void;
}

export interface TrackedRequest {
  entries: PerformanceResourceTiming[];
  observer: PerformanceObserver;
  spanUrl: string;
  startOffset: number;
}
