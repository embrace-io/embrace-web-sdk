// The scope of the OTel JS XHR instrumentation, so exported spans keep it.
export const XHR_INSTRUMENTATION_NAME =
  '@opentelemetry/instrumentation-xml-http-request';
export const XHR_INSTRUMENTATION_VERSION = '0.301.2';

export const XHR_EVENT_NAMES = {
  open: 'open',
  send: 'send',
  abort: 'abort',
  error: 'error',
  load: 'loaded',
  timeout: 'timeout',
} as const;
