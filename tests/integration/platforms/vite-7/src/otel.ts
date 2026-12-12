import { initSDK } from '@embrace-io/web-sdk';
import { sharedSDKConfig } from './sdkConfig.ts';

const sdkControl = initSDK({
  ...sharedSDKConfig(),
  useDocumentTitleAsPageLabel: true,
  defaultInstrumentationConfig: {
    loaf: { enabled: false },
    'user-timing': { allowedEntries: [] },
  },
});

// Falsy during SSR, when remote config samples this device out, or on init
// failure, so tests can assert on the global's absence.
if (sdkControl) {
  window.EMBRACE_SDK = sdkControl;
}

export { sdkControl };
