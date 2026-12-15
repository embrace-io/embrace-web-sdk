import type { Page } from 'playwright';
import type { ILogRecord } from '../../types.ts';
import type { EmbraceDataRequest } from '../../utils/index.ts';
import {
  extendedMockApiTestExpect as expect,
  GOLDEN_PAGE_URL,
  goldenFile,
  isWebVital,
  logRecordsOf,
  partTimeline,
  recordAttribute,
  SESSION_PARTS_SCOPE,
  spanRequests,
  testGolden as test,
  waitForDocumentLoad,
  waitForReceivedPayloads,
} from '../../utils/index.ts';

const UNLOAD_SCOPES = [
  SESSION_PARTS_SCOPE,
  'NavigationInstrumentation',
  'MaxScrollDepthInstrumentation',
  'DOMStateInstrumentation',
  'WebVitalsInstrumentation',
  'FirstInteractionInstrumentation',
  'embrace-web-sdk-logs',
];
// Firefox reports no TTFB on some runs (see navigationReportsTtfb), and the
// INP of the key press is reported only once web-vitals has processed its
// Event Timing entry in an idle callback.
const UNPINNED_VITALS = ['ttfb', 'inp'];

const isPinned = (record: ILogRecord): boolean =>
  !UNPINNED_VITALS.some((name) => isWebVital(name)(record));

const isEventNamed =
  (eventName: string) =>
  (record: ILogRecord): boolean =>
    record.eventName === eventName;

const recordsOf = (payloads: EmbraceDataRequest[]): ILogRecord[] =>
  payloads.flatMap(logRecordsOf);

// Each part ends with one spans export and one max-scroll-depth and dom-state
// record, so a sequence is complete once every part has all three.
const hasEndedParts =
  (count: number) =>
  (payloads: EmbraceDataRequest[]): boolean =>
    spanRequests(payloads).length >= count &&
    recordsOf(payloads).filter(isEventNamed('max-scroll-depth')).length >=
      count &&
    recordsOf(payloads).filter(isEventNamed('dom-state')).length >= count;

const userSessionIdOf = async (page: Page): Promise<string> => {
  const userSessionId = await page.evaluate(() =>
    window.EMBRACE_SDK.session.getUserSessionId(),
  );

  if (!userSessionId) {
    throw new Error('The golden page has no user session');
  }

  return userSessionId;
};

// A trusted key press lets web-vitals finalize LCP while the page is alive.
// Otherwise the unloading document reports it during unload, and whether that
// record reaches the server first depends on how fast the browser tears the
// page down. web-vitals stops listening after the first input, so the press
// waits until the browser has reported an LCP candidate.
const finalizeLcp = async (page: Page, userSessionId: string) => {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        new PerformanceObserver((_list, observer) => {
          observer.disconnect();
          resolve();
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      }),
  );
  await page.keyboard.press('Shift');
  await waitForReceivedPayloads(userSessionId, 'the lcp record', (payloads) =>
    recordsOf(payloads).some(isWebVital('lcp')),
  );
};

const unloadFile = (browserName: string, scenario: string) =>
  goldenFile(browserName, 'unload', scenario);

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: unload', () => {
  test('flushes the part when script navigates the page away', async ({
    page,
    openGoldenPage,
    browserName,
  }) => {
    await openGoldenPage();
    const userSessionId = await userSessionIdOf(page);
    await finalizeLcp(page, userSessionId);

    await Promise.all([
      page.waitForURL('about:blank'),
      page.evaluate(() => {
        window.location.href = 'about:blank';
      }),
    ]);

    const payloads = await waitForReceivedPayloads(
      userSessionId,
      'the part flushed on unload',
      hasEndedParts(1),
    );
    expect(spanRequests(payloads)).toHaveLength(1);
    expect(
      partTimeline(payloads, UNLOAD_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      unloadFile(browserName, 'script-navigation-sequence'),
    );
  });

  test('flushes the part when the page navigates away from the address bar', async ({
    page,
    openGoldenPage,
    browserName,
  }) => {
    await openGoldenPage();
    const userSessionId = await userSessionIdOf(page);
    await finalizeLcp(page, userSessionId);

    await page.goto('about:blank');

    const payloads = await waitForReceivedPayloads(
      userSessionId,
      'the part flushed on unload',
      hasEndedParts(1),
    );
    expect(spanRequests(payloads)).toHaveLength(1);
    expect(
      partTimeline(payloads, UNLOAD_SCOPES, isPinned),
    ).toMatchGoldenSequence(
      unloadFile(browserName, 'address-bar-navigation-sequence'),
    );
  });

  test('flushes the part when the page closes', async ({
    page,
    openGoldenPage,
    browserName,
  }) => {
    await openGoldenPage();
    const userSessionId = await userSessionIdOf(page);
    await finalizeLcp(page, userSessionId);

    await page.close();

    const payloads = await waitForReceivedPayloads(
      userSessionId,
      'the part flushed on close',
      hasEndedParts(1),
    );
    expect(spanRequests(payloads)).toHaveLength(1);
    expect(
      partTimeline(payloads, UNLOAD_SCOPES, isPinned),
    ).toMatchGoldenSequence(unloadFile(browserName, 'page-close-sequence'));
  });

  test('flushes the part on navigation and continues the user session on the next page', async ({
    page,
    openGoldenPage,
    endUserSession,
    browserName,
  }) => {
    await openGoldenPage();
    const userSessionId = await userSessionIdOf(page);
    await finalizeLcp(page, userSessionId);

    const nextPageURL = `${GOLDEN_PAGE_URL}?next`;
    await Promise.all([
      page.waitForURL(nextPageURL),
      page.evaluate((url) => {
        window.location.href = url;
      }, nextPageURL),
    ]);
    await waitForDocumentLoad(page);
    expect(await userSessionIdOf(page)).toBe(userSessionId);
    // The next page reports its FCP after it loads, so ending the part first
    // would leave the record out of it on some runs.
    await waitForReceivedPayloads(
      userSessionId,
      'the fcp record of the next page',
      (payloads) =>
        recordsOf(payloads).some(
          (record) =>
            isWebVital('fcp')(record) &&
            recordAttribute(record, 'browser.url.full') === nextPageURL,
        ),
    );
    await endUserSession({ flush: true });

    const payloads = await waitForReceivedPayloads(
      userSessionId,
      'the part flushed on unload and the part of the next page',
      hasEndedParts(2),
    );
    expect(spanRequests(payloads)).toHaveLength(2);
    expect(
      partTimeline(payloads, UNLOAD_SCOPES, isPinned),
    ).toMatchGoldenSequence(unloadFile(browserName, 'next-page-sequence'));
  });
});
