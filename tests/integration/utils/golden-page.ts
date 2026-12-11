import type { logs, trace } from '@opentelemetry/api';
import type { Page } from 'playwright';
import type { IAnyValue, ILogRecord, ISpan } from '../types.ts';
import type { EmbraceDataRequest } from './test-with-mock-api.ts';
import testWithMockApi, {
  attributeOf,
  expect,
  sessionPartSpansOf,
  spanRequests,
} from './test-with-mock-api.ts';

const GOLDEN_PAGE_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden.html';
const SESSION_PARTS_SCOPE = 'embrace-web-sdk-session-parts';
const WAIT_TIMEOUT_MS = 5_000;
const APPLIED_LIMIT_PREFIX = 'emb.app.applied_limit.';

// Mirrors the globals the golden page installs in
// platforms/vite-7/src/golden/globals.ts, which this package's tsconfig does
// not compile.
declare global {
  interface Window {
    GOLDEN: {
      endedSpans: EndedSpan[];
      otel: { logs: typeof logs; trace: typeof trace };
      throwError: (message: string) => Promise<void>;
      throwValue: (value: unknown) => Promise<void>;
      rejectWithError: (message: string) => Promise<void>;
      rejectWithValue: (value: unknown) => Promise<void>;
    };
  }
}

// Each flag turns on one configuration variant of the golden page.
type GoldenFlag = 'click-options' | 'keep-path-options' | 'no-title-label';

type EndedSpan = {
  name: string;
  scope: string;
  type: string | undefined;
};

type PrimitiveAttributes = Record<string, string | number | boolean>;

type SessionPart = {
  request: EmbraceDataRequest;
  span: ISpan;
  partId: string;
  attributes: PrimitiveAttributes;
};

type GoldenPageFixtures = {
  openGoldenPage: (
    flags?: readonly GoldenFlag[],
    options?: { query?: string },
  ) => Promise<void>;
  endUserSession: (options?: { flush?: boolean }) => Promise<void>;
  waitUntilSettled: (navigationType?: string) => Promise<void>;
  waitForSessionPart: (
    description: string,
    predicate: (attributes: PrimitiveAttributes) => boolean,
  ) => Promise<SessionPart>;
  waitForPartEndRecords: (partId: string) => Promise<ILogRecord[]>;
  addSpacer: (height: number) => Promise<void>;
  scrollToAndWait: (y: number) => Promise<void>;
};

const primitiveOf = (value: IAnyValue): string | number | boolean | undefined =>
  value.stringValue ??
  value.boolValue ??
  (value.intValue === undefined ? value.doubleValue : Number(value.intValue));

const primitiveAttributesOf = (span: ISpan): PrimitiveAttributes => {
  const result: PrimitiveAttributes = {};

  for (const { key, value } of span.attributes) {
    const primitive = primitiveOf(value);

    if (primitive !== undefined) {
      result[key] = primitive;
    }
  }

  return result;
};

const recordAttribute = (
  record: ILogRecord,
  key: string,
): string | number | boolean | undefined => {
  const value = attributeOf(record.attributes, key);

  return value ? primitiveOf(value) : undefined;
};

// A part the test ended itself, rather than one the SDK ended on a timeout or
// a visibility change.
const isEndedByTest = (attributes: PrimitiveAttributes): boolean =>
  attributes['emb.session_part_end_reason'] === 'user_session_ended';

const appliedLimitsOf = (
  attributes: PrimitiveAttributes,
): PrimitiveAttributes =>
  Object.fromEntries(
    Object.entries(attributes).filter(([key]) =>
      key.startsWith(APPLIED_LIMIT_PREFIX),
    ),
  );

const isWebVital =
  (name: string, navigationType?: string) => (record: ILogRecord) =>
    recordAttribute(record, 'browser.web_vital.name') === name &&
    (navigationType === undefined ||
      recordAttribute(record, 'browser.web_vital.navigation_type') ===
        navigationType);

// The guard web-vitals applies before reporting TTFB. Firefox reports a
// negative responseStart on some runs of a loaded machine, and then the SDK
// emits no ttfb record at all.
// https://github.com/GoogleChrome/web-vitals/issues/275
const navigationReportsTtfb = (): boolean => {
  const [entry] = performance.getEntriesByType('navigation');

  return (
    entry instanceof PerformanceNavigationTiming &&
    entry.responseStart > 0 &&
    entry.responseStart < performance.now()
  );
};

const goldenFile = (
  browserName: string,
  area: string,
  scenario: string,
): string => `${browserName}-vite-7-golden-${area}-${scenario}.json`;

