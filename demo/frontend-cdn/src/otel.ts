import { ConsoleLogRecordExporter } from '@opentelemetry/sdk-logs';
import { ConsoleSpanExporter } from '@opentelemetry/sdk-trace';

const SAMPLE_APP_ID = import.meta.env.VITE_APP_ID;

const setupOTel = () => {
  // @ts-expect-error
  window.EmbraceWebSdk.initSDK({
    appID: SAMPLE_APP_ID || undefined,
    appVersion: '0.0.1',
    spanExporters: [new ConsoleSpanExporter()],
    logExporters: [new ConsoleLogRecordExporter()],
  });
};

export { setupOTel };
