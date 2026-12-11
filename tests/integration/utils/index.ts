import {
  appliedLimitsOf,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedByTest,
  isWebVital,
  recordAttribute,
  SESSION_PARTS_SCOPE,
  testGolden,
} from './golden-page.ts';
import { processSondaReport } from './process-sonda-report.ts';
import runE2ETests from './run-e2e-tests.ts';
import runPlatformBuildSmokeTest from './run-platform-smoke-test.ts';
import testWithMockApi, {
  attributeOf,
  expect as extendedMockApiTestExpect,
  logRecordsOf,
  logsThrough,
  onlyScopes,
  spanRequests,
  spansOf,
  withoutLogRecords,
} from './test-with-mock-api.ts';

export type { EmbraceDataRequest } from './test-with-mock-api.ts';
export {
  appliedLimitsOf,
  attributeOf,
  extendedMockApiTestExpect,
  GOLDEN_PAGE_URL,
  goldenFile,
  isEndedByTest,
  isWebVital,
  logRecordsOf,
  logsThrough,
  onlyScopes,
  processSondaReport,
  recordAttribute,
  runE2ETests,
  runPlatformBuildSmokeTest,
  SESSION_PARTS_SCOPE,
  spanRequests,
  spansOf,
  testGolden,
  testWithMockApi,
  withoutLogRecords,
};
