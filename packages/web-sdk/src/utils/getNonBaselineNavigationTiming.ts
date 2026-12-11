/**
 * Adds browser features missing from the TypeScript 6.0 DOM lib:
 * - deliveryType: newly available https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/deliveryType
 * - renderBlockingStatus: no Safari support https://developer.mozilla.org/en-US/docs/Web/API/PerformanceResourceTiming/renderBlockingStatus
 * - notRestoredReasons: Limited availability https://developer.mozilla.org/en-US/docs/Web/API/PerformanceNavigationTiming/notRestoredReasons
 */
export type EmbracePerformanceNavigationTiming = PerformanceNavigationTiming & {
  deliveryType?: 'cache' | 'navigational-prefetch' | '';
  renderBlockingStatus?: 'blocking' | 'non-blocking';
  notRestoredReasons?: { reasons?: { reason: string }[] } | null;
};

export const getNonBaselineNavigationTiming = ():
  | EmbracePerformanceNavigationTiming
  | undefined =>
  window.performance.getEntriesByType('navigation')[0] as
    | EmbracePerformanceNavigationTiming
    | undefined;
