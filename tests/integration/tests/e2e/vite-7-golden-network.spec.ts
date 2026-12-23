import type { Page, Route } from 'playwright';
import type {
  IExportTraceServiceRequest,
  ILogRecord,
  ISpan,
} from '../../types.ts';
import type { EmbraceDataRequest } from '../../utils/index.ts';
import {
  appliedLimitsOf,
  attributeOf,
  delayed,
  extendedMockApiTestExpect as expect,
  GOLDEN_CROSS_ORIGIN_NETWORK_URL,
  GOLDEN_NETWORK_URL,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedBy,
  isEndedByTest,
  isSentinel,
  logRecordsOf,
  logsThrough,
  onlyScopes,
  RESOURCE_TIMING_EVENTS,
  recordAttribute,
  redirectURL,
  SENTINEL,
  spanRequests,
  spansOf,
  testGolden as test,
} from '../../utils/index.ts';

const FETCH_SCOPE = '@opentelemetry/instrumentation-fetch';
const XHR_SCOPE = '@opentelemetry/instrumentation-xml-http-request';
const DOCUMENT_LOAD_SCOPE = 'DocumentLoadInstrumentation';
const SERVER_TIMING_SCOPE = 'ServerTimingInstrumentation';
const USER_TIMING_SCOPE = 'UserTimingInstrumentation';
const LOGS_EXPORT_URL = 'http://localhost:3001/v2/logs';
const SPANS_EXPORT_URL = 'http://localhost:3001/v2/spans';
const GOLDEN_ASSETS_URL = 'http://localhost:3001/platforms/vite-7/golden';
const GOLDEN_CROSS_ORIGIN_ASSETS_URL =
  'http://127.0.0.1:3001/platforms/vite-7/golden';
// The mock server answers it after the delay, so the request is still in
// flight when its 50ms timeout fires.
const XHR_TIMEOUT_URL = 'http://localhost:3001/delay?ms=5000';
const XHR_TIMEOUT_MS = 50;
const SERVER_TIMING_LIMIT = 50;
const USER_TIMING_MARK_LIMIT = 200;
const USER_TIMING_MEASURE_LIMIT = 100;
const GATE_IMAGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>';

const urlOf = (span: ISpan): string | undefined =>
  attributeOf(span.attributes, 'url.full')?.stringValue;

const isServerTiming = (name: string) => (record: ILogRecord) =>
  record.eventName === 'emb-server-timing' &&
  recordAttribute(record, 'emb.server_timing.name') === name;

const isUserTimingMark = (record: ILogRecord) =>
  record.eventName === 'emb-user-timing';

const isMark = (name: string) => (record: ILogRecord) =>
  isUserTimingMark(record) &&
  recordAttribute(record, 'emb.user_timing.name') === name;

const networkFile = (browserName: string, scenario: string) =>
  goldenFile(browserName, 'network', scenario);

// On a loaded machine, WebKit sometimes exports a fetch or XHR span with none
// of its resource timing events, because the instrumentation found no
// matching entry for it. WebKit therefore compares fetch and XHR spans
// without those events.
const fetchAndXhrOptions = (browserName: string) => ({
  ignoreResourceTimingEvents: browserName === 'webkit',
});

// Chromium adds resource timing events to a timed-out or aborted request on
// some runs only, so those spans keep just the events the instrumentation
// adds itself.
const withoutResourceTimingEvents = (
  request: EmbraceDataRequest,
  urls: readonly string[],
): EmbraceDataRequest => {
  const { resourceSpans = [] } = request.data as IExportTraceServiceRequest;
  const stripped = (span: ISpan): ISpan =>
    urls.includes(urlOf(span) ?? '')
      ? {
          ...span,
          events: (span.events ?? []).filter(
            (event) => !RESOURCE_TIMING_EVENTS.has(event.name),
          ),
        }
      : span;

  return {
    ...request,
    data: {
      resourceSpans: resourceSpans.map((resourceSpan) => ({
        ...resourceSpan,
        scopeSpans: resourceSpan.scopeSpans.map((scopeSpan) => ({
          ...scopeSpan,
          spans: (scopeSpan.spans ?? []).map(stripped),
        })),
      })),
    },
  };
};

