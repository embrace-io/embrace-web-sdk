import type { Tracer } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import { setupTestTraceExporter } from '../../../tests/utils/index.ts';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';
import { KEY_BROWSER_URL_FULL } from '../../constants/index.ts';
import { BrowserSpanProcessor } from './BrowserSpanProcessor.ts';

const { expect } = chai;

const urlDocument: URLDocument = {
  URL: 'https://example.com/products/123',
};

describe('BrowserSpanProcessor', () => {
  let memoryExporter: InMemorySpanExporter;
  let tracer: Tracer;

  before(() => {
    memoryExporter = setupTestTraceExporter([
      new BrowserSpanProcessor({ urlDocument }),
    ]);
    tracer = trace.getTracer('test-tracer');
  });

  afterEach(() => {
    memoryExporter.reset();
    urlDocument.URL = 'https://example.com/products/123';
  });

  it('should attach browser.url.full when span ends', () => {
    const span = tracer.startSpan('test-span');
    span.end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const readableSpan = finishedSpans[0];

    expect(readableSpan.attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://example.com/products/123',
    );
  });

  it('should reflect the url at span end time', () => {
    const span = tracer.startSpan('test-span');
    urlDocument.URL = 'https://example.com/page-2';
    span.end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const readableSpan = finishedSpans[0];

    expect(readableSpan.attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://example.com/page-2',
    );
  });

  it('should not override an existing browser.url.full attribute', () => {
    const span = tracer.startSpan('test-span');
    span.setAttribute(KEY_BROWSER_URL_FULL, 'https://existing.com/path');
    span.end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);

    expect(finishedSpans[0].attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://existing.com/path',
    );
  });

  it('should make sure forceFlush no-op does not fail', () => {
    const processor = new BrowserSpanProcessor({ urlDocument });

    expect(async () => {
      await processor.forceFlush();
    }).to.not.throw();
  });

  it('should make sure shutdown no-op does not fail', () => {
    const processor = new BrowserSpanProcessor({ urlDocument });

    expect(async () => {
      await processor.shutdown();
    }).to.not.throw();
  });

  describe('with a page manager', () => {
    let pageManagerUrl: string | null;
    let pageManagerExporter: InMemorySpanExporter;
    let pageManagerTracer: Tracer;

    beforeEach(() => {
      pageManagerUrl = 'https://example.com/home?ref=ad#top';
      const pageManager = {
        getCurrentUrl: () => pageManagerUrl,
      } as unknown as PageManagerInternal;
      pageManagerExporter = new InMemorySpanExporter();
      pageManagerTracer = new TracerProvider({
        spanProcessors: [
          new BrowserSpanProcessor({ urlDocument, pageManager }),
          new SimpleSpanProcessor({ exporter: pageManagerExporter }),
        ],
      }).getTracer('test-tracer');
    });

    const endedUrl = () =>
      pageManagerExporter.getFinishedSpans()[0].attributes[
        KEY_BROWSER_URL_FULL
      ];

    it("should use the page manager's URL over document.URL", () => {
      pageManagerTracer.startSpan('test-span').end();

      expect(endedUrl()).to.equal('https://example.com/home?ref=ad#top');
    });

    it('should fall back to document.URL when the page manager has no URL', () => {
      pageManagerUrl = null;
      pageManagerTracer.startSpan('test-span').end();

      expect(endedUrl()).to.equal('https://example.com/products/123');
    });

    it('should not override an existing browser.url.full attribute', () => {
      pageManagerTracer
        .startSpan('test-span', {
          attributes: { [KEY_BROWSER_URL_FULL]: 'https://existing.com/path' },
        })
        .end();

      expect(endedUrl()).to.equal('https://existing.com/path');
    });
  });
});
