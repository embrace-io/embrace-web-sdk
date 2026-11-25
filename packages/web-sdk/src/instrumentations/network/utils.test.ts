import * as chai from 'chai';
import { redactUrl, toUrlList } from './utils.ts';

const { expect } = chai;

describe('network utils', () => {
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

    it('matches encoded keys', () => {
      expect(redactUrl('https://example.com/a?%73ig=1')).to.equal(
        'https://example.com/a?%73ig=REDACTED',
      );
    });

    it('returns a URL with nothing to redact, or an invalid one, unchanged', () => {
      expect(redactUrl('https://example.com/a?b=%zz#c')).to.equal(
        'https://example.com/a?b=%zz#c',
      );
      expect(redactUrl('not a url')).to.equal('not a url');
    });
  });

  describe('toUrlList', () => {
    it('wraps a single string or RegExp, and keeps a list or undefined', () => {
      expect(toUrlList('https://a.example')).to.deep.equal([
        'https://a.example',
      ]);
      expect(toUrlList(/a\.example/)).to.deep.equal([/a\.example/]);
      expect(toUrlList(['x', /y/])).to.deep.equal(['x', /y/]);
      void expect(toUrlList(undefined)).to.be.undefined;
    });
  });
});
