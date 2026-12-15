/// <reference types="vite/client" />
import { DiagLogLevel, initSDK, user } from '@embrace-io/web-sdk';
import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import { ConsoleLogRecordExporter } from '@opentelemetry/sdk-logs';
import type { SpanExporter } from '@opentelemetry/sdk-trace';
import { ConsoleSpanExporter } from '@opentelemetry/sdk-trace';
import { version } from '../../../packages/web-sdk/package.json' with {
  type: 'json',
};

const APP_ID = import.meta.env.VITE_APP_ID;
const DATA_URL = import.meta.env.VITE_DATA_URL;
const CONFIG_URL = import.meta.env.VITE_CONFIG_URL;

type SDKInitConfig = NonNullable<Parameters<typeof initSDK>[0]>;

// ?disable=web-vital,fetch turns the named default instrumentations off with enabled: false.
const disabledInstrumentations = Object.fromEntries(
  (new URLSearchParams(window.location.search).get('disable')?.split(',') ?? [])
    .filter(Boolean)
    .map((name) => [name, { enabled: false }]),
);

const setupSDK = (
  instrumentations?: SDKInitConfig['instrumentations'],
  extraSpanExporters: SpanExporter[] = [],
  extraLogExporters: LogRecordExporter[] = [],
) => {
  const result = initSDK({
    logLevel: DiagLogLevel.ALL,
    appID: APP_ID || undefined,
    appVersion: version,
    spanExporters: [new ConsoleSpanExporter(), ...extraSpanExporters],
    logExporters: [new ConsoleLogRecordExporter(), ...extraLogExporters],
    defaultInstrumentationConfig: {
      'empty-root': {
        rootNode: document.getElementById('root'),
      },
      // To turn an instrumentation off, set `enabled: false` on its entry:
      // fetch: { enabled: false },
      // xhr: { enabled: false },
      // 'document-load': { enabled: false },
      ...disabledInstrumentations,
    },
    ...(instrumentations ? { instrumentations } : {}),
    embraceDataURL: DATA_URL ?? undefined,
    embraceConfigURL: CONFIG_URL ?? undefined,
  });

  if (result) {
    console.log('Successfully initialized the Embrace SDK', APP_ID, version);
  } else {
    console.error('Failed to initialize the Embrace SDK', APP_ID);
  }

  user.setUserId('test-user-id');
};

export { setupSDK };
