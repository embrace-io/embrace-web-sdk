/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Copied from OpenTelemetry Browser
 * https://github.com/open-telemetry/opentelemetry-browser/blob/60fbd296ea3db6261c823abfd4a6673c971c3c2e/packages/instrumentation/src/utils/url.ts
 * It differs in leaving out defaultSanitizeUrl: the SDK redacts with redactUrl.
 */

/**
 * Parses a URL, resolving relative URLs against document.baseURI (or location.href)
 * @param url
 */
export function parseUrl(url: string): URL {
  return new URL(url, document?.baseURI || location?.href);
}

/**
 * Tells if the given URL matches any of the string|RegExp provided in the list
 * @param url
 * @param urlsToMatch
 */
export function matchesUrl(
  url: string,
  urlsToMatch?: Array<string | RegExp>,
): boolean {
  if (!urlsToMatch) {
    return false;
  }

  for (const urlToMatch of urlsToMatch) {
    if (typeof urlToMatch === 'string') {
      if (url === urlToMatch) {
        return true;
      }
    } else if (url.match(urlToMatch)) {
      return true;
    }
  }
  return false;
}

const HTTP_PORT_FROM_PROTOCOL: { [key: string]: string } = {
  'https:': '443',
  'http:': '80',
};
/**
 * Extracts the server port from the given URL object
 */
export function serverPortFromUrl(url: URL): number | undefined {
  const serverPort = Number(url.port || HTTP_PORT_FROM_PROTOCOL[url.protocol]);
  // Guard with `if (serverPort)` because `Number('') === 0`.
  if (serverPort && !Number.isNaN(serverPort)) {
    return serverPort;
  } else {
    return undefined;
  }
}