// The document's own response, with a header added, for metrics only a
// navigation response can carry.
const serveGoldenPageWith = async (
  route: Route,
  headers: Record<string, string>,
) => {
  const response = await route.fetch();
  await route.fulfill({
    response,
    headers: { ...response.headers(), ...headers },
  });
};

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: network requests', () => {
  test('exports XHR spans for successful, failed, timed-out and aborted requests', async ({
    page,
    requests,
    openGoldenPage,
    holdRoute,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    // Upstream counts only statuses below 299 as successful.
    const answered = [
      ['xhr-ok', 200],
      ['xhr-299', 299],
      ['xhr-404', 404],
      ['xhr-503', 503],
    ] as const;

    for (const [name, status] of answered) {
      await page.route(
        `${GOLDEN_NETWORK_URL}/${name}`,
        delayed((route) => route.fulfill({ status, body: name })),
      );
    }

    await page.route(
      `${GOLDEN_NETWORK_URL}/xhr-network-error`,
      delayed((route) => route.abort('failed')),
    );
    const abortURL = `${GOLDEN_NETWORK_URL}/xhr-abort`;
    const held = await holdRoute(abortURL);
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    const pending = await page.evaluateHandle(
      ({ base, names, timeoutURL, timeoutMs, abortURL: heldURL }) => {
        const send = (url: string, timeout = 0) => {
          const request = new XMLHttpRequest();
          request.open('GET', url);
          request.timeout = timeout;
          request.send();

          return request;
        };

        for (const name of names) {
          send(`${base}/${name}`);
        }

        send(timeoutURL, timeoutMs);

        return send(heldURL);
      },
      {
        base: GOLDEN_NETWORK_URL,
        names: [...answered.map(([name]) => name), 'xhr-network-error'],
        timeoutURL: XHR_TIMEOUT_URL,
        timeoutMs: XHR_TIMEOUT_MS,
        abortURL,
      },
    );
    // Aborted only once Playwright holds it, so it is in flight.
    await held.hit;
    await pending.evaluate((request) => request.abort());

    await waitForEndedSpans(
      [
        ...answered.map(([name]) => `${GOLDEN_NETWORK_URL}/${name}`),
        `${GOLDEN_NETWORK_URL}/xhr-network-error`,
        XHR_TIMEOUT_URL,
        abortURL,
      ].map((url) => ({ url })),
    );
    await held.release();

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(
      withoutResourceTimingEvents(onlyScopes(part.request, [XHR_SCOPE]), [
        XHR_TIMEOUT_URL,
        abortURL,
      ]),
    ).toMatchGoldenFile(
      networkFile(browserName, 'xhr-spans'),
      fetchAndXhrOptions(browserName),
    );
  });

  test('exports fetch spans for failed, aborted, opaque and cross-origin requests', async ({
    page,
    requests,
    openGoldenPage,
    holdRoute,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    const answered = [
      [`${GOLDEN_NETWORK_URL}/fetch-ok`, 200, {}],
      [`${GOLDEN_NETWORK_URL}/fetch-404`, 404, {}],
      [`${GOLDEN_NETWORK_URL}/fetch-500`, 500, {}],
      [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/fetch-opaque`, 200, {}],
      [
        `${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/fetch-cors-no-tao`,
        200,
        { 'access-control-allow-origin': '*' },
      ],
      [
        `${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/fetch-cors-tao`,
        200,
        { 'access-control-allow-origin': '*', 'timing-allow-origin': '*' },
      ],
    ] as const;

    for (const [url, status, headers] of answered) {
      await page.route(
        url,
        delayed((route) => route.fulfill({ status, headers, body: 'golden' })),
      );
    }

    const networkErrorURL = `${GOLDEN_NETWORK_URL}/fetch-network-error`;
    await page.route(
      networkErrorURL,
      delayed((route) => route.abort('failed')),
    );
    const abortURL = `${GOLDEN_NETWORK_URL}/fetch-abort`;
    const held = await holdRoute(abortURL);
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    const controller = await page.evaluateHandle(
      ({ urls, opaqueURL, networkErrorURL: failingURL, abortURL: heldURL }) => {
        // Settles every request, since an unhandled rejection would add an
        // exception to the part.
        const settle = (url: string, init: RequestInit = {}) => {
          fetch(url, init).then(
            (response) => response.text().catch(() => ''),
            () => '',
          );
        };
        const abortController = new AbortController();
        settle(heldURL, { signal: abortController.signal });
        settle(failingURL);
        settle(opaqueURL, { mode: 'no-cors' });

        for (const url of urls) {
          settle(url);
        }

        return abortController;
      },
      {
        urls: answered
          .map(([url]) => url)
          .filter((url) => !url.endsWith('/fetch-opaque')),
        opaqueURL: `${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/fetch-opaque`,
        networkErrorURL,
        abortURL,
      },
    );
    await held.hit;
    await controller.evaluate((abortController) => abortController.abort());

    await waitForEndedSpans(
      [...answered.map(([url]) => url), networkErrorURL, abortURL].map(
        (url) => ({ url }),
      ),
    );
    await held.release();

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(
      withoutResourceTimingEvents(onlyScopes(part.request, [FETCH_SCOPE]), [
        abortURL,
      ]),
    ).toMatchGoldenFile(
      networkFile(browserName, 'fetch-spans'),
      fetchAndXhrOptions(browserName),
    );
  });

  test('normalizes request methods, redacts URLs and takes the server address after a redirect', async ({
    page,
    requests,
    openGoldenPage,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    for (const name of [
      'fetch-lowercase-method',
      'fetch-unknown-method',
      'xhr-unknown-method',
    ]) {
      await page.route(
        `${GOLDEN_NETWORK_URL}/${name}`,
        delayed((route) => route.fulfill({ status: 200, body: name })),
      );
    }

    // Matched by path, since Playwright sees the XHR URL without its
    // credentials and the fetch URL with its query.
    for (const path of [
      '/golden-network/fetch-signed',
      '/golden-network/xhr-credentials',
    ]) {
      await page.route(
        (url) => url.pathname === path,
        delayed((route) => route.fulfill({ status: 200, body: path })),
      );
    }

    // The mock server answers the redirect target, since Playwright does not
    // route the requests a redirect leads to.
    const fetchRedirectURL = redirectURL('fetch');
    const xhrRedirectURL = redirectURL('xhr');
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    await page.evaluate(
      async ({ base, fetchRedirect, xhrRedirect }) => {
        const xhr = (method: string, url: string) =>
          new Promise<void>((resolve) => {
            const request = new XMLHttpRequest();
            request.open(method, url);
            request.addEventListener('loadend', () => resolve());
            request.send();
          });
        const host = new URL(base).host;

        await Promise.all([
          fetch(`${base}/fetch-lowercase-method`, { method: 'get' }).then(
            (response) => response.text(),
          ),
          fetch(`${base}/fetch-unknown-method`, { method: 'FOO' }).then(
            (response) => response.text(),
          ),
          fetch(
            `${base}/fetch-signed?X-Amz-Signature=golden-signature&keep=1`,
          ).then((response) => response.text()),
          fetch(fetchRedirect).then((response) => response.text()),
          xhr('foo', `${base}/xhr-unknown-method`),
          xhr(
            'GET',
            `http://golden-user:golden-password@${host}/golden-network/xhr-credentials`,
          ),
          xhr('GET', xhrRedirect),
        ]);
      },
      {
        base: GOLDEN_NETWORK_URL,
        fetchRedirect: fetchRedirectURL,
        xhrRedirect: xhrRedirectURL,
      },
    );

    await waitForEndedSpans(
      [
        `${GOLDEN_NETWORK_URL}/fetch-lowercase-method`,
        `${GOLDEN_NETWORK_URL}/fetch-unknown-method`,
        `${GOLDEN_NETWORK_URL}/fetch-signed?X-Amz-Signature=REDACTED&keep=1`,
        fetchRedirectURL,
        `${GOLDEN_NETWORK_URL}/xhr-unknown-method`,
        'http://REDACTED:REDACTED@localhost:3001/golden-network/xhr-credentials',
        xhrRedirectURL,
      ].map((url) => ({ url })),
    );

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(
      onlyScopes(part.request, [FETCH_SCOPE, XHR_SCOPE]),
    ).toMatchGoldenFile(
      networkFile(browserName, 'request-attributes-spans'),
      fetchAndXhrOptions(browserName),
    );
  });

  test("flags the SDK's own export requests", async ({
    page,
    openGoldenPage,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    setPageVisibility,
  }) => {
    await openGoldenPage();
    await page.evaluate(async (sentinel) => {
      window.EMBRACE_SDK.log.message(sentinel, 'info');
      await window.EMBRACE_SDK.flush();
    }, SENTINEL);
    await waitForEndedSpans([{ url: LOGS_EXPORT_URL }]);

    await endUserSession();
    const ended = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );

    // The part's own export ends in the part that follows it.
    await waitForEndedSpans([{ url: SPANS_EXPORT_URL }]);
    await setPageVisibility('hidden');
    const hidden = await waitForSessionPart(
      'the part the page ended when hidden',
      isEndedBy('background'),
    );

    // How many exports end within a part depends on the batch timers, and
    // goldens leave them out, so they are checked here.
    for (const [part, url] of [
      [ended, LOGS_EXPORT_URL],
      [hidden, SPANS_EXPORT_URL],
    ] as const) {
      const exports = spansOf(part.request).filter(
        (span) => urlOf(span) === url,
      );
      expect(exports.length, `export spans to ${url}`).toBeGreaterThan(0);

      for (const span of exports) {
        expect(span.attributes).toEqual(
          expect.arrayContaining([
            { key: 'emb.is_embrace_export', value: { boolValue: true } },
            {
              key: 'emb.type',
              value: { stringValue: 'perf.network_request' },
            },
          ]),
        );
      }
    }
  });

  test('exports a resource fetch span for each resource the page loads before its load event', async ({
    page,
    requests,
    openGoldenPage,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    // A stylesheet parsed in the head blocks rendering. The script adds the
    // images itself because Firefox and WebKit request a 404 image the
    // preload scanner found a second time on some runs.
    const crossOriginImageURL = `${GOLDEN_CROSS_ORIGIN_ASSETS_URL}/golden-element.svg?cross-origin`;
    const head = [
      '<link rel="stylesheet" href="./golden-resource.css" />',
      '<script>',
      "fetch('./golden-element.svg?fetch').then((response) => response.text());",
      '{',
      '  const request = new XMLHttpRequest();',
      "  request.open('GET', './golden-element.svg?xhr');",
      '  request.send();',
      '}',
      "document.addEventListener('DOMContentLoaded', () => {",
      `  for (const src of ['./golden-missing.svg', '${crossOriginImageURL}']) {`,
      "    const image = document.createElement('img');",
      '    image.src = src;',
      '    document.body.append(image);',
      '  }',
      '});',
      '</script>',
    ].join('\n');

    await page.route(GOLDEN_PAGE_URL, async (route) => {
      const response = await route.fetch();
      const headers = Object.fromEntries(
        Object.entries(response.headers()).filter(
          ([name]) => name !== 'content-length',
        ),
      );
      const html = (await response.text())
        .replace('</head>', `${head}\n</head>`)
        .replace('</body>', '<img src="./golden-gate.svg" alt="" />\n</body>');
      await route.fulfill({ response, headers, body: html });
    });

    let gateRequested: (route: Route) => void = () => undefined;
    const gate = new Promise<Route>((resolve) => {
      gateRequested = resolve;
    });
    await page.route(`${GOLDEN_ASSETS_URL}/golden-gate.svg`, (route) => {
      gateRequested(route);
    });
    expect(requests).toHaveLength(0);

    // The gate image holds the load event until every other resource has
    // finished, since the load event does not wait for fetch or XHR, and the
    // background image is requested only once the stylesheet applies.
    await Promise.all([
      openGoldenPage(),
      (async () => {
        const gateRoute = await gate;
        await page.waitForFunction(
          (urls) => {
            const finished = new Set(
              performance
                .getEntriesByType('resource')
                .map((entry) => entry.name),
            );

            return urls.every((url) => finished.has(url));
          },
          [
            `${GOLDEN_ASSETS_URL}/golden-element.svg?fetch`,
            `${GOLDEN_ASSETS_URL}/golden-element.svg?xhr`,
            `${GOLDEN_ASSETS_URL}/golden-element.svg?background`,
            `${GOLDEN_ASSETS_URL}/golden-missing.svg`,
            crossOriginImageURL,
          ],
        );
        await gateRoute.fulfill({
          contentType: 'image/svg+xml',
          body: GATE_IMAGE_SVG,
        });
      })(),
    ]);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [DOCUMENT_LOAD_SCOPE])).toMatchGoldenFile(
      networkFile(browserName, 'resource-fetch-spans'),
    );
  });
});

