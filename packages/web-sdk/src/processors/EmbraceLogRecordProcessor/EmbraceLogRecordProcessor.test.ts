import type { Logger } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import * as chai from 'chai';
import { setupTestLogExporter } from '../../../tests/utils/index.ts';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type {
  URLDocument,
  VisibilityStateDocument,
} from '../../common/index.ts';
import { EmbraceLogRecordProcessor } from './EmbraceLogRecordProcessor.ts';

const { expect } = chai;
const urlDocument: URLDocument = {
  URL: 'https://example.com',
};
const visibilityDocument: VisibilityStateDocument = {
  visibilityState: 'visible',
  hasFocus: () => true,
};

describe('EmbraceLogRecordProcessor', () => {
  let memoryExporter: InMemoryLogRecordExporter;
  let logger: Logger;

  before(() => {
    memoryExporter = setupTestLogExporter([
      new EmbraceLogRecordProcessor({ urlDocument, visibilityDocument }),
    ]);
    logger = logs.getLogger('test-logger');
  });

  afterEach(() => {
    memoryExporter.reset();
  });

  it('should attach the proper emb.type to emitted logs', () => {
    logger.emit({
      body: 'some log',
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();

    expect(finishedLogs).to.have.lengthOf(1);

    const log = finishedLogs[0];

    expect(log.attributes['emb.type']).to.be.equal('sys.log');
    expect(log.attributes['url.full']).to.be.equal(urlDocument.URL);
  });

  it('should not override an existing url.full attribute', () => {
    logger.emit({
      body: 'some log',
      attributes: { 'url.full': 'https://existing.com/path' },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);

    expect(finishedLogs[0].attributes['url.full']).to.equal(
      'https://existing.com/path',
    );
  });

  it('should attach emb.is_visible and emb.is_focused to emitted logs', () => {
    logger.emit({ body: 'some log' });

    const [log] = memoryExporter.getFinishedLogRecords();
    expect(log.attributes).to.include({
      'emb.is_visible': true,
      'emb.is_focused': true,
    });
  });

  it('should stamp emb.is_visible and emb.is_focused false in a hidden, unfocused tab', () => {
    const exporter = new InMemoryLogRecordExporter();
    new LoggerProvider({
      processors: [
        new EmbraceLogRecordProcessor({
          urlDocument,
          visibilityDocument: {
            visibilityState: 'hidden',
            hasFocus: () => false,
          },
        }),
        new SimpleLogRecordProcessor({ exporter }),
      ],
    })
      .getLogger('test-logger')
      .emit({ body: 'some log' });

    const [log] = exporter.getFinishedLogRecords();
    expect(log.attributes).to.include({
      'emb.is_visible': false,
      'emb.is_focused': false,
    });
  });

  it('should not override existing emb.is_visible and emb.is_focused attributes', () => {
    logger.emit({
      body: 'some log',
      attributes: { 'emb.is_visible': false, 'emb.is_focused': false },
    });

    const [log] = memoryExporter.getFinishedLogRecords();
    expect(log.attributes).to.include({
      'emb.is_visible': false,
      'emb.is_focused': false,
    });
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
          new EmbraceLogRecordProcessor({
            urlDocument,
            visibilityDocument,
            pageManager,
          }),
          new SimpleLogRecordProcessor({ exporter: pageManagerExporter }),
        ],
      }).getLogger('test-logger');
    });

    const emittedUrl = () =>
      pageManagerExporter.getFinishedLogRecords()[0].attributes['url.full'];

    it("should use the page manager's URL over document.URL for url.full", () => {
      pageManagerLogger.emit({ body: 'some log' });

      expect(emittedUrl()).to.equal('https://example.com/home?ref=ad#top');
    });

    it('should fall back to document.URL when the page manager has no URL', () => {
      pageManagerUrl = null;
      pageManagerLogger.emit({ body: 'some log' });

      expect(emittedUrl()).to.equal('https://example.com');
    });
  });
});
