import fs from 'node:fs';
import path, { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import zlib from 'node:zlib';
import { test as base } from '@playwright/test';
import { diff } from 'jest-diff';
import type { Request, Route } from 'playwright';
import type {
  IExportLogsServiceRequest,
  IExportTraceServiceRequest,
  IKeyValue,
  ILogRecord,
  IResourceLogs,
  ISpan,
  ReceivedSpans,
} from '../types.ts';
import type { Canonical, CanonicalOptions } from './canonicalize-otlp.ts';
import {
  canonicalExportRequest,
  canonicalExportSequence,
  canonicalStandaloneLogRecord,
  canonicalStandaloneLogRecords,
  spansOfTraceRequest,
} from './canonicalize-otlp.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

const GOLDEN_DIR = path.resolve(__dirname, '../tests/__golden__');
const INTENDED_CHANGE_MESSAGE = `\n\nIf you intended to change the golden files, run npm run test:integration:update-golden instead.`;
const shouldUpdateGolden = process.env['UPDATE_GOLDEN'] === '1';
const DEFAULT_REMOTE_CONFIG: Record<string, unknown> = {
  threshold: 100, // Default to 100% for tests
};
const LOG_RECORD_TIMEOUT_MS = 5_000;
const OTEL_REQUEST_REGEX = /http:\/\/localhost:3001\/v2\/(spans|logs)$/;
const REMOTE_CONFIG_REGEX = /^https?:\/\/.*\/v2\/config\?.*/;
const SIMULATED_REQUEST_REGEX = /simulated/;
const SESSION_PART_SPAN_NAME = 'emb-session-part';

// Every platform harness hangs its initSDK return value here, since
// page.evaluate cannot reach the bundle's module scope. Typed from source
// rather than the built package so a typecheck does not require a build.
declare global {
  interface Window {
    EMBRACE_SDK: Exclude<
      ReturnType<
        typeof import('../../../packages/web-sdk/src/index.ts').initSDK
      >,
      false
    >;
  }
}

export type EmbraceDataRequest = {
  url: string;
  headers: Record<string, string>;
  data: Record<string, unknown>;
};

type SimulatedResponse = {
  body: string;
  status: number;
};

type TestWithMockApi = {
  requests: EmbraceDataRequest[];
  waitForRequest: (url: RegExp) => Promise<void>;
  waitForOTelRequest: (count?: number) => Promise<void>;
  waitForOTelRequestMatching: (pattern: RegExp) => Promise<void>;
  waitForLogRecordMatching: (
    description: string,
    predicate: (logRecord: ILogRecord) => boolean,
  ) => Promise<ILogRecord>;
  getLogRecords: () => ILogRecord[];
  waitForRemoteConfigRequest: () => Promise<void>;
  withRemoteConfig: (remoteConfig?: Record<string, unknown>) => Promise<void>;
  withSimulatedResponse: (response: SimulatedResponse) => Promise<void>;
  setPageVisibility: (visibilityState: 'visible' | 'hidden') => Promise<void>;
  setPageFocus: (
    focused: boolean,
    options?: { dispatch?: boolean },
  ) => Promise<void>;
  getCurrentUserSessionId: () => Promise<string>;
  validateThatSessionPartsEnded: (
    expectedCount?: number,
    userSessionId?: string,
  ) => Promise<void>;
};

// Which export batch a record rides in depends on where the processor's batch
// window fell, so tests address records by content rather than request index.
export const logRecordsOf = (request: EmbraceDataRequest): ILogRecord[] => {
  if (!request.url.endsWith('/logs')) {
    return [];
  }

  const { resourceLogs = [] } = request.data as IExportLogsServiceRequest;

  return resourceLogs.flatMap((resourceLog) =>
    resourceLog.scopeLogs.flatMap((scopeLog) => scopeLog.logRecords ?? []),
  );
};

// Merges every /logs request into one payload, keyed by resource and scope,
// so a golden does not depend on how the batch processor split the records.
// With keep, only the records it accepts are merged, and a scope or resource
// left without records is dropped, so which batch carried a filtered-out
// record cannot change the payload.
export const mergedLogsRequest = (
  requests: EmbraceDataRequest[],
  keep?: (record: ILogRecord) => boolean,
): EmbraceDataRequest => {
  const resources = new Map<string, IResourceLogs>();
  const kept = (records: ILogRecord[] | undefined) =>
    keep ? (records ?? []).filter(keep) : (records ?? []);

  for (const request of requests) {
    if (!request.url.endsWith('/logs')) {
      continue;
    }

    const { resourceLogs = [] } = request.data as IExportLogsServiceRequest;

    for (const resourceLog of resourceLogs) {
      const resourceKey = JSON.stringify(resourceLog.resource ?? null);
      const merged = resources.get(resourceKey) ?? {
        resource: resourceLog.resource,
        schemaUrl: resourceLog.schemaUrl,
        scopeLogs: [],
      };
      resources.set(resourceKey, merged);

      for (const scopeLog of resourceLog.scopeLogs) {
        const scopeKey = JSON.stringify(scopeLog.scope ?? null);
        const existing = merged.scopeLogs.find(
          (candidate) => JSON.stringify(candidate.scope ?? null) === scopeKey,
        );

        if (existing) {
          existing.logRecords = [
            ...(existing.logRecords ?? []),
            ...kept(scopeLog.logRecords),
          ];
        } else {
          merged.scopeLogs.push({
            ...scopeLog,
            logRecords: [...kept(scopeLog.logRecords)],
          });
        }
      }
    }
  }

  const resourceLogs = keep
    ? [...resources.values()]
        .map((resourceLog) => ({
          ...resourceLog,
          scopeLogs: resourceLog.scopeLogs.filter(
            (scopeLog) => (scopeLog.logRecords ?? []).length > 0,
          ),
        }))
        .filter((resourceLog) => resourceLog.scopeLogs.length > 0)
    : [...resources.values()];

  return {
    url: 'http://localhost:3001/v2/logs',
    headers: {},
    data: { resourceLogs },
  };
};

// For a record the browser emits on some runs only, so a golden can leave it
// out on every run.
export const withoutLogRecords = (
  request: EmbraceDataRequest,
  drop: (record: ILogRecord) => boolean,
): EmbraceDataRequest => {
  const { resourceLogs = [] } = request.data as IExportLogsServiceRequest;

  return {
    ...request,
    data: {
      resourceLogs: resourceLogs.map((resourceLog) => ({
        ...resourceLog,
        scopeLogs: resourceLog.scopeLogs.map((scopeLog) => ({
          ...scopeLog,
          logRecords: (scopeLog.logRecords ?? []).filter(
            (record) => !drop(record),
          ),
        })),
      })),
    },
  };
};

// Records emitted after the awaited one can still be in flight, so the merge
// stops at the request that carries it.
export const logsThrough = (
  requests: EmbraceDataRequest[],
  description: string,
  predicate: (record: ILogRecord) => boolean,
): EmbraceDataRequest => {
  const lastIndex = requests.findIndex((request) =>
    logRecordsOf(request).some(predicate),
  );

  if (lastIndex === -1) {
    throw new Error(`No log request carried ${description}`);
  }

  return mergedLogsRequest(requests.slice(0, lastIndex + 1));
};

// The SDK gzips every export body.
export const decodedExportRequest = (
  request: Request,
  body: Buffer,
): EmbraceDataRequest => ({
  url: request.url(),
  headers: request.headers(),
  data: JSON.parse(zlib.gunzipSync(body).toString('utf-8')) as Record<
    string,
    unknown
  >,
});

export const spanRequests = (
  requests: EmbraceDataRequest[],
): EmbraceDataRequest[] =>
  requests.filter((request) => request.url.endsWith('/spans'));

// Keeps a golden to the scopes under test, so a change to an unrelated
// instrumentation does not churn it. Resources stay, so the golden still pins
// them.
export const onlyScopes = (
  request: EmbraceDataRequest,
  scopeNames: readonly string[],
): EmbraceDataRequest => {
  const kept = (scope: { name?: string } | undefined) =>
    scopeNames.includes(scope?.name ?? '');

  if ('resourceSpans' in request.data) {
    const { resourceSpans = [] } = request.data as IExportTraceServiceRequest;

    return {
      ...request,
      data: {
        resourceSpans: resourceSpans.map((resourceSpan) => ({
          ...resourceSpan,
          scopeSpans: resourceSpan.scopeSpans.filter((scopeSpan) =>
            kept(scopeSpan.scope),
          ),
        })),
      },
    };
  }

  const { resourceLogs = [] } = request.data as IExportLogsServiceRequest;

  return {
    ...request,
    data: {
      resourceLogs: resourceLogs.map((resourceLog) => ({
        ...resourceLog,
        scopeLogs: resourceLog.scopeLogs.filter((scopeLog) =>
          kept(scopeLog.scope),
        ),
      })),
    },
  };
};

export const attributeOf = (
  attributes: IKeyValue[],
  key: string,
): IKeyValue['value'] | undefined =>
  attributes.find((attribute) => attribute.key === key)?.value;

export const spansOf = (request: EmbraceDataRequest): ISpan[] =>
  spansOfTraceRequest(request.data as IExportTraceServiceRequest);

export const sessionPartSpansOf = (request: EmbraceDataRequest): ISpan[] =>
  spansOf(request).filter((span) => span.name === SESSION_PART_SPAN_NAME);

const testWithMockApi = base.extend<TestWithMockApi>({
  waitForRequest: [
    async ({ page }, use) => {
      await use(async (url) => {
        await page.waitForResponse(
          (response) => response.url().match(url) !== null,
        );
      });
    },
    { scope: 'test' },
  ],
  waitForOTelRequest: [
    // `requests` only holds OTel requests, so wait on the recorded buffer
    // rather than the network event. A per-test cursor resolves on a new
    // request without short-circuiting on one an earlier call consumed.
    async ({ requests }, use, testInfo) => {
      let consumed = 0;
      await use(async (count = 1) => {
        await expect
          .poll(() => requests.length, { timeout: testInfo.timeout })
          .toBeGreaterThanOrEqual(consumed + count);
        consumed += count;
      });
    },
    { scope: 'test' },
  ],
  waitForOTelRequestMatching: [
    async ({ requests }, use) => {
      await use(async (pattern: RegExp) => {
        const timeoutMs = 10_000;
        const start = Date.now();
        await new Promise<void>((resolve, reject) => {
          const interval = setInterval(() => {
            if (requests.some((r) => pattern.test(r.url))) {
              clearInterval(interval);
              resolve();
            } else if (Date.now() - start > timeoutMs) {
              clearInterval(interval);
              reject(
                new Error(
                  `Expected OTel request matching ${pattern.toString()} within ${timeoutMs.toString()}ms`,
                ),
              );
            }
          }, 100);
        });
      });
    },
    { scope: 'test' },
  ],
  waitForLogRecordMatching: [
    async ({ requests }, use) => {
      await use(async (description, predicate) => {
        const matches = await new Promise<ILogRecord[]>((resolve, reject) => {
          const start = Date.now();
          const interval = setInterval(() => {
            const records = requests.flatMap(logRecordsOf);
            const found = records.filter(predicate);

            if (found.length > 0) {
              clearInterval(interval);
              resolve(found);
            } else if (Date.now() - start > LOG_RECORD_TIMEOUT_MS) {
              clearInterval(interval);
              // Rejecting rather than throwing from the timer, which would leave
              // this promise pending until the whole test times out.
              reject(
                new Error(
                  `Expected a log record matching ${description} within ${LOG_RECORD_TIMEOUT_MS.toString()}ms, saw ${records.length.toString()} records`,
                ),
              );
            }
          }, 100);
        });

        // Asserted outside the timer for the same reason. Returning the first
        // match would hide a record the SDK emitted twice.
        expect(matches, `log records matching ${description}`).toHaveLength(1);

        return matches[0];
      });
    },
    { scope: 'test' },
  ],
  getLogRecords: [
    async ({ requests }, use) => {
      await use(() => requests.flatMap(logRecordsOf));
    },
    { scope: 'test' },
  ],
  waitForRemoteConfigRequest: [
    async ({ waitForRequest }, use) => {
      await use(async () => {
        await waitForRequest(REMOTE_CONFIG_REGEX);
      });
    },
    { scope: 'test' },
  ],
  requests: [
    async ({ page }, use) => {
      const requests: EmbraceDataRequest[] = [];
      const handler = async (route: Route, request: Request) => {
        const buffer = route.request().postDataBuffer();

        if (!buffer) {
          console.warn('Invalid request from SDK');
          await route.fulfill({ status: 200, body: '0' });
          return;
        }

        // Record synchronously before route.continue() so the entry is in
        // `requests` by the time waitForOTelRequest sees it.
        try {
          requests.push(decodedExportRequest(request, buffer));
        } catch (e) {
          console.error('Failed to parse request from SDK:', e);
        }

        await route.continue();
      };

      await page.route(OTEL_REQUEST_REGEX, handler);
      await use(requests);
    },
    { scope: 'test' },
  ],
  withRemoteConfig: [
    async ({ page }, use) =>
      use(async (remoteConfig?: Record<string, unknown>) => {
        await page.route(REMOTE_CONFIG_REGEX, async (route) => {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(remoteConfig || DEFAULT_REMOTE_CONFIG),
          });
        });
      }),
    { scope: 'test' },
  ],
  withSimulatedResponse: [
    async ({ page }, use) =>
      use(async (simulatedResponse: SimulatedResponse) => {
        await page.route(SIMULATED_REQUEST_REGEX, async (route) => {
          await route.fulfill(simulatedResponse);
        });
      }),
    { scope: 'test' },
  ],
  // Fakes visibility rather than actually hiding the tab, which Playwright
  // cannot do reliably.
  setPageVisibility: async ({ page }, use) => {
    await use(async (visibilityState) => {
      await page.evaluate((value) => {
        Object.defineProperty(document, 'visibilityState', {
          value,
          writable: true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }, visibilityState);
    });
  },
  // Playwright keeps every page focused, so focus is faked as well. Without
  // dispatch it only changes what document.hasFocus() returns, for a test
  // that must not fire the event the SDK would act on.
  setPageFocus: async ({ page }, use) => {
    await use(async (focused, { dispatch = true } = {}) => {
      await page.evaluate(
        ({ hasFocus, shouldDispatch }) => {
          Object.defineProperty(document, 'hasFocus', {
            value: () => hasFocus,
            configurable: true,
          });

          if (shouldDispatch) {
            window.dispatchEvent(new Event(hasFocus ? 'focus' : 'blur'));
          }
        },
        { hasFocus: focused, shouldDispatch: dispatch },
      );
    });
  },
  getCurrentUserSessionId: async ({ page }, use) => {
    await use(async () => {
      const userSessionId = await page.evaluate(() =>
        window.EMBRACE_SDK.session.getUserSessionId(),
      );

      if (!userSessionId) {
        throw new Error('Session ID is not available on the page');
      }

      return userSessionId;
    });
  },
  validateThatSessionPartsEnded: async ({ getCurrentUserSessionId }, use) => {
    await use(async (expectedCount = 1, userSessionId?: string) => {
      const currentUserSessionId =
        userSessionId ?? (await getCurrentUserSessionId());

      const timeout = setTimeout(() => {
        throw new Error(
          `Expected ${expectedCount.toString()} session parts but timed out`,
        );
      }, 4000);

      await new Promise((resolve) => {
        const interval = setInterval(() => {
          void (async () => {
            const response = await fetch(
              'http://localhost:3001/received-spans',
            );
            const receivedSpans = (await response.json()) as ReceivedSpans;
            const parts = receivedSpans[currentUserSessionId];
            const count = parts ? Object.keys(parts).length : 0;

            if (count >= expectedCount) {
              clearInterval(interval);
              clearTimeout(timeout);
              resolve(null);
            }
          })();
        }, 200);
      });
    });
  },
});

const goldenPathOf = (fileName: string): string => {
  fs.mkdirSync(GOLDEN_DIR, { recursive: true });

  return path.join(GOLDEN_DIR, fileName);
};

// Reading and handling ENOENT, rather than checking for the file first, leaves
// no window for the file to change between the check and the read.
const readGolden = (filePath: string): string | undefined => {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }

    throw error;
  }
};

