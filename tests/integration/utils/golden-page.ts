import type { logs, trace } from '@opentelemetry/api';
import type { ConsoleMessage, Page, Route } from 'playwright';
import type { IAnyValue, IKeyValue, ILogRecord, ISpan } from '../types.ts';
import type { EmbraceDataRequest } from './test-with-mock-api.ts';
import testWithMockApi, {
  attributeOf,
  decodedExportRequest,
  expect,
  logRecordsOf,
  mergedLogsRequest,
  onlyScopes,
  sessionPartSpansOf,
  spanRequests,
} from './test-with-mock-api.ts';

const GOLDEN_PAGE_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden.html';
const GOLDEN_HELPERS_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden-helpers.js';
// No server route answers these paths, so a test routes every URL it requests
// under them. 127.0.0.1 and localhost are different origins on one server.
const GOLDEN_NETWORK_URL = 'http://localhost:3001/golden-network';
const GOLDEN_CROSS_ORIGIN_NETWORK_URL = 'http://127.0.0.1:3001/golden-network';
// Long enough that every request span lasts well over a millisecond. Upstream
// ends network spans with Date.now() while the start comes from the
// performance clock, and the two drift by up to a millisecond.
const ROUTE_DELAY_MS = 20;
const HOLD_LOAD_IMAGE_URL =
  'http://localhost:3001/platforms/vite-7/golden/golden-hold-load.png';
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const SPANS_EXPORT_URL = 'http://localhost:3001/v2/spans';
// The SDK's diag line once a spans export has failed and it has counted the
// failure for the active and the next part.
const SPANS_EXPORT_FAILED_TEXT = 'spans failed to export';
// The SDK namespaces its storage keys with the appID that
// platforms/vite-7/src/sdkConfig.ts passes to initSDK.
const REMOTE_CONFIG_STORAGE_KEY = '11111__embrace_remote_config';
const SESSION_PARTS_SCOPE = 'embrace-web-sdk-session-parts';
const RECEIVED_PAYLOADS_URL = 'http://localhost:3001/received-payloads';
// The page sends its part-end export while it unloads, so the mock server may
// still be receiving it after the navigation or close has returned.
const RECEIVED_PAYLOADS_TIMEOUT_MS = 10_000;
const RECEIVED_PAYLOADS_POLL_MS = 100;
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
    // Defined by platforms/vite-7/golden-public/golden-helpers.js once a test
    // has called loadHelpers.
    goldenLongFrames: (count: number, ms: number) => Promise<void>;
    goldenAddButton: (options: {
      id: string;
      label: string;
      busyMs?: number;
      softNavigateTo?: string;
    }) => void;
    goldenAddShiftBox: () => Promise<void>;
    goldenShiftBox: (frames: number, px: number) => Promise<void>;
  }
}

// Each flag turns on one configuration variant of the golden page.
type GoldenFlag =
  | 'click-options'
  | 'empty-root'
  | 'keep-path-options'
  | 'loaf'
  | 'no-title-label'
  | 'propagate-cross-origin';

type EndedSpan = {
  name: string;
  scope: string;
  type: string | undefined;
  url: string | undefined;
};

// Matches when at least count ended spans have every given field.
type EndedSpanMatcher = {
  name?: string;
  scope?: string;
  url?: string;
  count?: number;
};

// Matches PerformanceObserver entries of one type, optionally by name, by
// the URL of a script a long animation frame ran, or by a non-zero
// interactionId.
type EntryBarrier = {
  type: string;
  name?: string;
  scriptURLIncludes?: string;
  hasInteractionId?: boolean;
  count?: number;
  buffered?: boolean;
  durationThreshold?: number;
};

type HeldRoute = {
  // Resolves once the request has reached the route, so it is in flight.
  hit: Promise<void>;
  release: () => Promise<void>;
};

type PrimitiveAttributes = Record<string, string | number | boolean>;

type SessionPart = {
  request: EmbraceDataRequest;
  span: ISpan;
  partId: string;
  attributes: PrimitiveAttributes;
};

type FailedExport = {
  // Resolves with the part of the payload that failed once the SDK has
  // counted the failure.
  counted: () => Promise<SessionPart>;
};

