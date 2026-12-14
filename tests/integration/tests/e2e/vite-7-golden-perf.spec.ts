import type { Page } from 'playwright';
import type { ILogRecord } from '../../types.ts';
import {
  appliedLimitsOf,
  extendedMockApiTestExpect as expect,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedBy,
  isEndedByTest,
  isEvent,
  isWebVital,
  mergedLogsRequest,
  navigationReportsTtfb,
  onlyScopes,
  recordAttribute,
  SESSION_PARTS_SCOPE,
  spanRequests,
  spansOf,
  testGolden as test,
  waitForDocumentLoad,
  withoutLogRecords,
} from '../../utils/index.ts';

const DOCUMENT_LOAD_SCOPE = 'DocumentLoadInstrumentation';
const ELEMENT_TIMING_SCOPE = 'ElementTimingInstrumentation';
const NAVIGATION_SCOPE = 'NavigationInstrumentation';
const SOFT_NAVIGATION_SCOPE = 'SoftNavigationPerformanceInstrumentation';
const WEB_VITALS_SCOPE = 'WebVitalsInstrumentation';
const SOFT_NAVIGATION_SPAN = 'Soft Navigation';
const NEXT_PATH = '/platforms/vite-7/golden/next';
const HEALTH_CHECK_URL = 'http://localhost:3001/health-check';
const HOLD_IMAGE_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden-hold-load.png';
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
// Longer than the 2048 characters the SDK keeps of a script URL, in both the
// long animation frame records and the INP script attribution.
const PADDED_HELPERS_QUERY = `?pad=${'a'.repeat(2100)}`;
const LONG_FRAME_COUNT = 2;
const LONG_FRAME_MS = 800;
const ELEMENT_TIMING_LIMIT = 100;
const CLS_LAYOUT_SHIFT_LIMIT = 50;
// Above 1800ms the TTFB rating is poor, and the FCP that follows within
// 800ms is still below the 3000ms poor threshold of FCP.
const SLOW_DOCUMENT_DELAY_MS = 2200;

type ElementTimingEntry = PerformanceEntry & {
  identifier: string;
  element: Element | null;
};

const perfFile = (browserName: string, scenario: string) =>
  goldenFile(browserName, 'perf', scenario);

const flush = (page: Page) => page.evaluate(() => window.EMBRACE_SDK.flush());

// Firefox and WebKit report none of these entry types, so the instrumentation
// that observes one emits nothing there.
const skipUnlessChromium = (browserName: string, entryType: string) => {
  // biome-ignore lint/suspicious/noSkippedTests: skips at runtime, in the browsers that lack the entry type
  test.skip(
    browserName !== 'chromium',
    `Only Chromium reports '${entryType}' entries`,
  );
};

// The document's own response, held back before it is fulfilled.
const serveGoldenPageSlowly = (page: Page) =>
  page.route(GOLDEN_PAGE_URL, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, SLOW_DOCUMENT_DELAY_MS));
    await route.fulfill({ response });
  });

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: long animation frames', () => {
  test('reports the long frames of a part and the scripts that ran in them', async ({
    page,
    requests,
    openGoldenPage,
    loadHelpers,
    armEntryBarrier,
    endUserSession,
    waitForLogRecordMatching,
    browserName,
  }) => {
    skipUnlessChromium(browserName, 'long-animation-frame');
    expect(requests).toHaveLength(0);
    await openGoldenPage(['loaf']);
    await loadHelpers(PADDED_HELPERS_QUERY);

    const framesSeen = await armEntryBarrier({
      type: 'long-animation-frame',
      scriptURLIncludes: 'golden-helpers.js',
      count: LONG_FRAME_COUNT,
      buffered: true,
    });
    await page.evaluate(
      ([count, ms]) => window.goldenLongFrames(count, ms),
      [LONG_FRAME_COUNT, LONG_FRAME_MS],
    );
    await framesSeen.reached();

    // Ended from a script, so no frame of the part handles a UI event.
    await endUserSession({ flush: true });
    const report = await waitForLogRecordMatching(
      'the long animation frame report',
      isEvent('emb-loaf-report'),
    );
    const scripts = await waitForLogRecordMatching(
      'the long animation frame scripts',
      isEvent('emb-loaf-scripts'),
    );
    expect([report, scripts]).toMatchGoldenLogRecords(
      perfFile(browserName, 'loaf-records'),
    );

    // The golden masks these numbers, since load-time frames are counted on
    // some runs only. Those frames can only raise them.
    expect(
      recordAttribute(report, 'emb.tbd.loaf_count'),
    ).toBeGreaterThanOrEqual(LONG_FRAME_COUNT);
    expect(
      recordAttribute(report, 'emb.tbd.loaf_longest_duration'),
    ).toBeGreaterThanOrEqual(LONG_FRAME_MS);
    expect(
      recordAttribute(report, 'emb.tbd.loaf_total_duration'),
    ).toBeGreaterThanOrEqual(LONG_FRAME_COUNT * LONG_FRAME_MS);
    const summaries = JSON.parse(scripts.body?.stringValue ?? '{}') as Record<
      string,
      { count: number; total_duration: number }
    >;
    const helpers = Object.entries(summaries).find(([url]) =>
      url.includes('golden-helpers.js'),
    )?.[1];
    expect(helpers?.count).toBe(LONG_FRAME_COUNT);
    expect(helpers?.total_duration).toBeGreaterThanOrEqual(
      LONG_FRAME_COUNT * LONG_FRAME_MS,
    );
  });
});

