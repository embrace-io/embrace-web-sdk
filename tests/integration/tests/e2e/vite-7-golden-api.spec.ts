import type { Page } from '@playwright/test';
import type { ILogRecord, ISpan } from '../../types.ts';
import type { EmbraceDataRequest } from '../../utils/index.ts';
import {
  appliedLimitsOf,
  attributeOf,
  extendedMockApiTestExpect as expect,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedByTest,
  isSentinel,
  logRecordsOf,
  logsThrough,
  onlyScopes,
  SENTINEL,
  SESSION_PARTS_SCOPE,
  spanRequests,
  spansOf,
  testGolden as test,
} from '../../utils/index.ts';

const TRACES_SCOPE = 'embrace-web-sdk-traces';
const LOGS_SCOPE = 'embrace-web-sdk-logs';
const NAVIGATION_SCOPE = 'NavigationInstrumentation';
const OTEL_TRACER = 'golden-otel-tracer';
const OTEL_LOGGER = 'golden-otel-logger';
const PAGE_URL_SECRET = 'golden-secret';
// A timestamp read as performance.now() would fall within the first hours of
// 1970.
const EPOCH_MS_2020 = 1_577_836_800_000;

const bodyOf = (record: ILogRecord): string => record.body?.stringValue ?? '';

const recordWithBody = (
  requests: EmbraceDataRequest[],
  body: string,
): ILogRecord => {
  const matches = requests
    .flatMap(logRecordsOf)
    .filter((record) => bodyOf(record) === body);
  expect(matches, `records with body ${body}`).toHaveLength(1);

  return matches[0];
};

