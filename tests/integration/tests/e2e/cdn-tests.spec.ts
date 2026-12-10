import { expect, test } from '@playwright/test';
import type { IExportLogsServiceRequest } from '../../types.ts';
import { testWithMockApi } from '../../utils/index.ts';
import { logRecordsOf } from '../../utils/test-with-mock-api.ts';

declare global {
  interface Window {
    EmbraceWebSdk: typeof import('../../../../packages/web-sdk/src/index.ts');
  }
}

const CDN_TEST_URL = 'http://localhost:3001/public/cdn/index.html';
const CDN_TEST_LOG_MESSAGE = 'CDN test log message';

test.describe('CDN E2E Tests', () => {
  test('it should expose EmbraceWebSdk on window', async ({ page }) => {
    await page.goto(CDN_TEST_URL);

    const hasEmbraceWebSdk = await page.evaluate(
      () => typeof window.EmbraceWebSdk === 'object',
    );

    expect(hasEmbraceWebSdk).toBe(true);
  });

  test('it should expose initSDK function', async ({ page }) => {
    await page.goto(CDN_TEST_URL);

    const hasInitSDK = await page.evaluate(
      () => typeof window.EmbraceWebSdk?.initSDK === 'function',
    );

    expect(hasInitSDK).toBe(true);
  });

  test('it should expose 8 functions and an attributes object', async ({
    page,
  }) => {
    await page.goto(CDN_TEST_URL);

    const sdk = await page.evaluate(() => window.EmbraceWebSdk);

    expect(Object.entries(sdk).length).toBe(8);
  });

  test('it should not reinitialize when loaded twice', async ({ page }) => {
    await page.goto(CDN_TEST_URL);

    const result = await page.evaluate(() => {
      const firstRef = window.EmbraceWebSdk;

      // Simulate loading the script again by creating another script element
      return new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = '/embrace-web-sdk.js';
        script.onload = () => {
          resolve(window.EmbraceWebSdk === firstRef);
        };
        document.body.appendChild(script);
      });
    });

    expect(result).toBe(true);
  });

  testWithMockApi(
    'it should mark the resource as loaded from the CDN',
    async ({ page, requests, waitForLogRecordMatching }) => {
      await page.goto(CDN_TEST_URL);

      const initialized = await page.evaluate((message) => {
        const sdkControl = window.EmbraceWebSdk.initSDK({
          appID: '11111',
          appVersion: '1.0.0',
          embraceDataURL: 'http://localhost:3001',
          embraceConfigURL: 'http://localhost:3001',
        });
        window.EmbraceWebSdk.log.message(message, 'info');
        return Boolean(sdkControl);
      }, CDN_TEST_LOG_MESSAGE);

      expect(initialized).toBe(true);

      await waitForLogRecordMatching(
        'the manual log',
        (record) => record.body?.stringValue === CDN_TEST_LOG_MESSAGE,
      );

      const logRequest = requests.find((request) =>
        logRecordsOf(request).some(
          (record) => record.body?.stringValue === CDN_TEST_LOG_MESSAGE,
        ),
      );
      const resourceAttributes =
        (logRequest?.data as IExportLogsServiceRequest | undefined)
          ?.resourceLogs?.[0]?.resource?.attributes ?? [];

      expect(
        resourceAttributes.find(
          (attribute) => attribute.key === 'emb.is_sdk_loaded_from_cdn',
        )?.value,
      ).toEqual({ boolValue: true });
    },
  );
});