// Goldens keep the raw payload so they stay readable; both sides are reduced
// to their canonical form only for the comparison.
const matchGolden = (
  fileName: string,
  received: unknown,
  canonicalize: (payload: unknown) => Canonical,
) => {
  const filePath = goldenPathOf(fileName);
  const golden = readGolden(filePath);

  if (golden === undefined) {
    if (!shouldUpdateGolden) {
      return {
        pass: false,
        message: () =>
          `Golden file ${fileName} does not exist.${INTENDED_CHANGE_MESSAGE}`,
      };
    }

    // 'wx' fails if another test created the file after the read.
    fs.writeFileSync(filePath, JSON.stringify(received, null, 2), {
      flag: 'wx',
    });

    return {
      pass: true,
      message: () => `Golden file created: ${filePath}`,
    };
  }

  const expectedCanonical = canonicalize(JSON.parse(golden) as unknown);
  const receivedCanonical = canonicalize(received);

  if (isDeepStrictEqual(receivedCanonical, expectedCanonical)) {
    return {
      pass: true,
      message: () => `Golden file matched: ${fileName}`,
    };
  }

  if (shouldUpdateGolden) {
    fs.writeFileSync(filePath, JSON.stringify(received, null, 2));

    return {
      pass: true,
      message: () => `Golden file updated: ${filePath}`,
    };
  }

  return {
    pass: false,
    message: () =>
      `Golden file ${fileName} does not match:\n${
        diff(expectedCanonical, receivedCanonical, {
          aAnnotation: 'Golden',
          bAnnotation: 'Received',
          expand: false,
          contextLines: 8,
        }) ?? ''
      }${INTENDED_CHANGE_MESSAGE}`,
  };
};

const expect = testWithMockApi.expect.extend({
  // A record's content is fixed the moment it is emitted, so it can be
  // snapshotted where the request containing it cannot.
  toMatchGoldenLogRecord: (received: ILogRecord, fileName: string) =>
    matchGolden(fileName, received, (payload) =>
      canonicalStandaloneLogRecord(payload as ILogRecord),
    ),
  // For records that prove something only together, such as two records
  // sharing a part ID, without pulling in the rest of their requests.
  toMatchGoldenLogRecords: (received: ILogRecord[], fileName: string) =>
    matchGolden(fileName, received, (payload) =>
      canonicalStandaloneLogRecords(payload as ILogRecord[]),
    ),
  toMatchGoldenFile: (
    received: EmbraceDataRequest,
    fileName: string,
    options: CanonicalOptions = {},
  ) =>
    matchGolden(fileName, received.data, (payload) =>
      canonicalExportRequest(payload as Record<string, unknown>, options),
    ),
  toMatchGoldenSequence: (received: EmbraceDataRequest[], fileName: string) =>
    matchGolden(
      fileName,
      received.map((request) => request.data),
      (payload) =>
        canonicalExportSequence(payload as Record<string, unknown>[]),
    ),
});

export default testWithMockApi;
export { expect };
