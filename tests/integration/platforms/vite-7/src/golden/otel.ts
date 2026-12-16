import { initSDK } from '@embrace-io/web-sdk';
import type { SpanProcessor } from '@opentelemetry/sdk-trace';
import { sharedSDKConfig } from '../sdkConfig.ts';

type EndedSpan = {
  name: string;
  scope: string;
  type: string | undefined;
  url: string | undefined;
};

const endedSpans: EndedSpan[] = [];

// User span processors run before the SDK's own, so a span is listed here in
// the same onEnd pass that queues it for export. Tests wait on this list to
// know a specific span has ended, which the SDK's console output does not say.
const endedSpanRecorder: SpanProcessor = {
  onStart: () => undefined,
  onEnd: (span) => {
    // Every processor's onEnding has run by now, so this is the emb.type the
    // span is exported and limited with.
    const type = span.attributes['emb.type'];
    const url = span.attributes['url.full'];
    endedSpans.push({
      name: span.name,
      scope: span.instrumentationScope.name,
      type: typeof type === 'string' ? type : undefined,
      url: typeof url === 'string' ? url : undefined,
    });
  },
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

// Each flag turns on one configuration variant, so a test opts into it with a
// query parameter and every other test keeps the default page.
const flags = new URLSearchParams(location.search);
// The mock server under its other host name, which is a different origin.
const CROSS_ORIGIN_NETWORK = /^http:\/\/127\.0\.0\.1:3001\//;

const sdkControl = initSDK({
  ...sharedSDKConfig(),
  spanProcessors: [endedSpanRecorder],
  useDocumentTitleAsPageLabel: !flags.has('no-title-label'),
  defaultInstrumentationConfig: {
    // Load-time frames exceed the LoAF threshold only on some runs, so only
    // the tests that need LoAF records turn it on.
    loaf: { enabled: flags.has('loaf') },
    'user-timing': {
      allowedEntries: (entry) => entry.name.startsWith('golden-'),
    },
    ...(flags.has('empty-root')
      ? { 'empty-root': { rootNode: document.getElementById('root') } }
      : {}),
    ...(flags.has('keep-path-options')
      ? { navigation: { shouldCleanupPathOptionsFromRouteName: false } }
      : {}),
    ...(flags.has('propagate-cross-origin')
      ? {
          fetch: { propagateTraceHeaderCorsUrls: [CROSS_ORIGIN_NETWORK] },
          xhr: { propagateTraceHeaderCorsUrls: [CROSS_ORIGIN_NETWORK] },
        }
      : {}),
    ...(flags.has('click-options')
      ? {
          click: {
            shouldTrack: (element) => !element.classList.contains('rage'),
            innerTextForElement: (element) =>
              `golden ${element.nodeName.toLowerCase()}`,
          },
        }
      : {}),
  },
});

// Falsy when remote config samples this device out, so tests can assert on
// the global's absence.
if (sdkControl) {
  window.EMBRACE_SDK = sdkControl;
}

export type { EndedSpan };
export { endedSpans };