test.describe('Vite 7 golden page: server timing', () => {
  test('emits a record for each Server-Timing metric of the navigation response', async ({
    page,
    requests,
    openGoldenPage,
    waitForEndedSpans,
    waitForLogRecordMatching,
    browserName,
  }) => {
    // A duration with a description, a description alone, a duration alone,
    // and a name alone.
    await page.route(GOLDEN_PAGE_URL, (route) =>
      serveGoldenPageWith(route, {
        'server-timing':
          'golden-db;dur=53.2;desc="Database", golden-cache;desc="Cache Hit", golden-app;dur=47, golden-miss',
      }),
    );
    const fetchURL = `${GOLDEN_NETWORK_URL}/fetch-server-timing`;
    await page.route(
      fetchURL,
      delayed((route) =>
        route.fulfill({
          status: 200,
          body: 'golden',
          headers: {
            'server-timing': 'golden-fetch;dur=1',
            'timing-allow-origin': '*',
          },
        }),
      ),
    );
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    await page.evaluate(async (url) => {
      await fetch(url).then((response) => response.text());
    }, fetchURL);
    await waitForEndedSpans([{ url: fetchURL }]);
    await page.evaluate(async (sentinel) => {
      window.EMBRACE_SDK.log.message(sentinel, 'info');
      await window.EMBRACE_SDK.flush();
    }, SENTINEL);

    for (const name of [
      'golden-db',
      'golden-cache',
      'golden-app',
      'golden-miss',
    ]) {
      await waitForLogRecordMatching(
        `the ${name} server timing`,
        isServerTiming(name),
      );
    }

    await waitForLogRecordMatching('the sentinel', isSentinel);
    // Only the navigation response's metrics are recorded.
    expect(
      requests.flatMap(logRecordsOf).filter(isServerTiming('golden-fetch')),
    ).toEqual([]);
    expect(
      onlyScopes(logsThrough(requests, 'the sentinel', isSentinel), [
        SERVER_TIMING_SCOPE,
      ]),
    ).toMatchGoldenFile(networkFile(browserName, 'server-timing-logs'));
  });

  test('drops Server-Timing metrics past the limit', async ({
    page,
    requests,
    openGoldenPage,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
  }) => {
    await page.route(GOLDEN_PAGE_URL, (route) =>
      serveGoldenPageWith(route, {
        'server-timing': Array.from(
          { length: SERVER_TIMING_LIMIT + 1 },
          (_, index) =>
            `golden-limit-${index.toString()};dur=${index.toString()}`,
        ).join(', '),
      }),
    );
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    await page.evaluate(async (sentinel) => {
      window.EMBRACE_SDK.log.message(sentinel, 'info');
      await window.EMBRACE_SDK.flush();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);

    expect(
      requests
        .flatMap(logRecordsOf)
        .filter((record) => record.eventName === 'emb-server-timing'),
    ).toHaveLength(SERVER_TIMING_LIMIT);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.server_timing.drop.count': 1,
    });
  });
});

