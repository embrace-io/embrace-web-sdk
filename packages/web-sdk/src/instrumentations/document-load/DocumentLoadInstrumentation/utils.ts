/*
 * Adapted from OpenTelemetry document-load instrumentation
 * https://github.com/open-telemetry/opentelemetry-js-contrib/tree/cc7eff47e2e7bad7678241b766753d5bd6dbc85f/packages/instrumentation-document-load
 */

import type { Span } from '@opentelemetry/api';
import type { PerformanceManager } from '../../../utils/index.ts';
import { EventNames } from './enums/EventNames.ts';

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

/*
 * Adapted from OpenTelemetry web-common
 * https://github.com/open-telemetry/opentelemetry-js/blob/experimental/v0.300.0/experimental/packages/web-common/src/utils-resource-timings.ts
 */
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

export const addSpanNetworkEvents = (
  span: Span,
  perf: PerformanceManager,
  entry: PerformanceResourceTiming,
) => {
  // A navigation entry starts at time origin, so its marks can be a real 0. On a TLS
  // navigation secureConnectionStart is at or after fetchStart, so 0 there means plain HTTP
  // https://fetch.spec.whatwg.org/#clamp-and-coarsen-connection-timing-info
  // https://github.com/open-telemetry/opentelemetry-js/issues/7017
  const isNavigation = entry.startTime === 0;
  for (const name of RESOURCE_TIMING_MARKS) {
    addSpanNetworkEvent(
      span,
      perf,
      name,
      entry[name],
      !isNavigation || name === 'secureConnectionStart',
    );
  }
};

/**
 * Adds browser features missing from the TypeScript 6.0 DOM lib:
 * - deliveryType: newly available https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/deliveryType
 * - renderBlockingStatus: no Safari support https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/renderBlockingStatus
 */
export type EmbracePerformanceResourceTiming = PerformanceResourceTiming & {
  deliveryType?: 'cache' | 'navigational-prefetch' | '';
  renderBlockingStatus?: 'blocking' | 'non-blocking';
};

const performancePaintNames: Partial<Record<string, EventNames>> = {
  'first-paint': EventNames.FIRST_PAINT,
  'first-contentful-paint': EventNames.FIRST_CONTENTFUL_PAINT,
};

export const addSpanPerformancePaintEvents = (
  span: Span,
  perf: PerformanceManager,
) => {
  const performancePaintTiming = window.performance.getEntriesByType('paint');
  performancePaintTiming.forEach(({ name, startTime }) => {
    const eventName = performancePaintNames[name];
    if (eventName) {
      span.addEvent(eventName, perf.offsetToAbsoluteTime(startTime));
    }
  });
};
