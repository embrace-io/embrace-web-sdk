import * as chai from 'chai';
import {
  matchesUrl,
  parseUrl,
  serverPortFromUrl,
} from './upstream/utils/url.ts';

const { expect } = chai;

describe('url utils', () => {
  it('matches a URL that equals a string or matches a RegExp', () => {
    const url = 'https://api.example.com/a';
    void expect(matchesUrl(url)).to.be.false;
    void expect(matchesUrl(url, [url])).to.be.true;
    void expect(matchesUrl(url, ['https://api.example.com'])).to.be.false;
    void expect(matchesUrl(url, [/api\.example/])).to.be.true;
  });

  it('resolves a relative URL against the document', () => {
    expect(parseUrl('/a').href).to.equal(new URL('/a', document.baseURI).href);
  });

  it('uses the explicit port, or the default port of http and https', () => {
    expect(serverPortFromUrl(new URL('https://example.com:8443/'))).to.equal(
      8443,
    );
    expect(serverPortFromUrl(new URL('https://example.com/'))).to.equal(443);
    expect(serverPortFromUrl(new URL('http://example.com/'))).to.equal(80);
    void expect(serverPortFromUrl(new URL('ftp://example.com/'))).to.be
      .undefined;
  });
});