type GoldenPageFixtures = {
  openGoldenPage: (
    flags?: readonly GoldenFlag[],
    options?: { query?: string },
  ) => Promise<void>;
  openGoldenPageBeforeLoad: () => Promise<{
    releaseLoad: () => Promise<void>;
  }>;
  reloadGoldenPage: () => Promise<void>;
  seedRemoteConfig: (config: Record<string, unknown>) => Promise<void>;
  installClock: () => Promise<void>;
  rearmForegroundInactivityTimer: () => Promise<void>;
  dispatchActivity: () => Promise<void>;
  holdLoad: (release: () => Promise<void>) => Promise<void>;
  failNextSpanExport: (status?: number) => Promise<FailedExport>;
  endUserSession: (options?: { flush?: boolean }) => Promise<void>;
  waitUntilSettled: (navigationType?: string) => Promise<void>;
  waitForSessionPart: (
    description: string,
    predicate: (attributes: PrimitiveAttributes) => boolean,
  ) => Promise<SessionPart>;
  waitForPartEndRecords: (
    partId: string,
    options?: { vitals?: readonly string[] },
  ) => Promise<ILogRecord[]>;
  addSpacer: (height: number) => Promise<void>;
  scrollToAndWait: (y: number) => Promise<void>;
  loadHelpers: (query?: string) => Promise<void>;
  waitForEndedSpans: (matchers: readonly EndedSpanMatcher[]) => Promise<void>;
  armEntryBarrier: (
    barrier: EntryBarrier,
  ) => Promise<{ reached: () => Promise<void> }>;
  drainIdleCallbacks: () => Promise<void>;
  holdRoute: (url: string) => Promise<HeldRoute>;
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

const sessionPartOf = (
  request: EmbraceDataRequest,
  span: ISpan,
): SessionPart => {
  const attributes = primitiveAttributesOf(span);

  return {
    request,
    span,
    attributes,
    partId: String(attributes['emb.session_part_id']),
  };
};

const recordAttribute = (
  record: ILogRecord,
  key: string,
): string | number | boolean | undefined => {
  const value = attributeOf(record.attributes, key);

  return value ? primitiveOf(value) : undefined;
};

const isStartedBy =
  (reason: string) =>
  (attributes: PrimitiveAttributes): boolean =>
    attributes['emb.session_part_start_reason'] === reason;

const isEndedBy =
  (reason: string) =>
  (attributes: PrimitiveAttributes): boolean =>
    attributes['emb.session_part_end_reason'] === reason;

// A part the test ended itself, rather than one the SDK ended on a timeout or
// a visibility change.
const isEndedByTest = isEndedBy('user_session_ended');

const isEvent = (eventName: string) => (record: ILogRecord) =>
  record.eventName === eventName;

const hasBody = (body: string) => (record: ILogRecord) =>
  record.body?.stringValue === body;

const SENTINEL = 'golden sentinel';

const isSentinel = hasBody(SENTINEL);

const isFirstInteraction = (interactionType: string) => (record: ILogRecord) =>
  record.eventName === 'first-interaction' &&
  recordAttribute(record, 'first_interaction.interaction_type') ===
    interactionType;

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

const redirectURL = (target: 'fetch' | 'xhr'): string =>
  `http://localhost:3001/redirect?to=${target}`;

const delayed =
  (handler: (route: Route) => Promise<void>, delayMs = ROUTE_DELAY_MS) =>
  async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await handler(route);
  };

const sessionPartIdOf = (attributes: IKeyValue[]): string =>
  attributeOf(attributes, 'emb.session_part_id')?.stringValue ?? '';

// Orders a test's exports as its part timeline, whatever order the batches
// arrived in: each part's spans request by emb.session_part_number, each
// followed by the records of that part, and last the records of no exported
// part (emitted between parts, or in a part whose spans export failed).
// Grouping records by part keeps records that differ only in their part ID
// out of one sort, where their order, and with it the ID ordinals, could
// change between runs. Every request keeps only the given scopes, and with
// keep only the records it accepts.
const partTimeline = (
  requests: EmbraceDataRequest[],
  scopeNames: readonly string[],
  keep: (record: ILogRecord) => boolean = () => true,
): EmbraceDataRequest[] => {
  const parts = spanRequests(requests)
    .map((request) => {
      const partSpans = sessionPartSpansOf(request);

      if (partSpans.length !== 1) {
        throw new Error(
          `Expected one session part span in each spans request, found ${partSpans.length.toString()}`,
        );
      }

      const [{ attributes }] = partSpans;
      const partNumber = Number(
        attributeOf(attributes, 'emb.session_part_number')?.intValue,
      );

      if (!Number.isInteger(partNumber)) {
        throw new Error('A session part span has no emb.session_part_number');
      }

      return { request, partNumber, partId: sessionPartIdOf(attributes) };
    })
    .sort((a, b) => a.partNumber - b.partNumber);
  const exportedPartIds = new Set(parts.map(({ partId }) => partId));
  const logRequests = requests
    .filter((request) => request.url.endsWith('/logs'))
    .map((request) => onlyScopes(request, scopeNames));
  const logsWhere = (keepPart: (partId: string) => boolean) =>
    mergedLogsRequest(
      logRequests,
      (record) => keepPart(sessionPartIdOf(record.attributes)) && keep(record),
    );

  return [
    ...parts.flatMap(({ request, partId }) => [
      onlyScopes(request, scopeNames),
      logsWhere((recordPartId) => recordPartId === partId),
    ]),
    logsWhere((recordPartId) => !exportedPartIds.has(recordPartId)),
  ];
};