test.describe('Vite 7 golden page: user timing', () => {
  test('exports marks as records and measures as spans, once per entry type, name and URL', async ({
    page,
    requests,
    openGoldenPage,
    armEntryBarrier,
    waitForLogRecordMatching,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    // Its observer is registered after the SDK's mark and measure observers,
    // so once it has seen the last measure the SDK has processed every entry.
    const processed = await armEntryBarrier({
      type: 'measure',
      name: 'not-golden-measure',
    });
    // Each start is 0: emb.user_timing.start_time is the offset from zero
    // time, which the SDK sets at the initial pageshow.
    await page.evaluate(() => {
      performance.mark('golden-mark', { startTime: 0 });
      performance.mark('golden-mark', {
        startTime: 0,
        detail: { duplicate: true },
      });
      performance.mark('golden-mark-detail', {
        startTime: 0,
        detail: { step: 'checkout', count: 2 },
      });
      performance.mark('golden-mark-string-detail', {
        startTime: 0,
        detail: 'plain',
      });
      performance.mark('not-golden-mark', { startTime: 0 });
      performance.measure('golden-measure', { start: 0, duration: 25 });
      performance.measure('golden-measure', { start: 0, duration: 50 });
      performance.measure('golden-measure-detail', {
        start: 0,
        duration: 10,
        detail: { route: '/cart' },
      });
      // Marks and measures are de-duplicated separately, so this measure is
      // recorded although a mark has the same name.
      performance.measure('golden-mark', { start: 0, duration: 5 });
      performance.measure('not-golden-measure', { start: 0, duration: 5 });
    });
    await processed.reached();
    await page.evaluate(() => window.EMBRACE_SDK.flush());

    for (const name of [
      'golden-mark',
      'golden-mark-detail',
      'golden-mark-string-detail',
    ]) {
      await waitForLogRecordMatching(`the ${name} mark`, isMark(name));
    }

    expect(
      requests.flatMap(logRecordsOf).filter(isMark('not-golden-mark')),
    ).toEqual([]);

    // A URL change rolls the part over, and a mark repeated on the next URL
    // is recorded again.
    const nextMarkProcessed = await armEntryBarrier({
      type: 'mark',
      name: 'golden-mark',
    });
    await page.evaluate(() => {
      history.pushState({}, '', '/platforms/vite-7/golden/next');
      performance.mark('golden-mark', { startTime: 0 });
    });
    await nextMarkProcessed.reached();
    await page.evaluate(() => window.EMBRACE_SDK.flush());

    const isNextMark = (record: ILogRecord) =>
      isMark('golden-mark')(record) &&
      String(recordAttribute(record, 'browser.url.full')).endsWith('/next');
    await waitForLogRecordMatching(
      'the golden-mark mark on the next URL',
      isNextMark,
    );

    const part = await waitForSessionPart(
      'the part the URL change ended',
      isEndedBy('web_soft_navigation'),
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [USER_TIMING_SCOPE])).toMatchGoldenFile(
      networkFile(browserName, 'user-timing-spans'),
    );
    expect(
      onlyScopes(
        logsThrough(
          requests,
          'the golden-mark mark on the next URL',
          isNextMark,
        ),
        [USER_TIMING_SCOPE],
      ),
    ).toMatchGoldenFile(networkFile(browserName, 'user-timing-logs'));
  });

  test('drops marks and measures past their limits', async ({
    page,
    requests,
    openGoldenPage,
    armEntryBarrier,
    endUserSession,
    waitForSessionPart,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    const processed = await armEntryBarrier({
      type: 'measure',
      name: `golden-limit-measure-${USER_TIMING_MEASURE_LIMIT.toString()}`,
    });
    await page.evaluate(
      ({ marks, measures }) => {
        for (let index = 0; index < marks; index++) {
          performance.mark(`golden-limit-mark-${index.toString()}`, {
            startTime: 0,
          });
        }

        for (let index = 0; index < measures; index++) {
          performance.measure(`golden-limit-measure-${index.toString()}`, {
            start: 0,
            duration: 1,
          });
        }
      },
      {
        marks: USER_TIMING_MARK_LIMIT + 1,
        measures: USER_TIMING_MEASURE_LIMIT + 1,
      },
    );
    await processed.reached();

    // flush resolves once every export has a response, and the mock API
    // records each request before it responds.
    await endUserSession({ flush: true });
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );

    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.user_timing_mark.drop.count': 1,
      'emb.app.applied_limit.user_timing_measure.drop.count': 1,
    });
    expect(
      requests.flatMap(logRecordsOf).filter(isUserTimingMark),
    ).toHaveLength(USER_TIMING_MARK_LIMIT);
    expect(
      spansOf(part.request).filter((span) =>
        span.name.startsWith('golden-limit-measure-'),
      ),
    ).toHaveLength(USER_TIMING_MEASURE_LIMIT);
  });
});