test.describe('Vite 7 golden page: element timing', () => {
  test('exports a span for each element with an elementtiming attribute', async ({
    page,
    requests,
    openGoldenPage,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    skipUnlessChromium(browserName, 'element');
    // Registered before the SDK's observer, so it is notified first and
    // detaches the element before the SDK reads entry.element.
    await page.addInitScript(() => {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as ElementTimingEntry[]) {
          if (entry.identifier === 'golden-removed') {
            entry.element?.remove();
          }
        }
      }).observe({ type: 'element', buffered: true });
    });
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    // Added after the load event: elements painted during the load are
    // reported before zero time and so get a span that ends before it starts.
    await page.evaluate(() => {
      const image = document.createElement('img');
      image.src = './golden-element.svg';
      image.alt = '';
      image.setAttribute('elementtiming', 'golden-image');
      image.style.cssText = 'position:absolute;top:0;left:0';
      const text = document.createElement('p');
      text.setAttribute('elementtiming', 'golden-text');
      text.textContent = 'Golden text';
      text.style.cssText = 'position:absolute;top:40px;left:0;margin:0';
      const removed = document.createElement('p');
      removed.setAttribute('elementtiming', 'golden-removed');
      removed.textContent = 'Golden removed';
      removed.style.cssText = 'position:absolute;top:80px;left:0;margin:0';
      document.body.append(image, text, removed);
    });
    await waitForEndedSpans(
      ['golden-image', 'golden-text', 'golden-removed'].map((name) => ({
        name,
        scope: ELEMENT_TIMING_SCOPE,
      })),
    );

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [ELEMENT_TIMING_SCOPE])).toMatchGoldenFile(
      perfFile(browserName, 'element-timing-spans'),
    );
  });

  test('drops element timing entries past the limit', async ({
    page,
    openGoldenPage,
    armEntryBarrier,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    skipUnlessChromium(browserName, 'element');
    await openGoldenPage();

    const reported = await armEntryBarrier({
      type: 'element',
      count: ELEMENT_TIMING_LIMIT + 1,
    });
    // On one wrapped line inside the viewport, since an element that never
    // paints is never reported.
    await page.evaluate((count) => {
      const box = document.createElement('div');
      box.style.cssText =
        'position:absolute;top:0;left:0;width:1200px;display:flex;flex-wrap:wrap;font:8px monospace';

      for (let index = 0; index < count; index++) {
        const element = document.createElement('span');
        element.setAttribute(
          'elementtiming',
          `golden-limit-${index.toString()}`,
        );
        element.textContent = 'x';
        box.append(element);
      }

      document.body.append(box);
    }, ELEMENT_TIMING_LIMIT + 1);
    await reported.reached();

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.element_timing.drop.count': 1,
    });
    expect(
      spansOf(part.request).filter((span) =>
        span.name.startsWith('golden-limit-'),
      ),
    ).toHaveLength(ELEMENT_TIMING_LIMIT);
  });
});

