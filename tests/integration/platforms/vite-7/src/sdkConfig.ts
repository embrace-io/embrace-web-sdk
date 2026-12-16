import type { initSDK } from '@embrace-io/web-sdk';
import { DiagLogLevel } from '@embrace-io/web-sdk';
import { ConsoleLogRecordExporter } from '@opentelemetry/sdk-logs';
import { ConsoleSpanExporter } from '@opentelemetry/sdk-trace';

// The initSDK options the shared runner and the golden page have in common,
// so the two pages test the same SDK configuration.
const sharedSDKConfig = () => ({
  appID: '11111',
  appVersion: '1.0.0',
  spanExporters: [new ConsoleSpanExporter()],
  logExporters: [new ConsoleLogRecordExporter()],
  logLevel: DiagLogLevel.ALL,
  embraceDataURL: 'http://localhost:3001',
  embraceConfigURL: 'http://localhost:3001',
});

// Playwright drives the SDK through this global: page.evaluate runs in the page
// realm and cannot reach the bundle's module scope.
declare global {
  interface Window {
    EMBRACE_SDK: Exclude<ReturnType<typeof initSDK>, false>;
  }
}

export { sharedSDKConfig };
