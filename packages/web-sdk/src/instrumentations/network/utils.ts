/*
 * Adapted from the OpenTelemetry fetch instrumentation
 * https://github.com/open-telemetry/opentelemetry-js/blob/experimental/v0.301.2/experimental/packages/opentelemetry-instrumentation-fetch/src/utils.ts
 */

import type { PropagateTraceHeaderCorsUrls } from './types.ts';

const REDACTED = 'REDACTED';

// https://opentelemetry.io/docs/specs/semconv/registry/attributes/url/
const QUERY_KEYS_TO_REDACT = new Set([
  'sig',
  'Signature',
  'AWSAccessKeyId',
  'X-Goog-Signature',
  'X-Amz-Signature',
  'X-Amz-Credential',
  'X-Amz-Security-Token',
]);

const decodeQueryKey = (key: string): string => {
  try {
    return decodeURIComponent(key.replace(/\+/g, ' '));
  } catch {
    return key;
  }
};

/**
 * Redacts the credentials and the sensitive query string values of an absolute
 * URL for `url.full`. Keys match case-sensitively, and a URL with nothing to
 * redact is returned exactly as given.
 */
export const redactUrl = (url: string): string => {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return url;
  }

  let redacted = false;
  if (parsedUrl.username || parsedUrl.password) {
    parsedUrl.username = REDACTED;
    parsedUrl.password = REDACTED;
    redacted = true;
  }

  if (parsedUrl.search.length > 1) {
    let queryRedacted = false;
    const pairs = parsedUrl.search
      .slice(1)
      .split('&')
      .map((pair) => {
        const separator = pair.indexOf('=');
        const key = separator === -1 ? pair : pair.slice(0, separator);
        if (QUERY_KEYS_TO_REDACT.has(decodeQueryKey(key))) {
          queryRedacted = true;
          return `${key}=${REDACTED}`;
        }
        return pair;
      });
    if (queryRedacted) {
      parsedUrl.search = `?${pairs.join('&')}`;
      redacted = true;
    }
  }

  return redacted ? parsedUrl.href : url;
};

/** The `propagateTraceHeaderCorsUrls` option as a list. */
export const toUrlList = (
  urls: PropagateTraceHeaderCorsUrls | undefined,
): Array<string | RegExp> | undefined =>
  typeof urls === 'string' || urls instanceof RegExp ? [urls] : urls;