// Network span forwarding is decided at init from the cached remote config.
const NETWORK_SPAN_FORWARDING_CONFIG = {
  threshold: 100,
  network_span_forwarding: { pct_enabled: 100 },
};
// traceparent is not a CORS-safelisted header, so a cross-origin request that
// sends it is preflighted.
const CORS_PREFLIGHT_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET',
  'access-control-allow-headers': 'traceparent, tracestate',
};

test.describe('Vite 7 golden page: network span forwarding', () => {
  // Answers each URL and records whether the request carried a traceparent
  // header, so a test can check the attribute against what was sent.
  const answerRecordingTraceparent = async (
    page: Page,
    urls: readonly string[],
  ): Promise<Map<string, boolean>> => {
    const sent = new Map<string, boolean>();

    for (const url of urls) {
      await page.route(
        url,
        delayed((route) => {
          const request = route.request();

          if (request.method() === 'OPTIONS') {
            return route.fulfill({
              status: 204,
              headers: CORS_PREFLIGHT_HEADERS,
            });
          }

          sent.set(url, request.headers()['traceparent'] !== undefined);

          return route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': '*' },
            body: 'golden',
          });
        }),
      );
    }

    return sent;
  };

  const requestWithFetchAndXhr = (
    page: Page,
    fetchURLs: readonly string[],
    xhrURLs: readonly string[],
  ) =>
    page.evaluate(
      async ({ fetchURLs: fetches, xhrURLs: xhrs }) => {
        const xhr = (url: string) =>
          new Promise<void>((resolve) => {
            const request = new XMLHttpRequest();
            request.addEventListener('loadend', () => resolve());
            request.open('GET', url);
            request.send();
          });

        await Promise.all([
          ...fetches.map((url) =>
            fetch(url).then(
              (response) => response.text(),
              () => '',
            ),
          ),
          ...xhrs.map(xhr),
        ]);
      },
      { fetchURLs, xhrURLs },
    );

  test('records the traceparent of same-origin requests and of cross-origin requests that send none', async ({
    page,
    requests,
    seedRemoteConfig,
    openGoldenPage,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    const fetchURLs = [
      `${GOLDEN_NETWORK_URL}/forwarded-fetch`,
      `${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/forwarded-fetch`,
    ];
    const xhrURLs = [
      `${GOLDEN_NETWORK_URL}/forwarded-xhr`,
      `${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/forwarded-xhr`,
    ];
    const sent = await answerRecordingTraceparent(page, [
      ...fetchURLs,
      ...xhrURLs,
    ]);
    await seedRemoteConfig(NETWORK_SPAN_FORWARDING_CONFIG);
    expect(requests).toHaveLength(0);
    await openGoldenPage();

    await requestWithFetchAndXhr(page, fetchURLs, xhrURLs);
    await waitForEndedSpans([...fetchURLs, ...xhrURLs].map((url) => ({ url })));
    // propagateTraceHeaderCorsUrls is empty, so only same-origin requests
    // carry the header.
    expect(Object.fromEntries(sent)).toEqual({
      [`${GOLDEN_NETWORK_URL}/forwarded-fetch`]: true,
      [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/forwarded-fetch`]: false,
      [`${GOLDEN_NETWORK_URL}/forwarded-xhr`]: true,
      [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/forwarded-xhr`]: false,
    });

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(
      onlyScopes(part.request, [FETCH_SCOPE, XHR_SCOPE]),
    ).toMatchGoldenFile(
      networkFile(browserName, 'span-forwarding-spans'),
      fetchAndXhrOptions(browserName),
    );
  });

  test('records the traceparent of cross-origin requests it propagates the header to', async ({
    page,
    requests,
    seedRemoteConfig,
    openGoldenPage,
    waitForEndedSpans,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    const fetchURLs = [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/propagated-fetch`];
    const xhrURLs = [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/propagated-xhr`];
    const sent = await answerRecordingTraceparent(page, [
      ...fetchURLs,
      ...xhrURLs,
    ]);
    await seedRemoteConfig(NETWORK_SPAN_FORWARDING_CONFIG);
    expect(requests).toHaveLength(0);
    await openGoldenPage(['propagate-cross-origin']);

    await requestWithFetchAndXhr(page, fetchURLs, xhrURLs);
    await waitForEndedSpans([...fetchURLs, ...xhrURLs].map((url) => ({ url })));
    expect(Object.fromEntries(sent)).toEqual({
      [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/propagated-fetch`]: true,
      [`${GOLDEN_CROSS_ORIGIN_NETWORK_URL}/propagated-xhr`]: true,
    });

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(
      onlyScopes(part.request, [FETCH_SCOPE, XHR_SCOPE]),
    ).toMatchGoldenFile(
      networkFile(browserName, 'span-forwarding-propagated-spans'),
      fetchAndXhrOptions(browserName),
    );
  });
});
