import type { Logger } from '@opentelemetry/api-logs';
import { logs } from '@opentelemetry/api-logs';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import * as chai from 'chai';
import { setupTestLogExporter } from '../../../tests/utils/index.ts';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';
import { KEY_BROWSER_URL_FULL } from '../../constants/index.ts';
import { BrowserLogRecordProcessor } from './BrowserLogRecordProcessor.ts';

const { expect } = chai;

const urlDocument: URLDocument = {
  URL: 'https://example.com/products/123',
};

describe('BrowserLogRecordProcessor', () => {
  let memoryExporter: InMemoryLogRecordExporter;
  let logger: Logger;

  before(() => {
    memoryExporter = setupTestLogExporter([
      new BrowserLogRecordProcessor({ urlDocument }),
    ]);
    logger = logs.getLogger('test-logger');
  });

  afterEach(() => {
    memoryExporter.reset();
    urlDocument.URL = 'https://example.com/products/123';
  });

  it('should attach browser.url.full when a log is emitted', () => {
    logger.emit({ body: 'some log' });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://example.com/products/123',
    );
  });

  it('should reflect the current url at emit time', () => {
    urlDocument.URL = 'https://example.com/page-2';
    logger.emit({ body: 'some log' });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://example.com/page-2',
    );
  });

  it('should not override an existing browser.url.full attribute', () => {
    logger.emit({
      body: 'some log',
      attributes: { [KEY_BROWSER_URL_FULL]: 'https://existing.com/path' },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);

    expect(finishedLogs[0].attributes[KEY_BROWSER_URL_FULL]).to.equal(
      'https://existing.com/path',
    );
  });

  it('should make sure forceFlush no-op does not fail', () => {
    const processor = new BrowserLogRecordProcessor({ urlDocument });

    expect(async () => {
      await processor.forceFlush();
    }).to.not.throw();
  });

  it('should make sure shutdown no-op does not fail', () => {
    const processor = new BrowserLogRecordProcessor({ urlDocument });

    expect(async () => {
      await processor.shutdown();
    }).to.not.throw();
  });

  describe('with a page manager', () => {
    let pageManagerUrl: string | null;
    let pageManagerExporter: InMemoryLogRecordExporter;
    let pageManagerLogger: Logger;

    beforeEach(() => {
      pageManagerUrl = 'https://example.com/home?ref=ad#top';
      const pageManager = {
        getCurrentUrl: () => pageManagerUrl,
      } as unknown as PageManagerInternal;
      pageManagerExporter = new InMemoryLogRecordExporter();
      pageManagerLogger = new LoggerProvider({
        processors: [
          new BrowserLogRecordProcessor({ urlDocument, pageManager }),
          new SimpleLogRecordProcessor({ exporter: pageManagerExporter }),
        ],
      }).getLogger('test-logger');
    });

    const emittedUrl = () =>
      pageManagerExporter.getFinishedLogRecords()[0].attributes[
        KEY_BROWSER_URL_FULL
      ];

    it("should use the page manager's URL over document.URL", () => {
      pageManagerLogger.emit({ body: 'some log' });

      expect(emittedUrl()).to.equal('https://example.com/home?ref=ad#top');
    });

    it('should fall back to document.URL when the page manager has no URL', () => {
      pageManagerUrl = null;
      pageManagerLogger.emit({ body: 'some log' });

      expect(emittedUrl()).to.equal('https://example.com/products/123');
    });

    it('should not override an existing browser.url.full attribute', () => {
      pageManagerLogger.emit({
        body: 'some log',
        attributes: { [KEY_BROWSER_URL_FULL]: 'https://existing.com/path' },
      });

      expect(emittedUrl()).to.equal('https://existing.com/path');
    });
  });
});
