import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

type ExportedSpan = { name: string; attributes: Record<string, unknown> };

declare global {
  interface Window {
    EXPORTED_SPANS: ExportedSpan[];
  }
}

const REVALIDATION_URL = 'http://localhost:3001/public/cdn/revalidation.html';
// The debug collector answers a conditional request for these with 304
const REVALIDATED_PATHS = [
  '/revalidation/script.js',
  '/revalidation/style.css',
  '/revalidation/image.gif',
];
const SPAN_ENDED_TEXT =
  'EmbraceSessionPartBatchedSpanProcessor non-session-part span ended';
// documentLoad, documentFetch, and a resource fetch span for the SDK bundle
// and for each revalidated path
const EXPECTED_SPANS = 3 + REVALIDATED_PATHS.length;

const resourceSpanFor = (spans: ExportedSpan[], path: string) =>
  spans.find(
    (span) =>
      span.name === 'resourceFetch' &&
      String(span.attributes['url.full']).endsWith(path),
  );

// Loads the page, waits for the document-load spans to end, and flushes them
// to the page's exporter. Returns the spans of this load.
const loadAndExport = async (page: Page) => {
  let endedSpans = 0;
  const countEndedSpans = (message: { text: () => string }) => {
    if (message.text().includes(SPAN_ENDED_TEXT)) {
      endedSpans++;
    }
  };
  page.on('console', countEndedSpans);

  await page.goto(REVALIDATION_URL);
  await expect
    .poll(() => endedSpans, { message: 'document-load spans ended' })
    .toBeGreaterThanOrEqual(EXPECTED_SPANS);
  page.off('console', countEndedSpans);

  return page.evaluate(async () => {
    await window.EMBRACE_SDK.flush();
    return window.EXPORTED_SPANS;
  });
};

test.describe('CDN revalidation E2E Tests', () => {
  test('it should flag the resources that a second page load revalidates', async ({
    page,
  }) => {
    const firstLoad = await loadAndExport(page);
    for (const path of REVALIDATED_PATHS) {
      const span = resourceSpanFor(firstLoad, path);
      expect(span, `${path} on the first load`).toBeDefined();
      expect(
        span?.attributes['http.response.cache_revalidated'],
        `${path} on the first load`,
      ).toBeUndefined();
    }

    const secondLoad = await loadAndExport(page);
    for (const path of REVALIDATED_PATHS) {
      expect(
        resourceSpanFor(secondLoad, path)?.attributes[
          'http.response.cache_revalidated'
        ],
        `${path} on the second load`,
      ).toBe(true);
    }
  });
});
