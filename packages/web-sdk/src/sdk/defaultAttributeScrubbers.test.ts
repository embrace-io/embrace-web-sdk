import * as chai from 'chai';
import { getDefaultAttributeScrubbers } from './defaultAttributeScrubbers.ts';

const { expect } = chai;

describe('getDefaultAttributeScrubbers', () => {
  const tests: {
    name: string;
    key: string;
    value: string;
    additionalSensitiveQueryTokens?: string[];
    expected: string;
  }[] = [
    {
      name: 'scrub credentials from path',
      key: 'url.path',
      value: 'https://username:password@www.example.com/some/other/path',
      expected: 'https://REDACTED:REDACTED@www.example.com/some/other/path',
    },
    {
      name: 'scrub credentials from full url',
      key: 'url.full',
      value: 'https://username:password@www.example.com/some/other/path',
      expected: 'https://REDACTED:REDACTED@www.example.com/some/other/path',
    },
    {
      name: 'scrub sensitive params from query string',
      key: 'url.query',
      value: '?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
      expected: '?foo=bar&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
    },
    {
      name: 'scrub the X-Amz presigned URL values from query string',
      key: 'url.full',
      value:
        'https://bucket.s3.amazonaws.com/f?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20260101&X-Amz-Security-Token=tok&X-Amz-Signature=abc123',
      expected:
        'https://bucket.s3.amazonaws.com/f?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=REDACTED&X-Amz-Security-Token=REDACTED&X-Amz-Signature=REDACTED',
    },
    {
      name: 'scrub X-Goog-Signature from query string',
      key: 'url.query',
      value: '?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=abc123',
      expected: '?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Signature=REDACTED',
    },
    {
      name: 'scrub sensitive params from query string, single param',
      key: 'url.query',
      value: 'token=abcde',
      expected: 'token=REDACTED',
    },
    {
      name: 'scrub sensitive query string params from full url',
      key: 'url.full',
      value:
        'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
      expected:
        'https://example.com/some/path/?foo=bar&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
    },
    {
      name: 'scrub additional sensitive query string params from full url',
      key: 'url.full',
      additionalSensitiveQueryTokens: ['foo'],
      value:
        'https://example.com/some/path/?foo=bar&pw=my-pass&foopw=safe&AWSAccessKeyId=mykey',
      expected:
        'https://example.com/some/path/?foo=REDACTED&pw=REDACTED&foopw=safe&AWSAccessKeyId=REDACTED',
    },
    {
      name: 'leave a url with no sensitive values alone',
      key: 'url.full',
      value: 'https://example.com/some/path/?foo=bar&foopw=safe&something=baz',
      expected:
        'https://example.com/some/path/?foo=bar&foopw=safe&something=baz',
    },
    {
      name: 'scrub an additional param whose name holds bracket characters',
      key: 'url.full',
      additionalSensitiveQueryTokens: ['user[password]'],
      value: 'https://www.example.com/login?user[password]=hunter2&keep=1',
      expected: 'https://www.example.com/login?user[password]=REDACTED&keep=1',
    },
    {
      name: 'match an additional param name literally, not as a pattern',
      key: 'url.query',
      additionalSensitiveQueryTokens: ['api.key'],
      value: '?apiXkey=public&api.key=secret',
      expected: '?apiXkey=public&api.key=REDACTED',
    },
    {
      name: 'scrub an additional param whose name is not a valid pattern',
      key: 'url.query',
      additionalSensitiveQueryTokens: ['c++'],
      value: '?c++=secret&keep=1',
      expected: '?c++=REDACTED&keep=1',
    },
    {
      name: 'scrub OAuth and API key params',
      key: 'url.full',
      value:
        'https://example.com/cb?access_token=a&id_token=b&refresh_token=c&code=d&api_key=e&state=f',
      expected:
        'https://example.com/cb?access_token=REDACTED&id_token=REDACTED&refresh_token=REDACTED&code=REDACTED&api_key=REDACTED&state=f',
    },
    {
      name: 'scrub sensitive params whatever their case',
      key: 'url.query',
      additionalSensitiveQueryTokens: ['secret'],
      value: '?Token=a&PASSWORD=b&Code=c&SECRET=d&keep=1',
      expected:
        '?Token=REDACTED&PASSWORD=REDACTED&Code=REDACTED&SECRET=REDACTED&keep=1',
    },
    {
      name: 'scrub any param whose name ends in token',
      key: 'url.query',
      value: '?csrfToken=a&session-token=b&tokenizer=keep',
      expected: '?csrfToken=REDACTED&session-token=REDACTED&tokenizer=keep',
    },
    {
      name: 'not treat a path segment ending in token as a param name',
      key: 'url.full',
      value: 'https://example.com/token=a/page?keep=1',
      expected: 'https://example.com/token=a/page?keep=1',
    },
    {
      name: 'scrub sensitive params in the fragment',
      key: 'url.full',
      value:
        'https://example.com/cb#access_token=a&token_type=bearer&expires_in=3600',
      expected:
        'https://example.com/cb#access_token=REDACTED&token_type=bearer&expires_in=3600',
    },
    {
      name: 'keep the fragment after a scrubbed query param',
      key: 'url.full',
      value: 'https://example.com/page?token=a#section',
      expected: 'https://example.com/page?token=REDACTED#section',
    },
    {
      name: 'scrub sensitive params in a hash route query',
      key: 'url.full',
      value: 'https://example.com/#/login?code=a&next=home',
      expected: 'https://example.com/#/login?code=REDACTED&next=home',
    },
    {
      name: 'scrub credentials from a url with no path',
      key: 'url.full',
      value: 'https://username:password@www.example.com?foo=bar',
      expected: 'https://REDACTED:REDACTED@www.example.com?foo=bar',
    },
    {
      name: 'leave a port and an @ in the path alone',
      key: 'browser.url.full',
      value: 'https://example.com:8443/@jane/posts',
      expected: 'https://example.com:8443/@jane/posts',
    },
    {
      name: 'leave a port and an @ in the query alone',
      key: 'browser.url.full',
      value: 'http://localhost:4847/page?email=me@example.com&next=/home',
      expected: 'http://localhost:4847/page?email=me@example.com&next=/home',
    },
    {
      name: 'scrub credentials and sensitive params from the page url',
      key: 'browser.url.full',
      value:
        'https://username:password@www.example.com/page/?foo=bar&token=abcde',
      expected:
        'https://REDACTED:REDACTED@www.example.com/page/?foo=bar&token=REDACTED',
    },
    {
      name: 'scrub credentials and sensitive params from an element timing url',
      key: 'emb.element_timing.url',
      value:
        'https://username:password@bucket.s3.amazonaws.com/avatar.png?X-Amz-Signature=abc123&size=10',
      expected:
        'https://REDACTED:REDACTED@bucket.s3.amazonaws.com/avatar.png?X-Amz-Signature=REDACTED&size=10',
    },
  ];

  tests.forEach((test) => {
    it(test.name, () => {
      const scrubbers = getDefaultAttributeScrubbers(
        test.additionalSensitiveQueryTokens,
      );
      const scrubber = scrubbers.find((scrubber) => scrubber.key === test.key);
      void expect(scrubber).not.to.be.undefined;
      expect(scrubber?.scrub(test.value)).to.be.equal(test.expected);
    });
  });
});
