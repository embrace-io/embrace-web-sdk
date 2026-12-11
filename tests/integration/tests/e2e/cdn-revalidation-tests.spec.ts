import zlib from 'node:zlib';
import type { Page, Request } from '@playwright/test';
import type { IExportTraceServiceRequest, ISpan } from '../../types.ts';
import testWithMockApi, { expect } from '../../utils/test-with-mock-api.ts';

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

const resourceSpanFor = (spans: ISpan[], path: string) =>
  spans.find(
    (span) =>
      span.name === 'resourceFetch' &&
      span.attributes.some(
        (attribute) =>
          attribute.key === 'url.full' &&
          attribute.value.stringValue?.endsWith(path),
      ),
  );

const isRevalidated = (span: ISpan | undefined) =>
  span?.attributes.find(
    (attribute) => attribute.key === 'http.response.cache_revalidated',
  )?.value.boolValue;

// Loads the page, waits for the document-load spans to end, and hides the page
// so the session part ends and the SDK exports them. Returns the exported spans.
// The export requests are read with page.on('request') rather than the
// `requests` fixture, because page.route disables the HTTP cache, and with it
// the revalidation this test needs.
const loadAndExport = async (
  page: Page,
  setPageVisibility: (visibilityState: 'visible' | 'hidden') => Promise<void>,
) => {
  let endedSpans = 0;
  const countEndedSpans = (message: { text: () => string }) => {
    if (message.text().includes(SPAN_ENDED_TEXT)) {
      endedSpans++;
    }
  };
  const exportedSpans: ISpan[] = [];
  const collectExportedSpans = (request: Request) => {
    const body = request.postDataBuffer();
    if (!request.url().endsWith('/v2/spans') || !body) {
      return;
    }
    const data = JSON.parse(
      zlib.gunzipSync(body).toString('utf-8'),
    ) as IExportTraceServiceRequest;
    exportedSpans.push(
      ...(data.resourceSpans ?? []).flatMap((resourceSpans) =>
        resourceSpans.scopeSpans.flatMap(
          (scopeSpans) => scopeSpans.spans ?? [],
        ),
      ),
    );
  };
  page.on('console', countEndedSpans);
  page.on('request', collectExportedSpans);

  await page.goto(REVALIDATION_URL);
  await expect
    .poll(() => endedSpans, { message: 'document-load spans ended' })
    .toBeGreaterThanOrEqual(EXPECTED_SPANS);
  await setPageVisibility('hidden');
  await expect
    .poll(
      () =>
        REVALIDATED_PATHS.every((path) => resourceSpanFor(exportedSpans, path)),
      { message: 'resource fetch spans exported' },
    )
    .toBe(true);

  page.off('console', countEndedSpans);
  page.off('request', collectExportedSpans);
  return exportedSpans;
};

testWithMockApi.describe('CDN revalidation E2E Tests', () => {
  testWithMockApi(
    'it should flag the resources that a second page load revalidates',
    async ({ page, setPageVisibility }) => {
      const firstLoad = await loadAndExport(page, setPageVisibility);
      for (const path of REVALIDATED_PATHS) {
        expect(
          isRevalidated(resourceSpanFor(firstLoad, path)),
          `${path} on the first load`,
        ).toBeUndefined();
      }

      const secondLoad = await loadAndExport(page, setPageVisibility);
      for (const path of REVALIDATED_PATHS) {
        expect(
          isRevalidated(resourceSpanFor(secondLoad, path)),
          `${path} on the second load`,
        ).toBe(true);
      }
    },
  );
});