test.describe('Vite 7 golden page: web vitals', () => {
  test('reports CLS with the layout shift that caused it', async ({
    page,
    openGoldenPage,
    loadHelpers,
    armEntryBarrier,
    setPageVisibility,
    waitForLogRecordMatching,
    browserName,
  }) => {
    skipUnlessChromium(browserName, 'layout-shift');
    await openGoldenPage();
    await loadHelpers();
    await page.evaluate(() => window.goldenAddShiftBox());

    const shifted = await armEntryBarrier({ type: 'layout-shift' });
    // No input comes first, since a shift within 500ms of one is excluded.
    await page.evaluate(() => window.goldenShiftBox(1, 50));
    await shifted.reached();

    await setPageVisibility('hidden');
    await flush(page);
    expect(
      await waitForLogRecordMatching('the cls web vital', isWebVital('cls')),
    ).toMatchGoldenLogRecord(perfFile(browserName, 'cls-record'));
  });

  test('keeps the first 50 layout shifts of CLS and counts the rest', async ({
    page,
    openGoldenPage,
    loadHelpers,
    armEntryBarrier,
    setPageVisibility,
    waitForLogRecordMatching,
    browserName,
  }) => {
    skipUnlessChromium(browserName, 'layout-shift');
    await openGoldenPage();
    await loadHelpers();
    await page.evaluate(() => window.goldenAddShiftBox());

    const shifted = await armEntryBarrier({
      type: 'layout-shift',
      count: CLS_LAYOUT_SHIFT_LIMIT + 1,
    });
    // One move per frame for about a second, so every shift falls in one
    // session window. Chromium merges some frames, so the number of shifts
    // varies and is read back rather than pinned in a golden.
    await page.evaluate(
      (frames) => window.goldenShiftBox(frames, 10),
      CLS_LAYOUT_SHIFT_LIMIT + 10,
    );
    await shifted.reached();
    const shifts = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          new PerformanceObserver((list, observer) => {
            observer.disconnect();
            resolve(list.getEntries().length);
          }).observe({ type: 'layout-shift', buffered: true });
        }),
    );

    await setPageVisibility('hidden');
    await flush(page);
    const cls = await waitForLogRecordMatching(
      'the cls web vital',
      isWebVital('cls'),
    );
    expect(
      JSON.parse(
        String(
          recordAttribute(cls, 'emb.web_vital.attribution.clsLayoutShifts'),
        ),
      ),
    ).toHaveLength(CLS_LAYOUT_SHIFT_LIMIT);
    expect(
      recordAttribute(
        cls,
        'emb.web_vital.attribution.clsLayoutShiftsDroppedCount',
      ),
    ).toBe(shifts - CLS_LAYOUT_SHIFT_LIMIT);
  });

  test('reports INP with the element, the scripts and the route of the interaction', async ({
    page,
    openGoldenPage,
    loadHelpers,
    armEntryBarrier,
    drainIdleCallbacks,
    setPageVisibility,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await openGoldenPage();
    await loadHelpers(PADDED_HELPERS_QUERY);
    // 300ms puts INP between its 200ms and 500ms thresholds. The route is set
    // before the input, since a web vital takes the page of its entry.
    await page.evaluate((path) => {
      window.EMBRACE_SDK.page.setCurrentRoute({
        url: location.pathname,
        path,
        label: 'Golden INP page',
      });
      window.goldenAddButton({
        id: 'golden-inp',
        label: 'Golden INP',
        busyMs: 300,
      });
    }, '/platforms/vite-7/golden/:page');

    const clicked = await armEntryBarrier({
      type: 'event',
      name: 'click',
      durationThreshold: 16,
      hasInteractionId: true,
    });
    await page.locator('#golden-inp').click();
    await clicked.reached();
    await drainIdleCallbacks();

    await setPageVisibility('hidden');
    await flush(page);
    expect(
      await waitForLogRecordMatching('the inp web vital', isWebVital('inp')),
    ).toMatchGoldenLogRecord(perfFile(browserName, 'inp-record'));
  });

  test('reports LCP without element attributes once its element is removed', async ({
    page,
    openGoldenPage,
    armEntryBarrier,
    drainIdleCallbacks,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await openGoldenPage();
    const painted = await armEntryBarrier({
      type: 'largest-contentful-paint',
      buffered: true,
    });
    await painted.reached();
    await page.evaluate(() =>
      document.getElementById('root')?.replaceChildren(),
    );

    // web-vitals reports LCP after a trusted input, which a faked
    // visibilitychange is not.
    await page.keyboard.press('Shift');
    await drainIdleCallbacks();
    await flush(page);
    expect(
      await waitForLogRecordMatching('the lcp web vital', isWebVital('lcp')),
    ).toMatchGoldenLogRecord(
      perfFile(browserName, 'lcp-without-element-record'),
    );
  });

  test('rates the FCP of a slow document response', async ({
    page,
    openGoldenPage,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await serveGoldenPageSlowly(page);
    await openGoldenPage();
    await flush(page);
    expect(
      await waitForLogRecordMatching('the fcp web vital', isWebVital('fcp')),
    ).toMatchGoldenLogRecord(perfFile(browserName, 'slow-document-fcp-record'));
  });

  test('rates the TTFB of a slow document response', async ({
    page,
    openGoldenPage,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await serveGoldenPageSlowly(page);
    await openGoldenPage();
    // WebKit reports no responseStart for a document Playwright fulfills, and
    // Firefox an invalid one on some runs.
    // biome-ignore lint/suspicious/noSkippedTests: skips at runtime, once the page shows the browser reported no TTFB
    test.skip(
      !(await page.evaluate(navigationReportsTtfb)),
      'web-vitals reports no TTFB without a valid navigation responseStart',
    );
    await flush(page);
    expect(
      await waitForLogRecordMatching('the ttfb web vital', isWebVital('ttfb')),
    ).toMatchGoldenLogRecord(
      perfFile(browserName, 'slow-document-ttfb-record'),
    );
  });
});

test.describe('Vite 7 golden page: navigation types', () => {
  test('reports a back-forward navigation', async ({
    page,
    openGoldenPage,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await openGoldenPage();
    await page.goto(HEALTH_CHECK_URL);
    // Playwright's browsers do not restore the page from the back-forward
    // cache, so the page loads again.
    await page.goBack();
    await waitForDocumentLoad(page);
    await flush(page);
    expect(
      await waitForLogRecordMatching(
        'the back-forward fcp web vital',
        isWebVital('fcp', 'back-forward'),
      ),
    ).toMatchGoldenLogRecord(perfFile(browserName, 'back-forward-fcp-record'));
  });

  test('reports the web vitals of a back-forward cache restore', async ({
    page,
    openGoldenPage,
    waitUntilSettled,
    waitForLogRecordMatching,
    browserName,
  }) => {
    await openGoldenPage();
    await waitUntilSettled();
    // The pageshow event a restore from the back-forward cache fires.
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent('pageshow', { persisted: true }),
      ),
    );
    const records: ILogRecord[] = [];

    for (const name of ['ttfb', 'fcp', 'lcp']) {
      records.push(
        await waitForLogRecordMatching(
          `the back-forward-cache ${name} web vital`,
          isWebVital(name, 'back-forward-cache'),
        ),
      );
    }

    expect(records).toMatchGoldenLogRecords(
      perfFile(browserName, 'back-forward-cache-records'),
    );
  });

  for (const [navigationType, override] of [
    [
      'restore',
      () => {
        Object.defineProperty(document, 'wasDiscarded', { value: true });
      },
    ],
    [
      'prerender',
      () => {
        Object.defineProperty(
          PerformanceNavigationTiming.prototype,
          'activationStart',
          { get: () => 1 },
        );
      },
    ],
  ] as const) {
    test(`reports a ${navigationType} navigation`, async ({
      page,
      openGoldenPage,
      waitForLogRecordMatching,
      browserName,
    }) => {
      // Playwright cannot discard or prerender a page, so the properties
      // web-vitals reads to tell those navigations apart are overridden
      // before any page script runs.
      await page.addInitScript(override);
      await openGoldenPage();
      await flush(page);
      expect(
        await waitForLogRecordMatching(
          `the ${navigationType} fcp web vital`,
          isWebVital('fcp', navigationType),
        ),
      ).toMatchGoldenLogRecord(
        perfFile(browserName, `${navigationType}-fcp-record`),
      );
    });
  }
});

test.describe('Vite 7 golden page: paint and DOM state', () => {
  test('adds the paint events to documentLoad and counts the images above the fold', async ({
    page,
    requests,
    openGoldenPage,
    endUserSession,
    waitForSessionPart,
    waitForPartEndRecords,
    browserName,
  }) => {
    // Chromium alone reports first-paint.
    const paintEntries =
      browserName === 'chromium'
        ? ['first-paint', 'first-contentful-paint']
        : ['first-contentful-paint'];
    // The image is added once the document is parsed, so it holds the load
    // event while the page paints, and it is above the fold when the SDK
    // counts the images at the load event.
    await page.addInitScript((src) => {
      document.addEventListener('DOMContentLoaded', () => {
        const image = new Image(1, 1);
        image.src = src;
        image.alt = '';
        document.body.append(image);
      });
    }, HOLD_IMAGE_URL);
    await page.route(HOLD_IMAGE_URL, async (route) => {
      await page.waitForFunction(
        (names) =>
          names.every(
            (name) => performance.getEntriesByName(name, 'paint').length > 0,
          ),
        paintEntries,
      );
      await route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: ONE_PIXEL_PNG,
      });
    });
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    const [, domState] = await waitForPartEndRecords(part.partId);
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [DOCUMENT_LOAD_SCOPE])).toMatchGoldenFile(
      perfFile(browserName, 'paint-spans'),
      { keepPaintEvents: true },
    );
    expect(domState).toMatchGoldenLogRecord(
      perfFile(browserName, 'paint-dom-state-record'),
    );
  });
});

