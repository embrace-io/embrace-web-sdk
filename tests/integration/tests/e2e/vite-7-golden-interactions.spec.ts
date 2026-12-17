import type { ILogRecord } from '../../types.ts';
import {
  appliedLimitsOf,
  extendedMockApiTestExpect as expect,
  goldenFile,
  isEndedByTest,
  isEvent,
  isFirstInteraction,
  logRecordsOf,
  onlyScopes,
  SESSION_PARTS_SCOPE,
  spanRequests,
  testGolden as test,
} from '../../utils/index.ts';

const EXCEPTION_LIMIT = 500;
// The same throwing script from the page's origin and from the mock server
// under its other host name, which is a different origin.
const SAME_ORIGIN_THROWING_SCRIPT_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden-throw.js';
const CROSS_ORIGIN_THROWING_SCRIPT_URL =
  'http://127.0.0.1:3001/platforms/vite-7/golden/golden-throw.js';
// The rage-click window is 500ms, so after this long a window the part end
// failed to clear would have emitted a second record.
const PAST_RAGE_CLICK_WINDOW_MS = 600;

const isException = (body: string) => (record: ILogRecord) =>
  record.eventName === 'emb-exception' && record.body?.stringValue === body;

const interactionsFile = (browserName: string, scenario: string) =>
  goldenFile(browserName, 'interactions', scenario);

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: interactions', () => {
  test.beforeEach(async ({ requests, openGoldenPage, waitUntilSettled }) => {
    // Requesting the fixture installs the export route before the page loads.
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();
  });

  test('records the error of a cross-origin script without the details the browser hides', async ({
    page,
    waitForLogRecordMatching,
    browserName,
  }) => {
    // biome-ignore lint/suspicious/noSkippedTests: skips at runtime, in the browser that does not mute the error
    test.skip(
      browserName === 'firefox',
      "Playwright's Firefox reports the error of a cross-origin script with its message and error object, so there is no muted error to record",
    );
    // Each script tag resolves once its script has run and the SDK's listener
    // has handled the error, so the order of emb.exception_number is fixed.
    await page.addScriptTag({ url: SAME_ORIGIN_THROWING_SCRIPT_URL });
    const sameOrigin = await waitForLogRecordMatching(
      'the same-origin script error',
      isException('golden script error'),
    );
    await page.addScriptTag({ url: CROSS_ORIGIN_THROWING_SCRIPT_URL });
    const crossOrigin = await waitForLogRecordMatching(
      'the muted cross-origin script error',
      isException('Script error.'),
    );

    expect([sameOrigin, crossOrigin]).toMatchGoldenLogRecords(
      interactionsFile(browserName, 'script-errors-records'),
    );
  });

  test('records uncaught errors and unhandled rejections as unhandled exceptions', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    // Each helper resolves after the SDK's listener has run, so the awaits fix
    // the order of emb.exception_number.
    await page.evaluate(async () => {
      const golden = window.GOLDEN;
      await golden.throwError('golden uncaught error');
      // An error event without an error, as for a muted cross-origin script.
      window.dispatchEvent(
        new ErrorEvent('error', { message: 'golden error event message' }),
      );
      await golden.throwValue('golden thrown string');
      await golden.throwValue({ code: 'golden-thrown-object' });
      await golden.rejectWithError('golden rejected error');
      await golden.rejectWithValue(undefined);
      await window.EMBRACE_SDK.flush();
    });

    const records: ILogRecord[] = [];

    for (const body of [
      'golden uncaught error',
      'golden error event message',
      'golden thrown string',
      '{"code":"golden-thrown-object"}',
      'golden rejected error',
      'undefined',
    ]) {
      records.push(
        await waitForLogRecordMatching(
          `the ${body} exception`,
          isException(body),
        ),
      );
    }

    expect(records).toMatchGoldenLogRecords(
      interactionsFile(browserName, 'exceptions-records'),
    );

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [SESSION_PARTS_SCOPE])).toMatchGoldenFile(
      interactionsFile(browserName, 'exceptions-session-part'),
    );
  });

  test('records an exception raised while the page is hidden as a background exception', async ({
    page,
    setPageVisibility,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await setPageVisibility('hidden');
    await page.evaluate(async () => {
      window.dispatchEvent(
        new ErrorEvent('error', { message: 'golden hidden error event' }),
      );
      await window.EMBRACE_SDK.flush();
    });

    expect(
      await waitForLogRecordMatching(
        'the hidden exception',
        isException('golden hidden error event'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'background-exception-record'),
    );
  });

  test('drops unhandled exceptions past the limit', async ({
    page,
    requests,
    waitForSessionPart,
  }) => {
    await page.evaluate((count) => {
      for (let index = 0; index < count; index++) {
        window.dispatchEvent(
          new ErrorEvent('error', {
            message: `golden error event ${index.toString()}`,
          }),
        );
      }

      window.EMBRACE_SDK.session.endUserSession();
    }, EXCEPTION_LIMIT + 1);

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );

    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.exception.drop.count': 1,
    });
    // The counter includes the exception the limit dropped.
    expect(part.attributes['emb.unhandled_exceptions_count']).toBe(
      EXCEPTION_LIMIT + 1,
    );

    // flush resolves once every export has a response, and the mock API
    // records each request before it responds.
    await page.evaluate(() => window.EMBRACE_SDK.flush());
    expect(
      requests
        .flatMap(logRecordsOf)
        .filter(
          (record) =>
            record.eventName === 'emb-exception' &&
            record.body?.stringValue?.startsWith('golden error event '),
        ),
    ).toHaveLength(EXCEPTION_LIMIT);
  });

  test('records a rage click from three clicks on one target', async ({
    page,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await page.locator('#interactions .rage').click({ clickCount: 3 });

    // Emitted when the rage-click window closes, 500ms after the first click.
    expect(
      await waitForLogRecordMatching('the rage-click', isEvent('rage-click')),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'rage-click-record'),
    );
  });

  test('records a rage tap that is still open when the part ends', async ({
    page,
    waitForLogRecordMatching,
    getLogRecords,
    browserName,
  }) => {
    // The taps, the part end and the flush run in one task, so the rage-click
    // window is still open when the part ends.
    await page.evaluate(async () => {
      const tap = (selector: string, clientX: number, clientY: number) => {
        const target = document.querySelector(selector);

        if (!target) {
          throw new Error(`No element matches ${selector}`);
        }

        target.dispatchEvent(
          new PointerEvent('click', {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerType: 'touch',
            clientX,
            clientY,
          }),
        );
      };

      tap('#interactions .rage', 800, 58);
      // Another target within the 50px radius counts.
      tap('body', 840, 100);
      // Another target outside the radius does not.
      tap('#root > div', 308, 208);
      // The first target counts at any distance.
      tap('#interactions .rage', 890, 100);
      window.EMBRACE_SDK.session.endUserSession();
      await window.EMBRACE_SDK.flush();
    });

    const firstInteraction = await waitForLogRecordMatching(
      'the tap first-interaction',
      isFirstInteraction('tap'),
    );
    const rageClick = await waitForLogRecordMatching(
      'the rage-click',
      isEvent('rage-click'),
    );
    const maxScrollDepth = await waitForLogRecordMatching(
      'the max-scroll-depth record',
      isEvent('max-scroll-depth'),
    );
    expect([
      firstInteraction,
      rageClick,
      maxScrollDepth,
    ]).toMatchGoldenLogRecords(
      interactionsFile(browserName, 'rage-tap-part-end-records'),
    );

    await page.evaluate(async (delayMs) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await window.EMBRACE_SDK.flush();
    }, PAST_RAGE_CLICK_WINDOW_MS);
    expect(getLogRecords().filter(isEvent('rage-click'))).toHaveLength(1);
  });

  test('records a keypress as the first interaction, then a click as the next part first interaction', async ({
    page,
    waitForLogRecordMatching,
    browserName,
  }) => {
    // The button is in view, so focusing it does not scroll, which would make
    // the scroll the first interaction.
    await page.locator('#interactions button').press('Enter');
    await page.evaluate(() => window.EMBRACE_SDK.flush());
    const keypress = await waitForLogRecordMatching(
      'the keypress first-interaction',
      isFirstInteraction('keypress'),
    );

    await page.evaluate(() => {
      window.EMBRACE_SDK.session.endUserSession();
    });
    await page.locator('#root > div').click();
    await page.evaluate(() => window.EMBRACE_SDK.flush());
    const click = await waitForLogRecordMatching(
      'the click first-interaction',
      isFirstInteraction('click'),
    );

    expect([keypress, click]).toMatchGoldenLogRecords(
      interactionsFile(
        browserName,
        'first-interaction-keypress-then-click-records',
      ),
    );
  });

  test('records a keydown on the document as a first interaction without an element', async ({
    page,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await page.evaluate(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
      await window.EMBRACE_SDK.flush();
    });

    expect(
      await waitForLogRecordMatching(
        'the keypress first-interaction',
        isFirstInteraction('keypress'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(
        browserName,
        'first-interaction-document-keydown-record',
      ),
    );
  });

  test('records the view name of tracked clicks and skips SVG and disabled targets', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    // The click targets are more than 50px apart, so they make no rage click.
    // An SVG element is not an HTMLElement, so the part records no click span
    // event for it, but it is still the first interaction.
    await page.locator('#interactions rect').click();
    // Playwright treats only form controls as disabled, so it clicks this.
    await page.locator('#interactions div[disabled]').click();
    // Longer than 30 characters, so the view name truncates it.
    await page.locator('#root > div').click();
    await page.locator('#interactions button').click();
    await endUserSession({ flush: true });

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(
      (part.span.events ?? []).filter((event) => event.name === 'click'),
    ).toHaveLength(2);
    expect(onlyScopes(part.request, [SESSION_PARTS_SCOPE])).toMatchGoldenFile(
      interactionsFile(browserName, 'clicks-session-part'),
    );
    expect(
      await waitForLogRecordMatching(
        'the click first-interaction',
        isFirstInteraction('click'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'clicks-svg-first-interaction-record'),
    );
  });

  test('records a window scroll as the first interaction and its depth at part end', async ({
    waitForLogRecordMatching,
    addSpacer,
    scrollToAndWait,
    endUserSession,
    browserName,
  }) => {
    await addSpacer(3000);
    // Half of the 2280px scrollable range.
    await scrollToAndWait(1140);
    await endUserSession({ flush: true });

    const firstInteraction = await waitForLogRecordMatching(
      'the scroll first-interaction',
      isFirstInteraction('scroll'),
    );
    const maxScrollDepth = await waitForLogRecordMatching(
      'the max-scroll-depth record',
      isEvent('max-scroll-depth'),
    );
    expect([firstInteraction, maxScrollDepth]).toMatchGoldenLogRecords(
      interactionsFile(browserName, 'scroll-records'),
    );
  });

  test('clamps the max scroll depth to a document that shrank but still contains it', async ({
    page,
    waitForLogRecordMatching,
    addSpacer,
    scrollToAndWait,
    browserName,
  }) => {
    await addSpacer(3000);
    // Scrolls to the bottom, 2280px.
    await scrollToAndWait(99_999);
    // Shrinks and ends the part in one task, so the depth reached is still
    // the one recorded. 2280px is within the 2500px document but past its
    // 1780px scrollable range.
    await page.evaluate(async () => {
      const spacer = document.getElementById('golden-spacer');

      if (!spacer) {
        throw new Error('No spacer on the page');
      }

      spacer.style.height = '2500px';
      window.EMBRACE_SDK.session.endUserSession();
      await window.EMBRACE_SDK.flush();
    });

    expect(
      await waitForLogRecordMatching(
        'the max-scroll-depth record',
        isEvent('max-scroll-depth'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'max-scroll-depth-clamped-record'),
    );
  });

  test('omits the max scroll depth percent when the document shrank below the depth reached', async ({
    page,
    waitForLogRecordMatching,
    addSpacer,
    scrollToAndWait,
    browserName,
  }) => {
    await addSpacer(3000);
    await scrollToAndWait(2000);
    // Without the spacer the page fits the viewport, so 2000px is past any
    // depth it allows.
    await page.evaluate(async () => {
      document.getElementById('golden-spacer')?.remove();
      window.EMBRACE_SDK.session.endUserSession();
      await window.EMBRACE_SDK.flush();
    });

    expect(
      await waitForLogRecordMatching(
        'the max-scroll-depth record',
        isEvent('max-scroll-depth'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'max-scroll-depth-stale-record'),
    );
  });

  test('omits the max scroll depth percent and document height when the document has no root element', async ({
    page,
    waitForLogRecordMatching,
    addSpacer,
    scrollToAndWait,
    browserName,
  }) => {
    await addSpacer(3000);
    await scrollToAndWait(1140);
    await page.evaluate(async () => {
      document.documentElement.remove();
      window.EMBRACE_SDK.session.endUserSession();
      await window.EMBRACE_SDK.flush();
    });

    expect(
      await waitForLogRecordMatching(
        'the max-scroll-depth record',
        isEvent('max-scroll-depth'),
      ),
    ).toMatchGoldenLogRecord(
      interactionsFile(browserName, 'max-scroll-depth-no-root-record'),
    );
  });
});

test.describe('Vite 7 golden page: click configuration', () => {
  test('applies the configured click filter and element text', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage(['click-options']);
    await waitUntilSettled();

    // Filtered out by the configured shouldTrack.
    await page.locator('#interactions .rage').click();
    await page.locator('#interactions button').click();
    await endUserSession({ flush: true });

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(
      (part.span.events ?? []).filter((event) => event.name === 'click'),
    ).toHaveLength(1);
    expect(onlyScopes(part.request, [SESSION_PARTS_SCOPE])).toMatchGoldenFile(
      interactionsFile(browserName, 'click-options-session-part'),
    );
  });
});
