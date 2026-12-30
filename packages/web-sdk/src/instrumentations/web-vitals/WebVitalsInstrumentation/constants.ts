import { onCLS, onFCP, onINP, onLCP, onTTFB } from 'web-vitals/attribution';

export const WEB_VITAL_EVENT_NAME = 'browser.web_vital';
export const MAX_LOAF_SCRIPT_URL_LENGTH = 2048;
export const MAX_LOAF_SCRIPT_ENTRIES = 250;
export const MAX_CLS_LAYOUT_SHIFTS = 50;
export const ALL_WEB_VITALS = ['CLS', 'INP', 'LCP', 'FCP', 'TTFB'] as const;
/**
 * Array.prototype methods web-vitals calls, with no fallback, for each metric. Where one is missing the metric throws
 * in the page, and CLS is also reported as 0. LCP calls findLast only for an element with a URL, such as an image.
 * Checked once on enable, so a polyfill must load before initSDK. Recheck when upgrading web-vitals.
 */
export const WEB_VITALS_ID_TO_ARRAY_METHODS: Record<
  (typeof ALL_WEB_VITALS)[number],
  ReadonlyArray<'at' | 'findLast'>
> = {
  CLS: ['at'],
  INP: ['at'],
  LCP: ['at', 'findLast'],
  FCP: ['at'],
  TTFB: [],
};
export const WEB_VITALS_ID_TO_LISTENER = {
  /**
   *  Cumulative Layout Shift (CLS)
   *  https://web.dev/articles/cls
   *
   *  Measures _unexpected_ layout shifts throughout the lifespan of a page load. User-initiated shifts, e.g. showing
   *  a loading indicator after a user clicked a button that triggered a network request, are excluded since these are
   *  expected.
   *
   *  onCLS is always called when the page's visibility state changes to hidden and may be called multiple times for
   *  a single page load.
   *
   *  SPA Note: Since this is cumulative it could be misleading in a SPA, e.g. you might cross the threshold from
   *  good -> bad on Page 3 but the largest contributor to your score might have occurred on Page 1
   */
  CLS: onCLS,

  /**
   * First Contentful Paint (FCP)
   * https://web.dev/articles/fcp
   *
   * Measures from first hard page load to when the first "content" (text, image, svg elements, etc.) is rendered
   *
   * Only measured once per page load
   */
  FCP: onFCP,

  /**
   * Largest Contentful Paint (LCP)
   * https://web.dev/articles/lcp
   *
   * Uses heuristics to try and measure when the "main" content has been rendered on the page. Size is a factor, but
   * certain elements that likely represent backgrounds or splash screens are excluded.
   *
   * As the page loads the element considered the largest could change, once the user interacts with the page these
   * entries stop getting reported and the metric is ready
   *
   * Only measured once per page load
   */
  LCP: onLCP,

  /**
   * Interaction to Next Paint (INP)
   * https://web.dev/articles/inp
   *
   * Measures how long it takes from a user interaction until the next paint. The final INP value is the longest
   * interaction observed, ignoring outliers.
   *
   * onINP is always called when the page's visibility state changes to hidden and may be called multiple times for
   * a single page load.
   *
   * Each interaction is not reported even when setting reportAllChanges=true, just when an interaction causes an
   * increase to INP.
   */
  INP: onINP,

  /**
   * Time to First Byte (TTFB)
   * https://web.dev/articles/ttfb
   *
   * Measures the time between the request for a resource and when the first byte of a response begins to arrive.
   */
  TTFB: onTTFB,

  // Omitting onFID since FID (First Input Delay) has been deprecated
  FID: undefined,
} as const;