const goldenFile = (
  browserName: string,
  area: string,
  scenario: string,
): string => `${browserName}-vite-7-golden-${area}-${scenario}.json`;

const pagesWithClock = new WeakSet<Page>();

const assertRealClock = (page: Page, helper: string) => {
  if (pagesWithClock.has(page)) {
    throw new Error(
      `${helper} polls with requestAnimationFrame, so it must not run after installClock`,
    );
  }
};

const withTimeout = <T>(promise: Promise<T>, description: string) =>
  Promise.race([
    promise,
    new Promise<never>((_resolve, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              `Expected ${description} within ${WAIT_TIMEOUT_MS.toString()}ms`,
            ),
          ),
        WAIT_TIMEOUT_MS,
      ),
    ),
  ]);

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
      assertRealClock(page, 'openGoldenPage');
      await page.goto(`${GOLDEN_PAGE_URL}${search}`);
      await waitForDocumentLoad(page);
    });
  },
  // An image added once the document is parsed holds the load event until
  // release resolves, so the page paints and the SDK runs before the load.
  // Call it before the page loads.
  holdLoad: async ({ page }, use) => {
    await use(async (release) => {
      await page.addInitScript((src) => {
        document.addEventListener('DOMContentLoaded', () => {
          const image = new Image(1, 1);
          image.src = src;
          image.alt = '';
          document.body.append(image);
        });
      }, HOLD_LOAD_IMAGE_URL);
      await page.route(HOLD_LOAD_IMAGE_URL, async (route) => {
        await release();
        await route.fulfill({
          status: 200,
          contentType: 'image/png',
          body: ONE_PIXEL_PNG,
        });
      });
    });
  },
  openGoldenPageBeforeLoad: async ({ page, holdLoad }, use) => {
    await use(async () => {
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      await holdLoad(() => released);
      assertRealClock(page, 'openGoldenPageBeforeLoad');
      // The bundle is a module script, so it has run by DOMContentLoaded.
      await page.goto(GOLDEN_PAGE_URL, { waitUntil: 'domcontentloaded' });

      return {
        releaseLoad: async () => {
          release();
          assertRealClock(page, 'releaseLoad');
          await waitForDocumentLoad(page);
        },
      };
    });
  },
  // Export routes stay installed across the reload, so the requests of both
  // documents are recorded.
  reloadGoldenPage: async ({ page }, use) => {
    await use(async () => {
      assertRealClock(page, 'reloadGoldenPage');
      await page.reload();
      await waitForDocumentLoad(page);
    });
  },
  // initSDK reads the cached config synchronously and fixes the first user
  // session's durations from it before its own refresh resolves, so a config
  // only the route served would apply from the second user session on. The
  // route answers every refresh with the same config, so later user sessions
  // use it too. Call it before the page loads.
  seedRemoteConfig: async ({ page, withRemoteConfig }, use) => {
    await use(async (config) => {
      await page.addInitScript(
        ({ key, value }) => {
          localStorage.setItem(key, value);
        },
        {
          key: REMOTE_CONFIG_STORAGE_KEY,
          value: JSON.stringify({ config, etag: null }),
        },
      );
      await withRemoteConfig(config);
    });
  },
  // Installed once the page has loaded and settled. The fake performance
  // returns no entries, which would empty documentLoad and the web vitals,
  // and AbortSignal.timeout is faked too, so a fastForward times out any
  // export started after install that is still pending. Timers armed before
  // install stay native and do not fire within a test.
  installClock: async ({ page }, use) => {
    await use(async () => {
      await page.clock.install();
      pagesWithClock.add(page);
    });
  },
  // The foreground inactivity timer armed before installClock is native. A
  // focus event while a part is active re-arms it on the fake clock without
  // passing through the 30s activity throttle, and no other SDK listener
  // handles focus. With no active part it would start one instead.
  rearmForegroundInactivityTimer: async ({ page }, use) => {
    await use(async () => {
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
      });
    });
  },
  // Only the user session manager listens to mousemove, so this counts as
  // activity without recording a first interaction. The manager handles one
  // activity event per 30s and ignores the rest.
  dispatchActivity: async ({ page }, use) => {
    await use(async () => {
      await page.evaluate(() => {
        window.dispatchEvent(new MouseEvent('mousemove'));
      });
    });
  },
  // Registered after the recorder's route, so Playwright runs it first and the
  // failed export never reaches requests, as it never reaches the server. The
  // SDK counts a failure on the part active when the export settles and on
  // the part after it.
  failNextSpanExport: async ({ page }, use) => {
    await use(async (status = 400) => {
      let markServed: (request: EmbraceDataRequest) => void = () => undefined;
      const served = new Promise<EmbraceDataRequest>((resolve) => {
        markServed = resolve;
      });
      const logged = new Promise<void>((resolve) => {
        const onConsole = (message: ConsoleMessage) => {
          if (message.text().includes(SPANS_EXPORT_FAILED_TEXT)) {
            page.off('console', onConsole);
            resolve();
          }
        };
        page.on('console', onConsole);
      });
      await page.route(
        SPANS_EXPORT_URL,
        async (route) => {
          const body = route.request().postDataBuffer();

          if (body) {
            markServed(decodedExportRequest(route.request(), body));
          }

          await route.fulfill({ status, body: '' });
        },
        { times: 1 },
      );

      return {
        counted: async () => {
          const [request] = await withTimeout(
            Promise.all([served, logged]),
            'a failed spans export',
          );
          const parts = sessionPartSpansOf(request);
          expect(parts, 'session part spans in the failed export').toHaveLength(
            1,
          );

          return sessionPartOf(request, parts[0]);
        },
      };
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
            .map((span) => sessionPartOf(request, span))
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

      return matches[0];
    });
  },
  // Every part-end record is emitted in one task and exported in one batch,
  // so once these have arrived the batch that carried them has too.
  // vitals names the web vitals the part end reports for the part, such as
  // CLS on a hidden page.
  waitForPartEndRecords: async ({ waitForLogRecordMatching }, use) => {
    await use(async (partId, { vitals = [] } = {}) => {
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

      for (const name of vitals) {
        records.push(
          await waitForLogRecordMatching(
            `the ${name} web vital of part ${partId}`,
            (record) => isWebVital(name)(record) && ofPart(record),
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
  // A query string gives the script a different URL, such as one longer than
  // the SDK keeps for a long animation frame script.
  loadHelpers: async ({ page }, use) => {
    await use(async (query = '') => {
      await page.addScriptTag({ url: `${GOLDEN_HELPERS_URL}${query}` });
    });
  },
  // Polls with requestAnimationFrame, so it must not run after
  // page.clock.install.
  waitForEndedSpans: async ({ page }, use) => {
    await use(async (matchers) => {
      assertRealClock(page, 'waitForEndedSpans');
      await page.waitForFunction(
        (expected) =>
          expected.every(
            ({ count = 1, ...fields }) =>
              window.GOLDEN.endedSpans.filter(
                (span) =>
                  (fields.name === undefined || span.name === fields.name) &&
                  (fields.scope === undefined || span.scope === fields.scope) &&
                  (fields.url === undefined || span.url === fields.url),
              ).length >= count,
          ),
        matchers,
        { timeout: WAIT_TIMEOUT_MS },
      );
    });
  },
  // Observers are notified in the order they were registered, so once this
  // later one has seen the entries, the SDK's observers have processed them.
  // Event Timing entries under 104ms are not buffered, so arm it before the
  // input.
  armEntryBarrier: async ({ page }, use) => {
    await use(async (barrier) => {
      const handle = await page.evaluateHandle(
        ({
          type,
          name,
          scriptURLIncludes,
          hasInteractionId = false,
          count = 1,
          buffered = false,
          durationThreshold,
        }) => {
          // Firefox and WebKit define no PerformanceLongAnimationFrameTiming.
          const scriptsOf = (entry: PerformanceEntry) =>
            'scripts' in entry
              ? (entry as PerformanceLongAnimationFrameTiming).scripts
              : [];
          const matches = (entry: PerformanceEntry): boolean =>
            (name === undefined || entry.name === name) &&
            (scriptURLIncludes === undefined ||
              scriptsOf(entry).some((script) =>
                script.sourceURL.includes(scriptURLIncludes),
              )) &&
            (!hasInteractionId ||
              (entry instanceof PerformanceEventTiming &&
                entry.interactionId > 0));

          return {
            done: new Promise<void>((resolve) => {
              let seen = 0;
              new PerformanceObserver((list, observer) => {
                seen += list.getEntries().filter(matches).length;

                if (seen >= count) {
                  observer.disconnect();
                  resolve();
                }
              }).observe({
                type,
                buffered,
                ...(durationThreshold === undefined
                  ? {}
                  : { durationThreshold }),
              });
            }),
          };
        },
        barrier,
      );

      return {
        reached: () =>
          handle.evaluate(
            ({ done }, { description, timeoutMs }) =>
              Promise.race([
                done,
                new Promise<never>((_resolve, reject) =>
                  setTimeout(
                    () => reject(new Error(`No ${description} entries`)),
                    timeoutMs,
                  ),
                ),
              ]),
            {
              description: JSON.stringify(barrier),
              timeoutMs: WAIT_TIMEOUT_MS,
            },
          ),
      };
    });
  },
  // web-vitals processes Event Timing entries in an idle callback with a 1s
  // timeout, or in a 0ms timer without requestIdleCallback, and a hidden page
  // forces a report only of what it has processed. Headless Chromium ran no
  // idle callback within 60s in a probe, so the INP report would otherwise
  // depend on whether the page is hidden more than 1s after the input. An
  // idle callback queued later with the same timeout runs after it.
  drainIdleCallbacks: async ({ page }, use) => {
    await use(async () => {
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            if ('requestIdleCallback' in window) {
              requestIdleCallback(() => resolve(), { timeout: 1000 });
            } else {
              setTimeout(resolve, 0);
            }
          }),
      );
    });
  },
  // Holds the first request to the URL unanswered, so the test can abort or
  // time it out while it is in flight. Later requests to the URL go to the
  // next matching route.
  holdRoute: async ({ page }, use) => {
    await use(async (url) => {
      let held: Route | undefined;
      let markHit: () => void = () => undefined;
      const hit = new Promise<void>((resolve) => {
        markHit = resolve;
      });
      const handler = async (route: Route) => {
        if (held) {
          await route.fallback();
          return;
        }

        held = route;
        markHit();
        await page.unroute(url, handler);
      };
      await page.route(url, handler);

      return {
        hit,
        release: async () => {
          // By now the page has usually aborted or timed out the request
          // itself, and aborting a settled route throws.
          await held?.abort().catch(() => undefined);
        },
      };
    });
  },
});

// The mock server keeps every payload it decodes. A test that unloads the page
// reads them back from it, since request interception does not reliably pass
// on the keepalive requests a page sends while it unloads.
const receivedPayloadsOf = async (
  userSessionId: string,
): Promise<EmbraceDataRequest[]> => {
  const response = await fetch(
    `${RECEIVED_PAYLOADS_URL}?userSessionId=${encodeURIComponent(userSessionId)}`,
  );

  return (await response.json()) as EmbraceDataRequest[];
};

const waitForReceivedPayloads = async (
  userSessionId: string,
  description: string,
  isComplete: (payloads: EmbraceDataRequest[]) => boolean,
): Promise<EmbraceDataRequest[]> => {
  const deadline = Date.now() + RECEIVED_PAYLOADS_TIMEOUT_MS;
  let payloads: EmbraceDataRequest[] = [];

  while (Date.now() < deadline) {
    payloads = await receivedPayloadsOf(userSessionId);

    if (isComplete(payloads)) {
      return payloads;
    }

    await new Promise((resolve) =>
      setTimeout(resolve, RECEIVED_PAYLOADS_POLL_MS),
    );
  }

  const received = payloads.map((payload) =>
    payload.url.endsWith('/spans')
      ? `spans(${sessionPartSpansOf(payload)
          .map(
            (span) =>
              attributeOf(span.attributes, 'emb.session_part_end_reason')
                ?.stringValue ?? '',
          )
          .join(',')})`
      : `logs(${logRecordsOf(payload)
          .map((record) => record.eventName ?? '')
          .join(',')})`,
  );
  throw new Error(
    `Expected ${description} within ${RECEIVED_PAYLOADS_TIMEOUT_MS.toString()}ms; the mock server has ${payloads.length.toString()} payloads for the user session: ${received.join(' ')}`,
  );
};

export {
  appliedLimitsOf,
  delayed,
  GOLDEN_CROSS_ORIGIN_NETWORK_URL,
  GOLDEN_NETWORK_URL,
  GOLDEN_PAGE_URL,
  goldenFile,
  hasBody,
  isEndedBy,
  isEndedByTest,
  isEvent,
  isFirstInteraction,
  isSentinel,
  isStartedBy,
  isWebVital,
  navigationReportsTtfb,
  partTimeline,
  receivedPayloadsOf,
  recordAttribute,
  redirectURL,
  SENTINEL,
  SESSION_PARTS_SCOPE,
  testGolden,
  waitForDocumentLoad,
  waitForReceivedPayloads,
};
