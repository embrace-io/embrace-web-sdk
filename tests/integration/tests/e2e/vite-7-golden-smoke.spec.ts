import {
  extendedMockApiTestExpect as expect,
  goldenFile,
  isEndedByTest,
  isWebVital,
  logsThrough,
  spanRequests,
  testGolden as test,
  withoutLogRecords,
} from '../../utils/index.ts';

const isDomState = (record: { eventName?: string }) =>
  record.eventName === 'dom-state';

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page', () => {
  test('exports the same page-load spans and records on every run', async ({
    requests,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    waitForSessionPart,
    waitForPartEndRecords,
    browserName,
  }) => {
    await openGoldenPage();
    await waitUntilSettled();
    await endUserSession({ flush: true });
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    await waitForPartEndRecords(part.partId);

    expect(spanRequests(requests)).toHaveLength(1);
    // The browser reports an invalid navigation responseStart on some runs,
    // and then the SDK emits no ttfb record, so the golden leaves it out.
    expect([
      part.request,
      withoutLogRecords(
        logsThrough(requests, 'the part-end dom-state record', isDomState),
        isWebVital('ttfb'),
      ),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'smoke', 'load'));
  });

  test('exposes the global OTel API', async ({ page, openGoldenPage }) => {
    await openGoldenPage();

    // A second copy of @opentelemetry/api with an incompatible version would
    // get a no-op tracer, whose spans have an all-zero trace ID.
    expect(
      await page.evaluate(() => {
        const span = window.GOLDEN.otel.trace
          .getTracer('golden-smoke')
          .startSpan('golden-smoke');
        span.end();

        return span.spanContext().traceId;
      }),
    ).not.toBe('00000000000000000000000000000000');
  });
});
