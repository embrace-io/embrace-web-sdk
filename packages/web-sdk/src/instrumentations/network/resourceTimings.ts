/*
 * Adapted from OpenTelemetry web-common
 * https://github.com/open-telemetry/opentelemetry-js/blob/experimental/v0.301.2/experimental/packages/web-common/src/utils-resource-timings.ts
 *
 * Times here are performance.now() offsets. web-common compares the same values
 * as HrTimes, with time origin added to both sides.
 */

import type { Span } from '@opentelemetry/api';
import { context, trace } from '@opentelemetry/api';
import { OBSERVER_WAIT_TIME_MS } from './constants.ts';
import type {
  MatchedResource,
  ResourceTimingTrackerOptions,
  TrackedRequest,
} from './types.ts';
import { parseUrl } from './upstream/utils/url.ts';

const RESOURCE_TIMING_MARKS = [
  'fetchStart',
  'domainLookupStart',
  'domainLookupEnd',
  'connectStart',
  'secureConnectionStart',
  'connectEnd',
  'requestStart',
  'responseStart',
  'responseEnd',
] as const;

/**
 * Adds an event per resource timing mark. The offsets are passed raw, and the
 * span converts them.
 */
export const addResourceTimingEvents = (
  span: Span,
  resource: PerformanceResourceTiming,
  ignoreNetworkEvents = false,
): void => {
  if (ignoreNetworkEvents) {
    return;
  }
  // An entry that starts at time origin can have a real 0 mark. Elsewhere, 0
  // means the mark was not recorded or is hidden from a cross-origin page.
  const ignoreZeros = resource.startTime !== 0;
  for (const mark of RESOURCE_TIMING_MARKS) {
    const offset = resource[mark];
    if (!(ignoreZeros && offset === 0)) {
      span.addEvent(mark, offset);
    }
  }
};

const filterResourcesForSpan = (
  spanUrl: string,
  startOffset: number,
  endOffset: number,
  resources: PerformanceResourceTiming[],
  usedResources: WeakSet<PerformanceResourceTiming>,
  initiatorType: string,
): PerformanceResourceTiming[] =>
  resources.filter(
    (resource) =>
      resource.initiatorType.toLowerCase() === initiatorType &&
      resource.name === spanUrl &&
      resource.fetchStart >= startOffset &&
      resource.responseEnd <= endOffset &&
      !usedResources.has(resource),
  );

// Skips the CORS preflight: the main request starts after the preflight ends,
// and the one that ends closest to the span end wins.
const findMainRequest = (
  sortedResources: PerformanceResourceTiming[],
  corsPreFlightRequestEnd: number,
  spanEndOffset: number,
): PerformanceResourceTiming => {
  let mainRequest = sortedResources[1];
  let bestGap: number | undefined;
  for (const resource of sortedResources.slice(1)) {
    const gap = spanEndOffset - resource.responseEnd;
    // A gap of 0 counts as unset, as web-common does.
    if (
      resource.fetchStart >= corsPreFlightRequestEnd &&
      (!bestGap || gap < bestGap)
    ) {
      bestGap = gap;
      mainRequest = resource;
    }
  }
  return mainRequest;
};

/**
 * Finds the resource timing entry of a request made between `startOffset` and
 * `endOffset`, skipping entries already used for another span. A cross-origin
 * request can also return its CORS preflight.
 */
export const getResource = (
  spanUrl: string,
  startOffset: number,
  endOffset: number,
  resources: PerformanceResourceTiming[],
  usedResources: WeakSet<PerformanceResourceTiming>,
  initiatorType: string,
): MatchedResource => {
  const parsedSpanUrl = parseUrl(spanUrl);
  const filteredResources = filterResourcesForSpan(
    parsedSpanUrl.href,
    startOffset,
    endOffset,
    resources,
    usedResources,
    initiatorType,
  );

  if (filteredResources.length <= 1) {
    return { mainRequest: filteredResources[0] };
  }

  if (parsedSpanUrl.origin === location.origin) {
    return { mainRequest: filteredResources[0] };
  }

  const sortedResources = filteredResources
    .slice()
    .sort((a, b) => a.fetchStart - b.fetchStart);
  const corsPreFlightRequest = sortedResources[0];
  const mainRequest = findMainRequest(
    sortedResources,
    corsPreFlightRequest.responseEnd,
    endOffset,
  );
  if (mainRequest.fetchStart < corsPreFlightRequest.responseEnd) {
    return { mainRequest: corsPreFlightRequest };
  }
  return { corsPreFlightRequest, mainRequest };
};