test.describe('Vite 7 golden page: soft navigation', () => {
  test('rolls the part over on a soft navigation and exports its span', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    loadHelpers,
    armEntryBarrier,
    drainIdleCallbacks,
    waitForEndedSpans,
    waitForSessionPart,
    setPageVisibility,
    waitForLogRecordMatching,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();
    // web-vitals finalizes LCP after a trusted input. Without this one, the
    // click below finalizes it, and Firefox reports the paint the click
    // causes as the page load's LCP, timed by how long the test took to
    // reach the click.
    await page.keyboard.press('Shift');
    await drainIdleCallbacks();
    await loadHelpers();
    // The handler blocks long enough for the click to pass the 16ms Event
    // Timing threshold the polyfill observes with.
    await page.evaluate((path) => {
      window.goldenAddButton({
        id: 'golden-soft-navigation',
        label: 'Golden soft navigation',
        busyMs: 60,
        softNavigateTo: path,
      });
    }, NEXT_PATH);

    const isNative = browserName === 'chromium';
    expect(
      await page.evaluate(() =>
        PerformanceObserver.supportedEntryTypes.includes('soft-navigation'),
      ),
    ).toBe(isNative);

    const clicked = await armEntryBarrier({
      type: 'event',
      name: 'click',
      durationThreshold: 16,
      hasInteractionId: true,
    });
    await page.locator('#golden-soft-navigation').click();
    await clicked.reached();
    await waitForEndedSpans([
      { name: SOFT_NAVIGATION_SPAN, scope: SOFT_NAVIGATION_SCOPE },
    ]);
    const outgoing = await waitForSessionPart(
      'the part the soft navigation ended',
      isEndedBy('web_soft_navigation'),
    );

    const vitals = [isWebVital('lcp', 'navigate')];

    if (isNative) {
      // The soft navigation's LCP is reported after the next trusted input.
      const contentfulPaint = await armEntryBarrier({
        type: 'interaction-contentful-paint',
        buffered: true,
      });
      await contentfulPaint.reached();
      await page.keyboard.press('Shift');
      vitals.push(
        isWebVital('fcp', 'soft-navigation'),
        isWebVital('lcp', 'soft-navigation'),
      );
    }

    await drainIdleCallbacks();
    await flush(page);

    for (const [index, isVital] of vitals.entries()) {
      await waitForLogRecordMatching(`web vital ${index.toString()}`, isVital);
    }

    await setPageVisibility('hidden');
    const incoming = await waitForSessionPart(
      'the part the page ended when hidden',
      isEndedBy('background'),
    );
    expect(spanRequests(requests)).toHaveLength(2);

    const scopes = [
      SESSION_PARTS_SCOPE,
      NAVIGATION_SCOPE,
      SOFT_NAVIGATION_SCOPE,
    ];
    // A sequence numbers part IDs across the spans and the records, so each
    // record must carry the part it was measured in.
    expect([
      onlyScopes(outgoing.request, scopes),
      onlyScopes(incoming.request, scopes),
      onlyScopes(
        withoutLogRecords(
          mergedLogsRequest(requests),
          (record) => !vitals.some((isVital) => isVital(record)),
        ),
        [WEB_VITALS_SCOPE],
      ),
    ]).toMatchGoldenSequence(perfFile(browserName, 'soft-navigation-sequence'));
  });
});

test.describe('Vite 7 golden page: empty root', () => {
  test('adds an event to the session part when the root element empties', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage(['empty-root']);
    await waitUntilSettled();

    // The SDK logs this right before it adds the event, after a 500ms delay.
    const emptied = page.waitForEvent('console', (message) =>
      message.text().includes('root node was found to be empty'),
    );
    await page.evaluate(() =>
      document.getElementById('root')?.replaceChildren(),
    );
    await emptied;

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [SESSION_PARTS_SCOPE])).toMatchGoldenFile(
      perfFile(browserName, 'empty-root-session-part'),
    );
  });
});
