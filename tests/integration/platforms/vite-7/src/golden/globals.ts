import { logs, trace } from '@opentelemetry/api';
import type { EndedSpan } from './otel.ts';
import { endedSpans } from './otel.ts';

type GoldenGlobals = {
  endedSpans: EndedSpan[];
  otel: { logs: typeof logs; trace: typeof trace };
  throwError: (message: string) => Promise<void>;
  throwValue: (value: unknown) => Promise<void>;
  rejectWithError: (message: string) => Promise<void>;
  rejectWithValue: (value: unknown) => Promise<void>;
};

declare global {
  interface Window {
    GOLDEN: GoldenGlobals;
  }
}

// The HTML spec mutes error reports from scripts it does not treat as
// same-origin classic or module scripts, and code that Playwright evaluates is
// not guaranteed to count as one, so the bundle raises in a task of its own.
// The SDK registers its listener at init, before this one, so the promise
// resolves after the SDK has recorded the exception.
const raiseInTask = (
  eventType: 'error' | 'unhandledrejection',
  raise: () => void,
): Promise<void> =>
  new Promise((resolve) => {
    window.addEventListener(eventType, () => resolve(), { once: true });
    setTimeout(raise);
  });

const installGoldenGlobals = () => {
  window.GOLDEN = {
    endedSpans,
    otel: { logs, trace },
    throwError: (message) =>
      raiseInTask('error', () => {
        throw new Error(message);
      }),
    throwValue: (value) =>
      raiseInTask('error', () => {
        throw value;
      }),
    rejectWithError: (message) =>
      raiseInTask('unhandledrejection', () => {
        void Promise.reject(new Error(message));
      }),
    rejectWithValue: (value) =>
      raiseInTask('unhandledrejection', () => {
        void Promise.reject(value);
      }),
  };
};

export { installGoldenGlobals };