// The attribute keys whose value contains the text, or '<not an attribute>'
// for any other string that does.
const keysCarrying = (value: unknown, text: string): string[] => {
  if (typeof value === 'string') {
    return value.includes(text) ? ['<not an attribute>'] : [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((entry) => keysCarrying(entry, text));
  }

  if (value === null || typeof value !== 'object') {
    return [];
  }

  if (
    'key' in value &&
    typeof value.key === 'string' &&
    'value' in value &&
    JSON.stringify(value.value).includes(text)
  ) {
    return [value.key];
  }

  return Object.values(value).flatMap((entry) => keysCarrying(entry, text));
};

const spanNamed = (request: EmbraceDataRequest, name: string): ISpan => {
  const matches = spansOf(request).filter((span) => span.name === name);
  expect(matches, `spans named ${name}`).toHaveLength(1);

  return matches[0];
};

// The URL of the first frame, in Chromium's `at <url>:1:2` and in Firefox's
// and WebKit's `@<url>:1:2`.
const FRAME_URL = /https?:\/\/[^\s()@]+?(?=:\d+:\d+)/;

// Symbolication maps each key, the stack of the snippet `embrace-web-cli
// upload` injects into a built file, to the bundle ID it wrote there, so each
// key must name a served file that carries its ID.
const expectFileBundleIds = async (page: Page, record: ILogRecord) => {
  const value = attributeOf(
    record.attributes,
    'emb.js_file_bundle_ids',
  )?.stringValue;
  expect(value).toBeDefined();
  const entries = Object.entries(
    JSON.parse(value as string) as Record<string, string>,
  );
  expect(entries.length).toBeGreaterThan(0);

  for (const [stack, bundleId] of entries) {
    expect(bundleId).toMatch(/^[0-9a-f]{32}$/);
    const url = FRAME_URL.exec(stack)?.[0];
    expect(url, `the file in ${stack}`).toBeDefined();
    const file = await page.request.get(url as string);
    expect(await file.text()).toContain(`"${bundleId}"`);
  }
};

const nanosecondsToMilliseconds = (nanoseconds: string | number): number =>
  Number(BigInt(nanoseconds) / 1_000_000n);

test.describe.configure({ timeout: 30_000 });

test.describe('Vite 7 golden page: manual APIs', () => {
  test.beforeEach(async ({ requests, openGoldenPage, waitUntilSettled }) => {
    // Requesting the fixture installs the export route before the page loads.
    expect(requests).toHaveLength(0);
    await openGoldenPage();
    await waitUntilSettled();
  });

  test('exports trace API spans with their nesting, events, exceptions, links, kinds and status', async ({
    page,
    requests,
    waitForSessionPart,
    browserName,
  }) => {
    await page.evaluate(() => {
      const { trace, user, session } = window.EMBRACE_SDK;
      // SpanKind and SpanStatusCode are hardcoded: they are wire values, and
      // evaluated code cannot import them.
      trace.startSpan('golden-before-user').end();
      user.setUserId('golden-user');

      const parent = trace.startSpan('golden-parent', {
        attributes: {
          'golden.string': 'a',
          'golden.int': 1,
          'golden.double': 1.5,
          'golden.bool': true,
          'golden.array': ['x', 'y'],
          'emb.type': 'caller-supplied',
        },
      });
      const child = trace.startSpan('golden-child', { parentSpan: parent });
      child.setAttribute('golden.removed', 'x');
      child.removeAttribute('golden.removed');
      child.updateName('golden-child-renamed');
      child.addEvent('golden-event', {
        'golden.event.string': 'v',
        'golden.event.int': 2,
      });
      child.addEvent('golden-event-no-attributes');
      child.end();
      // The parent has already ended when its child starts.
      trace.startSpan('golden-grandchild', { parentSpan: child }).end();
      parent.end();

      const target = trace.startSpan('golden-link-target');
      target.end();
      trace
        .startSpan('golden-linked-at-start', {
          links: [
            {
              context: target.spanContext(),
              attributes: { 'golden.link': 'start' },
            },
          ],
        })
        .end();
      const linkedLater = trace.startSpan('golden-linked-later');
      linkedLater.addLink({
        context: target.spanContext(),
        attributes: { 'golden.link': 'added' },
      });
      linkedLater.addLinks([
        {
          context: {
            traceId: '0af7651916cd43dd8448eb211c80319c',
            spanId: 'b7ad6b7169203331',
            traceFlags: 1,
          },
        },
      ]);
      linkedLater.end();

      const failed = trace.startSpan('golden-exception');
      failed.recordException(new TypeError('golden span type error'));
      failed.recordException({
        name: 'GoldenObjectError',
        message: 'golden object exception',
      });
      failed.recordException('golden string exception');
      failed.recordException(
        new DOMException('golden dom exception', 'AbortError'),
      );
      failed.setStatus({ code: 2, message: 'golden failure' });
      failed.end();

      trace.startSpan('golden-fail').fail();
      trace.startSpan('golden-abandon').fail({ code: 'user_abandon' });
      trace.startSpan('golden-fail-no-code').fail({});

      for (const kind of [1, 2, 3, 4]) {
        trace.startSpan(`golden-kind-${kind.toString()}`, { kind }).end();
      }

      // HTTP attributes make the SDK treat the span as a network request and
      // overwrite its emb.type, and url.full goes through the scrubbers.
      trace
        .startSpan('golden-manual-http', {
          kind: 2,
          attributes: {
            'http.request.method': 'GET',
            'http.response.status_code': 200,
            'url.full': 'https://user:secret@example.test/api?token=abc&keep=1',
          },
        })
        .end();

      const offsetTimes = trace.startSpan('golden-offset-times', {
        startTime: performance.now(),
      });
      offsetTimes.addEvent('golden-offset-event', performance.now());
      offsetTimes.end(performance.now());

      session.endUserSession();
    });

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);

    // Times are not compared in goldens. A performance.now() offset passed as
    // a span time must still be converted to epoch time.
    const offsetTimes = spanNamed(part.request, 'golden-offset-times');
    expect(
      nanosecondsToMilliseconds(offsetTimes.startTimeUnixNano),
    ).toBeGreaterThan(EPOCH_MS_2020);
    expect(
      nanosecondsToMilliseconds(offsetTimes.endTimeUnixNano),
    ).toBeGreaterThan(EPOCH_MS_2020);
    expect(
      nanosecondsToMilliseconds((offsetTimes.events ?? [])[0].timeUnixNano),
    ).toBeGreaterThan(EPOCH_MS_2020);

    expect(
      onlyScopes(part.request, [TRACES_SCOPE, SESSION_PARTS_SCOPE]),
    ).toMatchGoldenFile(goldenFile(browserName, 'api', 'trace-spans'));
  });

  test('exports spans and logs from the global OTel API', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    // emb.is_focused on every record depends on it.
    expect(await page.evaluate(() => document.hasFocus())).toBe(true);

    await page.evaluate(
      async ({ sentinel, tracerName, loggerName }) => {
        const { trace, logs } = window.GOLDEN.otel;
        const sdk = window.EMBRACE_SDK;
        const tracer = trace.getTracer(tracerName, '1.2.3');
        const logger = logs.getLogger(loggerName, '4.5.6');

        logger.emit({
          body: 'golden otel outside span',
          severityNumber: 9,
          severityText: 'INFO',
        });
        logger.emit({
          body: 'golden otel offset timestamp',
          severityNumber: 9,
          severityText: 'INFO',
          timestamp: performance.now(),
        });
        tracer.startActiveSpan(
          'golden-otel-parent',
          { kind: 1, attributes: { 'golden.otel': true } },
          (parent) => {
            tracer.startSpan('golden-otel-child', { kind: 3 }).end();
            sdk.trace.startSpan('golden-embrace-in-active-span').end();
            logger.emit({
              eventName: 'golden-otel-event',
              severityNumber: 13,
              severityText: 'WARN',
              body: { 'golden.key': 'value', 'golden.nested': { count: 1 } },
              attributes: { 'golden.int': 1 },
            });
            logger.emit({
              body: 'golden otel exception',
              severityNumber: 17,
              severityText: 'ERROR',
              exception: new RangeError('golden otel range'),
            });
            sdk.log.message('golden embrace log in active span', 'info');
            parent.end();
          },
        );
        sdk.log.message(sentinel, 'info');
        await sdk.flush();
      },
      { sentinel: SENTINEL, tracerName: OTEL_TRACER, loggerName: OTEL_LOGGER },
    );
    await waitForLogRecordMatching('the sentinel', isSentinel);

    // Times are not compared in goldens. A performance.now() offset passed as
    // a log timestamp must still be converted to epoch time.
    const offsetRecord = requests
      .flatMap(logRecordsOf)
      .find(
        (record) => record.body?.stringValue === 'golden otel offset timestamp',
      );
    expect(offsetRecord).toBeDefined();
    expect(
      nanosecondsToMilliseconds(offsetRecord?.timeUnixNano ?? 0),
    ).toBeGreaterThan(EPOCH_MS_2020);

    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    // As one sequence, each record emitted in golden-otel-parent resolves to
    // that span by name.
    expect([
      onlyScopes(part.request, [
        OTEL_TRACER,
        TRACES_SCOPE,
        SESSION_PARTS_SCOPE,
      ]),
      onlyScopes(logs, [LOGS_SCOPE, OTEL_LOGGER]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'otel'));
  });

  test('exports log API messages and exceptions with their limits applied', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(await page.evaluate(() => document.hasFocus())).toBe(true);

    const ownStack = await page.evaluate(async (sentinel) => {
      const { log, user, flush } = window.EMBRACE_SDK;
      log.message('golden before user', 'info');
      user.setUserId('golden-user');

      log.message('golden info', 'info');
      log.message('golden warning', 'warning');
      log.message('golden error', 'error');
      log.message('golden warning without stack', 'warning', {
        includeStacktrace: false,
      });
      log.message('golden error with caller stack', 'error', {
        stacktrace: 'at golden (golden.js:1:1)',
      });
      log.message('   golden trimmed   ', 'info');
      // Dropped: an empty message and an unknown severity.
      log.message('', 'info');
      // @ts-expect-error an unknown severity
      log.message('golden invalid severity', 'fatal');
      // @ts-expect-error attributes that are not a plain object
      log.message('golden non-plain attributes', 'info', { attributes: ['x'] });
      log.message('golden attributes', 'info', {
        attributes: {
          'golden.string': 'a',
          'golden.int': 42,
          'golden.bool': true,
          'golden.array': ['x', 'y'],
          'golden.undefined': undefined,
        },
      });
      log.message('golden scrubbed attribute', 'info', {
        attributes: {
          'url.full': 'https://user:secret@example.test/api?token=abc&keep=1',
        },
      });
      log.message('w'.repeat(4001), 'warning', { includeStacktrace: false });
      log.message('golden too many attributes', 'info', {
        attributes: Object.fromEntries(
          Array.from({ length: 51 }, (_, index) => [
            `golden.attr.${index.toString().padStart(2, '0')}`,
            index,
          ]),
        ),
      });
      log.message('golden long attribute', 'info', {
        attributes: { ['k'.repeat(129)]: 'v'.repeat(257) },
      });

      class GoldenError extends Error {
        public constructor(message: string) {
          super(message);
          this.name = 'GoldenError';
        }
      }
      const circular: Record<string, unknown> = {};
      circular['self'] = circular;

      const ownError = new Error('golden error exception');
      log.logException(ownError);
      log.logException(new TypeError('golden type error'), {
        attributes: { 'golden.attr': 7 },
      });
      log.logException(new GoldenError('golden subclass'));
      log.logException(
        new Error('golden with cause', {
          cause: new Error('golden root cause'),
        }),
      );
      log.logException(new DOMException('golden dom exception', 'AbortError'));
      log.logException({ code: 42, reason: 'golden' });
      log.logException(circular);
      log.logException('golden string exception');
      log.logException(42);
      log.logException(null);
      log.logException(undefined);
      log.logException(new Error('e'.repeat(1025)));
      log.logException(new Error('golden exception attribute limits'), {
        attributes: {
          ['k'.repeat(129)]: 'v'.repeat(257),
          ...Object.fromEntries(
            Array.from({ length: 50 }, (_, index) => [
              `golden.attr.${index.toString().padStart(2, '0')}`,
              index,
            ]),
          ),
        },
      });
      log.logException(new Error('golden unhandled manual'), {
        handled: false,
      });
      log.logException(new Error('golden unhandled error'), {
        handled: false,
        handler: 'global_exception',
      });
      log.logException(new Error('golden unhandled rejection'), {
        handled: false,
        handler: 'promise_rejection',
      });

      user.clearUserId();
      log.message('golden after clear user', 'info');
      log.message(sentinel, 'info');
      await flush();

      return ownError.stack;
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);

    // Goldens compare only whether a stack was captured, so the stacks a
    // caller supplies are compared here.
    expect(
      attributeOf(
        recordWithBody(requests, 'golden error with caller stack').attributes,
        'emb.stacktrace.js',
      ),
    ).toEqual({ stringValue: 'at golden (golden.js:1:1)' });
    expect(ownStack).toBeDefined();
    expect(
      attributeOf(
        recordWithBody(requests, 'golden error exception').attributes,
        'exception.stacktrace',
      ),
    ).toEqual({ stringValue: ownStack });
    await expectFileBundleIds(page, recordWithBody(requests, 'golden warning'));
    await expectFileBundleIds(
      page,
      recordWithBody(requests, 'golden error exception'),
    );

    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect([
      onlyScopes(part.request, [SESSION_PARTS_SCOPE]),
      onlyScopes(logs, [LOGS_SCOPE]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'log'));
  });

  test('exports log.logConversion conversions with limits applied', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(await page.evaluate(() => document.hasFocus())).toBe(true);

    await page.evaluate(async (sentinel) => {
      const { log, user, flush } = window.EMBRACE_SDK;
      user.setUserId('golden-user');

      log.logConversion('golden-no-attributes');
      log.logConversion('golden-attributes', {
        total: 99.5,
        currency: 'USD',
        items: 5,
        express: true,
        // Past the 64-bit range of an OTLP intValue.
        huge: 2 ** 64,
      });
      log.logConversion('golden-attribute-limits', {
        ['k'.repeat(129)]: 'v'.repeat(1025),
        // 099 and 100 are past the 100 attributes a conversion keeps.
        ...Object.fromEntries(
          Array.from({ length: 101 }, (_, index) => [
            `golden.attr.${index.toString().padStart(3, '0')}`,
            index,
          ]),
        ),
      });
      log.logConversion('t'.repeat(129));
      // Dropped.
      log.logConversion('');

      log.message(sentinel, 'info');
      await flush();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);

    expect(
      requests
        .flatMap(logRecordsOf)
        .filter((record) => record.eventName === 'conversion')
        .map(
          (record) =>
            attributeOf(record.attributes, 'emb.conversion.type')?.stringValue,
        ),
    ).toEqual([
      'golden-no-attributes',
      'golden-attributes',
      'golden-attribute-limits',
      't'.repeat(128),
    ]);
    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect([
      onlyScopes(part.request, [SESSION_PARTS_SCOPE]),
      onlyScopes(logs, [LOGS_SCOPE]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'conversion'));
  });

  test('stamps page labels and routes on spans and logs', async ({
    page,
    requests,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    await page.evaluate(async (sentinel) => {
      const sdk = window.EMBRACE_SDK;
      const record = (name: string) => {
        sdk.trace.startSpan(name).end();
        sdk.log.message(name, 'info');
      };

      record('golden-page-initial');
      sdk.page.setPageLabel('Golden Label');
      record('golden-page-label');
      sdk.page.setCurrentRoute({ url: '/golden/42' });
      record('golden-page-route-unresolved');
      sdk.page.setCurrentRoute({
        url: '/golden/42',
        path: '/golden/:id(\\d+)',
        label: 'Golden Route',
      });
      record('golden-page-route-resolved');
      sdk.page.clearCurrentRoute();
      record('golden-page-cleared');
      sdk.log.message(sentinel, 'info');
      await sdk.flush();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);
    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    // As one sequence, a span and the record emitted with it must carry the
    // same app.surface.id.
    expect([
      onlyScopes(part.request, [
        TRACES_SCOPE,
        NAVIGATION_SCOPE,
        SESSION_PARTS_SCOPE,
      ]),
      onlyScopes(logs, [LOGS_SCOPE]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'page'));
  });

  test('drops trace API events, attributes and spans past their limits', async ({
    page,
    requests,
    waitForSessionPart,
  }) => {
    const endedBeforePartEnd = await page.evaluate(() => {
      const { trace, session } = window.EMBRACE_SDK;

      const events = trace.startSpan('golden-many-events');
      for (let index = 0; index < 201; index++) {
        events.addEvent(`golden-event-${index.toString()}`);
      }
      events.end();

      // emb.type is set at start, so 200 more attributes go 1 over the limit.
      const attributes = trace.startSpan('golden-many-attributes');
      attributes.setAttributes(
        Object.fromEntries(
          Array.from({ length: 200 }, (_, index) => [
            `golden.attr.${index.toString()}`,
            index,
          ]),
        ),
      );
      attributes.end();

      for (let index = 0; index < 1000; index++) {
        trace.startSpan(`golden-span-${index.toString()}`).end();
      }

      // Network spans, such as the SDK's own uploads, count against the
      // network request limit instead.
      const ended = window.GOLDEN.endedSpans.filter(
        (span) =>
          span.name !== 'emb-session-part' &&
          span.type !== 'perf.network_request',
      ).length;
      session.endUserSession();

      return ended;
    });

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);

    const manyEvents = spanNamed(part.request, 'golden-many-events');
    expect(manyEvents.events).toHaveLength(200);
    expect(manyEvents.droppedEventsCount).toBe(1);

    // SDK processors write their attributes past the limit, so only the
    // dropped caller attribute is counted.
    const manyAttributes = spanNamed(part.request, 'golden-many-attributes');
    expect(manyAttributes.droppedAttributesCount).toBe(1);
    expect(
      attributeOf(manyAttributes.attributes, 'golden.attr.199'),
    ).toBeUndefined();

    const exported = spansOf(part.request).filter(
      (span) =>
        span.name !== 'emb-session-part' &&
        attributeOf(span.attributes, 'emb.type')?.stringValue !==
          'perf.network_request',
    );
    expect(exported).toHaveLength(1000);
    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.span.drop.count': endedBeforePartEnd - 1000,
    });
  });

  test('drops and truncates logs, exceptions, breadcrumbs and properties past their limits', async ({
    page,
    requests,
    waitForSessionPart,
  }) => {
    await page.evaluate(() => {
      const { log, session } = window.EMBRACE_SDK;

      for (let index = 0; index < 101; index++) {
        log.message(`golden info ${index.toString()}`, 'info');
      }
      for (let index = 0; index < 201; index++) {
        log.message(`golden warning ${index.toString()}`, 'warning', {
          includeStacktrace: false,
        });
      }
      for (let index = 0; index < 501; index++) {
        log.message(`golden error ${index.toString()}`, 'error', {
          includeStacktrace: false,
        });
      }
      for (let index = 0; index < 501; index++) {
        log.logException(new Error(`golden exception ${index.toString()}`), {
          handled: false,
        });
      }
      for (let index = 0; index < 101; index++) {
        session.addBreadcrumb(`golden breadcrumb ${index.toString()}`);
      }
      session.addProperty('golden_long_value', 'v'.repeat(257));
      for (let index = 0; index < 100; index++) {
        session.addProperty(`golden_property_${index.toString()}`, 'value');
      }

      session.endUserSession();
    });

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );

    expect(appliedLimitsOf(part.attributes)).toEqual({
      'emb.app.applied_limit.info_log.drop.count': 1,
      'emb.app.applied_limit.warning_log.drop.count': 1,
      'emb.app.applied_limit.error_log.drop.count': 1,
      'emb.app.applied_limit.exception.drop.count': 1,
      'emb.app.applied_limit.breadcrumb.drop.count': 1,
      'emb.app.applied_limit.session_property.drop.count': 1,
      'emb.app.applied_limit.session_property_value.truncate_string.count': 1,
    });
    // Both counters include the records the limits dropped.
    expect(part.attributes['emb.error_log_count']).toBe(501);
    expect(part.attributes['emb.unhandled_exceptions_count']).toBe(501);

    const breadcrumbs = (part.span.events ?? []).filter(
      (event) => event.name === 'emb-breadcrumb',
    );
    expect(breadcrumbs).toHaveLength(100);

    const properties = Object.keys(part.attributes).filter((key) =>
      key.startsWith('emb.properties.'),
    );
    expect(properties).toHaveLength(100);
    expect(part.attributes['emb.properties.golden_long_value']).toBe(
      'v'.repeat(256),
    );

    // flush resolves once every export has a response, and the mock API
    // records each request before it responds.
    await page.evaluate(() => window.EMBRACE_SDK.flush());
    const exportedCounts: Record<string, number> = {};

    for (const record of requests.flatMap(logRecordsOf)) {
      const kind = /^golden (info|warning|error|exception) \d+$/.exec(
        bodyOf(record),
      )?.[1];

      if (kind !== undefined) {
        exportedCounts[kind] = (exportedCounts[kind] ?? 0) + 1;
      }
    }

    expect(exportedCounts).toEqual({
      info: 100,
      warning: 200,
      error: 500,
      exception: 500,
    });
  });

  test('sends every export with the app ID, device ID and encoding headers', async ({
    page,
    requests,
    waitForLogRecordMatching,
    waitForSessionPart,
  }) => {
    await page.evaluate(async (sentinel) => {
      const sdk = window.EMBRACE_SDK;
      sdk.log.message(sentinel, 'info');
      await sdk.flush();
      sdk.session.endUserSession();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);
    await waitForSessionPart('the part the test ended', isEndedByTest);

    const deviceId = await page.evaluate(() =>
      window.EMBRACE_SDK.user.getEmbraceUserId(),
    );
    expect(deviceId).toMatch(/^[0-9A-F]{32}$/);
    expect(requests.map(({ url }) => new URL(url).pathname)).toEqual(
      expect.arrayContaining(['/v2/logs', '/v2/spans']),
    );

    for (const { headers } of requests) {
      expect(headers).toMatchObject({
        'x-em-aid': '11111',
        'x-em-did': deviceId,
        'content-encoding': 'gzip',
        'content-type': 'application/json',
      });
    }
  });
});

test.describe('Vite 7 golden page: page configuration', () => {
  test('keeps path options in the route span name when configured to', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage(['keep-path-options']);
    await waitUntilSettled();

    await page.evaluate(() => {
      const { page: pageApi } = window.EMBRACE_SDK;
      pageApi.setCurrentRoute({ url: '/golden/42' });
      pageApi.setCurrentRoute({
        url: '/golden/42',
        path: '/golden/:id(\\d+)',
        label: 'Golden Route',
      });
    });
    await endUserSession();

    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect(onlyScopes(part.request, [NAVIGATION_SCOPE])).toMatchGoldenFile(
      goldenFile(browserName, 'api', 'route-path-options-spans'),
    );
  });

  test('leaves the page label unset when the document title is not used', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage(['no-title-label']);
    await waitUntilSettled();

    await page.evaluate(async (sentinel) => {
      const sdk = window.EMBRACE_SDK;
      const record = (name: string) => {
        sdk.trace.startSpan(name).end();
        sdk.log.message(name, 'info');
      };

      record('golden-no-label');
      sdk.page.setPageLabel('Golden Label');
      record('golden-label');
      sdk.log.message(sentinel, 'info');
      await sdk.flush();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);
    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    expect([
      onlyScopes(part.request, [
        TRACES_SCOPE,
        NAVIGATION_SCOPE,
        SESSION_PARTS_SCOPE,
      ]),
      onlyScopes(logs, [LOGS_SCOPE]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'no-title-label'));
  });

  test('scrubs sensitive query parameters from the page URL', async ({
    page,
    requests,
    openGoldenPage,
    waitUntilSettled,
    waitForLogRecordMatching,
    endUserSession,
    waitForSessionPart,
    browserName,
  }) => {
    expect(requests).toHaveLength(0);
    await openGoldenPage([], { query: `token=${PAGE_URL_SECRET}&keep=1` });
    await waitUntilSettled();

    await page.evaluate(async (sentinel) => {
      const sdk = window.EMBRACE_SDK;
      sdk.trace.startSpan('golden-on-sensitive-url').end();
      sdk.log.message('golden-on-sensitive-url', 'info');
      sdk.log.message(sentinel, 'info');
      await sdk.flush();
    }, SENTINEL);
    await waitForLogRecordMatching('the sentinel', isSentinel);
    const logs = logsThrough(requests, 'the sentinel', isSentinel);

    await endUserSession();
    const part = await waitForSessionPart(
      'the part the test ended',
      isEndedByTest,
    );
    expect(spanRequests(requests)).toHaveLength(1);
    // The page-load spans are outside the scopes the golden keeps.
    for (const name of ['documentFetch', 'documentLoad']) {
      expect(
        attributeOf(spanNamed(part.request, name).attributes, 'url.full'),
        `url.full on ${name}`,
      ).toEqual({ stringValue: `${GOLDEN_PAGE_URL}?token=REDACTED&keep=1` });
    }
    expect(
      [
        ...new Set(
          keysCarrying(
            requests.map(({ data }) => data),
            PAGE_URL_SECRET,
          ),
        ),
      ],
      `attributes carrying ${PAGE_URL_SECRET}`,
    ).toEqual([]);
    expect([
      onlyScopes(part.request, [
        TRACES_SCOPE,
        NAVIGATION_SCOPE,
        SESSION_PARTS_SCOPE,
      ]),
      onlyScopes(logs, [LOGS_SCOPE]),
    ]).toMatchGoldenSequence(goldenFile(browserName, 'api', 'scrubbed-url'));
  });
});