/**
 * Adds the resource timing events and CORS preflight span of fetch or XHR
 * spans, and clears the resource timing buffer once no request is in flight.
 */
export class ResourceTimingTracker {
  private readonly _options: ResourceTimingTrackerOptions;
  // Started requests whose span has not ended yet.
  private readonly _requests = new Map<Span, TrackedRequest>();
  // Ended requests that wait for their resource timing entry.
  private _waitingCount = 0;
  private _usedResources = new WeakSet<PerformanceResourceTiming>();

  public constructor(options: ResourceTimingTrackerOptions) {
    this._options = options;
  }

  public start(span: Span, spanUrl: string): void {
    const startOffset = performance.now();
    const entries: PerformanceResourceTiming[] = [];
    const { initiatorType } = this._options;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (entry.initiatorType === initiatorType && entry.name === spanUrl) {
          entries.push(entry);
        }
      }
    });
    observer.observe({ entryTypes: ['resource'] });
    this._requests.set(span, { entries, observer, spanUrl, startOffset });
  }

  /** Stops tracking a request whose span never ends. */
  public drop(span: Span): void {
    this._requests.get(span)?.observer.disconnect();
    this._requests.delete(span);
  }

  /** Stops tracking every request whose span has not ended. */
  public dropAll(): void {
    for (const request of this._requests.values()) {
      request.observer.disconnect();
    }
    this._requests.clear();
  }

  /**
   * Waits for the resource timing entry of a request that ended now, adds its
   * events, then calls `finish`.
   */
  public end(span: Span, finish: () => void): void {
    const endOffset = performance.now();
    const request = this._requests.get(span);
    this._requests.delete(span);
    this._waitingCount++;
    setTimeout(() => {
      if (request) {
        request.observer.disconnect();
        this._addNetworkEvents(span, request, endOffset);
      }
      finish();
      this._waitingCount--;
      this._clearResources();
    }, OBSERVER_WAIT_TIME_MS);
  }

  public resetUsedResources(): void {
    this._usedResources = new WeakSet<PerformanceResourceTiming>();
  }

  private _addNetworkEvents(
    span: Span,
    request: TrackedRequest,
    endOffset: number,
  ): void {
    // The observer can miss the entry when it arrives after the wait.
    const resources = request.entries.length
      ? request.entries
      : (performance.getEntriesByType(
          'resource',
        ) as PerformanceResourceTiming[]);
    const { mainRequest, corsPreFlightRequest } = getResource(
      request.spanUrl,
      request.startOffset,
      endOffset,
      resources,
      this._usedResources,
      this._options.initiatorType,
    );
    if (!mainRequest) {
      return;
    }

    const { ignoreNetworkEvents } = this._options.getConfig();
    this._usedResources.add(mainRequest);
    if (corsPreFlightRequest) {
      this._usedResources.add(corsPreFlightRequest);
      const childSpan = this._options
        .getTracer()
        .startSpan(
          'CORS Preflight',
          { startTime: corsPreFlightRequest.fetchStart },
          trace.setSpan(context.active(), span),
        );
      addResourceTimingEvents(
        childSpan,
        corsPreFlightRequest,
        ignoreNetworkEvents,
      );
      childSpan.end(corsPreFlightRequest.responseEnd);
    }
    addResourceTimingEvents(span, mainRequest, ignoreNetworkEvents);
  }

  private _clearResources(): void {
    if (
      this._requests.size === 0 &&
      this._waitingCount === 0 &&
      this._options.getConfig().clearTimingResources
    ) {
      performance.clearResourceTimings();
      this.resetUsedResources();
      this._options.onClearResources?.();
    }
  }
}