// The documentLoad span ends after every other page-load span of its
// instrumentation, so once it has ended the page has loaded. Polls with
// requestAnimationFrame, so it must not run after page.clock.install.
const waitForDocumentLoad = async (page: Page) => {
  await page.waitForFunction(
    // GOLDEN is undefined until the bundle has run.
    () =>
      window.GOLDEN?.endedSpans.some((span) => span.name === 'documentLoad') ??
      false,
    undefined,
    { timeout: WAIT_TIMEOUT_MS },
  );
};

const testGolden = testWithMockApi.extend<GoldenPageFixtures>({
  openGoldenPage: async ({ page }, use) => {
    await use(async (flags = [], { query } = {}) => {
      const parameters = query === undefined ? [...flags] : [...flags, query];
      const search = parameters.length > 0 ? `?${parameters.join('&')}` : '';
      await page.goto(`${GOLDEN_PAGE_URL}${search}`);
      await waitForDocumentLoad(page);
    });
  },
  // No control on the golden page ends the user session, so ending it from a
  // script records no tap or first interaction. The SDK ignores a second end within
  // its cooldown, so a test calls this at most once.
  endUserSession: async ({ page }, use) => {
    await use(async ({ flush = false } = {}) => {
      await page.evaluate(async (shouldFlush) => {
        window.EMBRACE_SDK.session.endUserSession();

        if (shouldFlush) {
          await window.EMBRACE_SDK.flush();
        }
      }, flush);
    });
  },
  // ttfb and fcp are reported after the page loads, so a part that ends
  // before they arrive would carry a different set of records.
  waitUntilSettled: async ({ page, waitForLogRecordMatching }, use) => {
    await use(async (navigationType = 'navigate') => {
      if (await page.evaluate(navigationReportsTtfb)) {
        await waitForLogRecordMatching(
          `the ${navigationType} ttfb web vital`,
          isWebVital('ttfb', navigationType),
        );
      }

      await waitForLogRecordMatching(
        `the ${navigationType} fcp web vital`,
        isWebVital('fcp', navigationType),
      );
    });
  },
  // Polls on the Node side, so it keeps working under page.clock.
  waitForSessionPart: async ({ requests }, use) => {
    await use(async (description, predicate) => {
      const matchesOf = () =>
        spanRequests(requests).flatMap((request) =>
          sessionPartSpansOf(request)
            .map((span) => ({
              request,
              span,
              attributes: primitiveAttributesOf(span),
            }))
            .filter(({ attributes }) => predicate(attributes)),
        );

      await expect
        .poll(() => matchesOf().length, {
          message: `a session part matching ${description}`,
          timeout: WAIT_TIMEOUT_MS,
        })
        .toBeGreaterThan(0);

      const matches = matchesOf();
      expect(matches, `session parts matching ${description}`).toHaveLength(1);
      const [match] = matches;

      return {
        ...match,
        partId: String(match.attributes['emb.session_part_id']),
      };
    });
  },
  // Every part-end record is emitted in one task and exported in one batch,
  // so once these have arrived the batch that carried them has too.
  waitForPartEndRecords: async ({ waitForLogRecordMatching }, use) => {
    await use(async (partId) => {
      const ofPart = (record: ILogRecord) =>
        recordAttribute(record, 'emb.session_part_id') === partId;
      const records: ILogRecord[] = [];

      for (const eventName of ['max-scroll-depth', 'dom-state']) {
        records.push(
          await waitForLogRecordMatching(
            `the ${eventName} record of part ${partId}`,
            (record) => record.eventName === eventName && ofPart(record),
          ),
        );
      }

      return records;
    });
  },
  // Absolutely positioned against the initial containing block, so the
  // document height is exactly the spacer's in every engine, whatever the
  // font-dependent height of the page's flow content.
  addSpacer: async ({ page }, use) => {
    await use(async (height) => {
      await page.evaluate((spacerHeight) => {
        const spacer = document.createElement('div');
        spacer.id = 'golden-spacer';
        spacer.style.cssText = `position:absolute;top:0;left:0;width:1px;height:${spacerHeight.toString()}px;pointer-events:none`;
        document.body.append(spacer);
      }, height);
    });
  },
  // Resolves on the scroll event, so the SDK's scroll listener has run. A
  // scroll to the current position fires no event and never resolves.
  scrollToAndWait: async ({ page }, use) => {
    await use(async (y) => {
      await page.evaluate(
        (top) =>
          new Promise<void>((resolve) => {
            window.addEventListener('scroll', () => resolve(), { once: true });
            window.scrollTo(0, top);
          }),
        y,
      );
    });
  },
});

export {
  appliedLimitsOf,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedByTest,
  isWebVital,
  recordAttribute,
  SESSION_PARTS_SCOPE,
  testGolden,
};
