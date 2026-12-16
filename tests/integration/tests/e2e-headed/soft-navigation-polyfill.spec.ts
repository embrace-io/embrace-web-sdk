// Headed-only test for the soft navigation polyfill. Run with:
//   npm run test:integration:headed
//
// The polyfill is active when the browser does not support the native
// soft-navigation PerformanceObserver entry type. Chromium 159 supports it even
// with --disable-features=SoftNavigationHeuristics, so the page hides it from
// supportedEntryTypes, as a browser without native support reports.
//
// Headless Chromium does not generate PerformanceEventTiming entries for
// Playwright synthetic clicks, so this test must run in headed mode where real
// user interactions produce real entries.
import type { IExportTraceServiceRequest } from '../../types.ts';
import testWithMockApi, { expect } from '../../utils/test-with-mock-api.ts';

const BASE_URL = 'http://localhost:3016';

type SPAFixture = {
  loadHome: () => Promise<void>;
  triggerSessionEnd: () => Promise<void>;
};

const test = testWithMockApi.extend<SPAFixture>({
  loadHome: async ({ page }, use) => {
    await use(async () => {
      await page.addInitScript(() => {
        const supportedEntryTypes =
          PerformanceObserver.supportedEntryTypes.filter(
            (type) => type !== 'soft-navigation',
          );
        Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', {
          get: () => supportedEntryTypes,
        });
      });
      await page.goto(BASE_URL);
      await page.waitForFunction(() =>
        window.EMBRACE_SDK?.session.getUserSessionId(),
      );
    });
  },

  triggerSessionEnd: async ({ setPageVisibility }, use) => {
    await use(async () => {
      await setPageVisibility('hidden');
    });
  },
});

test.describe('Soft Navigation Polyfill', () => {
  test('emits a Soft Navigation span with source=polyfill on link click', async ({
    page,
    loadHome,
    requests,
    triggerSessionEnd,
    validateThatSessionPartsEnded,
  }) => {
    await loadHome();

    // The SDK emits the polyfill span when its PerformanceObserver receives
    // the click's event-timing entry. Observers are notified in registration
    // order, so once this one sees the entry the SDK's, registered at init,
    // already has. Entries under 104ms are not buffered, so it must observe
    // before the click.
    const clickEntry = await page.evaluateHandle(() => ({
      delivered: new Promise<void>((resolve) => {
        new PerformanceObserver((list, observer) => {
          if (list.getEntries().some((entry) => entry.name === 'click')) {
            observer.disconnect();
            resolve();
          }
        }).observe({ type: 'event', durationThreshold: 16 });
      }),
    }));

    await page.getByRole('link', { name: 'Products' }).click();
    await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();

    await clickEntry.evaluate(({ delivered }) => delivered);

    await triggerSessionEnd();

    // 1 navigation + 1 session end = 2 session parts. Wait until the server
    // confirms both so that requests contains the second-part polyfill span.
    await validateThatSessionPartsEnded(2);

    const allSpans = requests.flatMap((r) =>
      ((r.data as IExportTraceServiceRequest).resourceSpans ?? [])
        .flatMap((rs) => rs.scopeSpans ?? [])
        .flatMap((ss) => ss.spans ?? []),
    );

    const polyfillSpan = allSpans.find(
      (span) =>
        span.name === 'Soft Navigation' &&
        span.attributes?.some(
          (a) =>
            a.key === 'emb.soft_navigation.source' &&
            a.value.stringValue === 'polyfill',
        ) &&
        span.attributes?.some(
          (a) =>
            a.key === 'browser.url.full' &&
            (a.value.stringValue ?? '').includes('/products'),
        ),
    );

    expect(
      polyfillSpan,
      'expected a polyfill Soft Navigation span for /products',
    ).toBeDefined();
    expect(
      polyfillSpan?.attributes?.find(
        (a) => a.key === 'emb.soft_navigation.source',
      )?.value.stringValue,
    ).toBe('polyfill');
    // A whole-number duration is serialized as intValue rather than doubleValue.
    const durationAttr = polyfillSpan?.attributes?.find(
      (a) => a.key === 'emb.soft_navigation.duration',
    )?.value;
    expect(durationAttr?.intValue ?? durationAttr?.doubleValue).toBeGreaterThan(
      0,
    );
  });
});
