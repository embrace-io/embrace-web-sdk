import {
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_URL_QUERY,
} from '@opentelemetry/semantic-conventions';
import type { AttributeScrubber } from '../common/index.ts';
import { KEY_BROWSER_URL_FULL } from '../constants/index.ts';
import { KEY_EMB_ELEMENT_TIMING_URL } from '../instrumentations/element-timing/ElementTimingInstrumentation/constants.ts';

const HOST_CREDENTIALS_REGEX = /\/\/[^/?#@]*:[^/?#@]*@/;

// https://github.com/open-telemetry/semantic-conventions/blob/4489dba0a898980afcbfad658f47d5f47b98ae63/docs/registry/url/README.md?plain=1#L43
const DEFAULT_SENSITIVE_TOKENS = [
  'X-Amz-Signature',
  'X-Amz-Credential',
  'X-Amz-Security-Token',
  'AWSAccessKeyId',
  'Signature',
  'sig',
  'X-Goog-Signature',
  'password',
  'auth',
  'pw',
  'token',
  'code',
  'api_key',
];

type scrubArgs = {
  value: string;
  queryParamRegex: RegExp;
  scrubPath: boolean;
  scrubQuery: boolean;
};

const scrubURL = ({
  value,
  queryParamRegex,
  scrubPath,
  scrubQuery,
}: scrubArgs) => {
  let scrubbed = value;

  if (scrubPath) {
    // scrub credentials passed via URL in form of `https://username:password@www.example.com/`
    scrubbed = scrubbed.replace(HOST_CREDENTIALS_REGEX, '//REDACTED:REDACTED@');
  }

  if (scrubQuery) {
    // scrub query string parameters of the form "key=sensitiveValue"
    scrubbed = scrubbed.replaceAll(queryParamRegex, '$1$2=REDACTED');
  }

  return scrubbed;
};

// Replace with RegExp.escape once it moves from Baseline Newly available to Widely available.
const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getQueryParamRegex = (additionalSensitiveQueryTokens?: string[]) => {
  const sensitiveQueryTokens = [
    ...DEFAULT_SENSITIVE_TOKENS,
    ...(additionalSensitiveQueryTokens || []),
  ];

  // The fragment is matched too, since the OAuth implicit flow returns its tokens there.
  return new RegExp(
    `(^|[?&#])(${sensitiveQueryTokens.map(escapeRegExp).join('|')}|[^?&#=/]*token)=[^&#]+`,
    'gi',
  );
};

const getFullURLScrubber =
  (queryParamRegex: RegExp) =>
  (value: string): string =>
    scrubURL({ value, queryParamRegex, scrubPath: true, scrubQuery: true });

/**
 * Returns the scrubber the default attribute scrubbers apply to url.full, for URLs that the SDK exports outside a
 * URL-keyed attribute, such as inside a log body.
 */
export const getDefaultURLScrubber = (
  additionalSensitiveQueryTokens?: string[],
): ((url: string) => string) =>
  getFullURLScrubber(getQueryParamRegex(additionalSensitiveQueryTokens));

export const getDefaultAttributeScrubbers = (
  additionalSensitiveQueryTokens?: string[],
): AttributeScrubber[] => {
  const queryParamRegex = getQueryParamRegex(additionalSensitiveQueryTokens);
  const scrubFullURL = getFullURLScrubber(queryParamRegex);

  return [
    {
      // https://github.com/open-telemetry/semantic-conventions/blob/4489dba0a898980afcbfad658f47d5f47b98ae63/docs/registry/url/README.md?plain=1#L32
      key: ATTR_URL_FULL,
      scrub: scrubFullURL,
    },
    { key: KEY_BROWSER_URL_FULL, scrub: scrubFullURL },
    { key: KEY_EMB_ELEMENT_TIMING_URL, scrub: scrubFullURL },
    {
      // https://github.com/open-telemetry/semantic-conventions/blob/4489dba0a898980afcbfad658f47d5f47b98ae63/docs/registry/url/README.md?plain=1#L76
      key: ATTR_URL_PATH,
      scrub: (value: string) =>
        scrubURL({
          value,
          queryParamRegex,
          scrubPath: true,
          scrubQuery: false,
        }),
    },
    {
      // https://github.com/open-telemetry/semantic-conventions/blob/4489dba0a898980afcbfad658f47d5f47b98ae63/docs/registry/url/README.md?plain=1#L78
      key: ATTR_URL_QUERY,
      scrub: (value: string) =>
        scrubURL({
          value,
          queryParamRegex,
          scrubPath: false,
          scrubQuery: true,
        }),
    },

    // url.original could contain sensitive information, but it is intentionally not scrubbed, as per the semantic
    // convention:
    // https://github.com/open-telemetry/semantic-conventions/blob/4489dba0a898980afcbfad658f47d5f47b98ae63/docs/registry/url/README.md?plain=1#L73
  ];
};
