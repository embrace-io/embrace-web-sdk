/*
 * Adapted from OpenTelemetry web-common
 * https://github.com/open-telemetry/opentelemetry-js/blob/experimental/v0.300.0/experimental/packages/web-common/src/utils-resource-timings.ts
 */

import type { Span } from '@opentelemetry/api';
import type { PerformanceManager } from './PerformanceManager/index.ts';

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

export const addSpanNetworkEvent = (
  span: Span,
  perf: PerformanceManager,
  name: string,
  offset: number,
  ignoreZeros = true,
) => {
  // Timing APIs report an unrecorded or hidden mark as 0 (no prior document, opaque
  // cross-origin entry); converting it would fabricate an event at time origin
  // https://w3c.github.io/resource-timing/#dfn-convert-fetch-timestamp
  // https://w3c.github.io/navigation-timing/#dom-performancenavigationtiming-unloadeventstart
  if (!(ignoreZeros && offset === 0)) {
    span.addEvent(name, perf.offsetToAbsoluteTime(offset));
  }
};

/** The recorded resource timing marks of an entry, as offsets from time origin. */
export const getResourceTimingMarks = (
  entry: Pick<
    PerformanceResourceTiming,
    'startTime' | (typeof RESOURCE_TIMING_MARKS)[number]
  >,
): Array<{ name: string; offset: number }> => {
  // A navigation entry starts at time origin, so its marks can be a real 0. On a TLS
  // navigation secureConnectionStart is at or after fetchStart, so 0 there means plain HTTP
  // https://fetch.spec.whatwg.org/#clamp-and-coarsen-connection-timing-info
  // https://github.com/open-telemetry/opentelemetry-js/issues/7017
  const isNavigation = entry.startTime === 0;
  return RESOURCE_TIMING_MARKS.filter(
    // 0 is an unrecorded or hidden mark, as in addSpanNetworkEvent
    (name) =>
      entry[name] !== 0 || (isNavigation && name !== 'secureConnectionStart'),
  ).map((name) => ({ name, offset: entry[name] }));
};

export const addSpanNetworkEvents = (
  span: Span,
  perf: PerformanceManager,
  entry: PerformanceResourceTiming,
) => {
  for (const { name, offset } of getResourceTimingMarks(entry)) {
    span.addEvent(name, perf.offsetToAbsoluteTime(offset));
  }
};
