import * as chai from 'chai';
import { redactUrl } from './redactUrl.ts';

const { expect } = chai;

describe('redactUrl', () => {
  it('redacts credentials', () => {
    expect(redactUrl('https://user:pass@example.com/a')).to.equal(
      'https://REDACTED:REDACTED@example.com/a',
    );
  });

  it('redacts the values of the semantic convention query keys only', () => {
    expect(
      redactUrl(
        'https://example.com/a?X-Goog-Signature=1&token=2&X-Amz-Credential=3&Sig=4',
      ),
    ).to.equal(
      'https://example.com/a?X-Goog-Signature=REDACTED&token=2&X-Amz-Credential=REDACTED&Sig=4',
    );
  });

  it('redacts every key of the list', () => {
    expect(
      redactUrl(
        'https://example.com/a?sig=1&Signature=2&AWSAccessKeyId=3&X-Goog-Signature=4&X-Amz-Signature=5&X-Amz-Credential=6&X-Amz-Security-Token=7',
      ),
    ).to.equal(
      'https://example.com/a?sig=REDACTED&Signature=REDACTED&AWSAccessKeyId=REDACTED&X-Goog-Signature=REDACTED&X-Amz-Signature=REDACTED&X-Amz-Credential=REDACTED&X-Amz-Security-Token=REDACTED',
    );
  });

  it('matches encoded keys and keeps the key as written', () => {
    expect(redactUrl('https://example.com/a?%73ig=1&a=b')).to.equal(
      'https://example.com/a?%73ig=REDACTED&a=b',
    );
  });

  it('redacts a key without a value and a repeated key', () => {
    expect(redactUrl('https://example.com/a?sig&sig=2')).to.equal(
      'https://example.com/a?sig=REDACTED&sig=REDACTED',
    );
  });

  it('keeps the fragment', () => {
    expect(redactUrl('https://example.com/a?sig=1#frag')).to.equal(
      'https://example.com/a?sig=REDACTED#frag',
    );
  });

  it('returns a URL with nothing to redact exactly as given', () => {
    const url = 'https://example.com/a?b=%zz&c=d#e';
    expect(redactUrl(url)).to.equal(url);
  });

  it('returns a relative or invalid URL as given', () => {
    expect(redactUrl('/a?sig=1')).to.equal('/a?sig=1');
    expect(redactUrl('not a url')).to.equal('not a url');
  });
});
