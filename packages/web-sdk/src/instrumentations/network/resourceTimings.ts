/*
 * Adapted from OpenTelemetry web-common
 * https://github.com/open-telemetry/opentelemetry-js/blob/experimental/v0.301.2/experimental/packages/web-common/src/utils-resource-timings.ts
 *
 * Times here are performance.now() offsets. web-common compares the same values
 * as HrTimes, with time origin added to both sides.
 */

import type { Span } from '@opentelemetry/api';
import type { MatchedResource } from './types.ts';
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
