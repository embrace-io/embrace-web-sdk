import * as chai from 'chai';
import {
  getFetchBodyLength,
  getXHRBodyLength,
  normalizeHttpRequestMethod,
} from './upstream/utils/request.ts';

const { expect } = chai;

describe('request utils', () => {
  describe('getFetchBodyLength', () => {
    it('measures a body passed in init', async () => {
      expect(
        await getFetchBodyLength('https://example.com', { body: 'héllo' }),
      ).to.equal(6);
      void expect(await getFetchBodyLength('https://example.com')).to.be
        .undefined;
    });

    it('measures a stream body and replaces it with one that still has the bytes', async () => {
      const init: RequestInit = {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.enqueue(new Uint8Array([4]));
            controller.close();
          },
        }),
      };
      const original = init.body;

      const length = getFetchBodyLength(new URL('https://example.com'), init);

      void expect(init.body).not.to.equal(original);
      const replaced = await new Response(init.body).arrayBuffer();
      expect(replaced.byteLength).to.equal(4);
      expect(await length).to.equal(4);
    });

    it('measures the body of a Request without consuming it', async () => {
      const request = new Request('https://example.com', {
        method: 'POST',
        body: 'abc',
      });

      expect(await getFetchBodyLength(request)).to.equal(3);
      expect(await request.text()).to.equal('abc');
    });

    it('rejects, rather than throws, for a Request whose body was used', async () => {
      const request = new Request('https://example.com', {
        method: 'POST',
        body: 'abc',
      });
      await request.text();

      const result = await getFetchBodyLength(request).then(
        () => 'resolved',
        (error: unknown) => error,
      );

      expect(result).to.be.instanceOf(TypeError);
    });
  });

  describe('getXHRBodyLength', () => {
    it('measures each body type', () => {
      expect(getXHRBodyLength('héllo')).to.equal(6);
      expect(getXHRBodyLength(new Blob(['abc']))).to.equal(3);
      expect(getXHRBodyLength(new URLSearchParams({ a: 'b c' }))).to.equal(5);
      expect(getXHRBodyLength(new Uint8Array(4))).to.equal(4);
      const body = document.implementation.createHTMLDocument('t');
      expect(getXHRBodyLength(body)).to.equal(
        new XMLSerializer().serializeToString(body).length,
      );
    });
  });

  describe('normalizeHttpRequestMethod', () => {
    it('upper-cases a known method and maps others to _OTHER', () => {
      expect(normalizeHttpRequestMethod('post')).to.equal('POST');
      expect(normalizeHttpRequestMethod('QUERY')).to.equal('QUERY');
      expect(normalizeHttpRequestMethod('Custom')).to.equal('_OTHER');
      expect(normalizeHttpRequestMethod('constructor')).to.equal('_OTHER');
    });
  });
});
