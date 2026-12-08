import type { Logger } from '@opentelemetry/api-logs';
import { logs } from '@opentelemetry/api-logs';
import type { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import * as chai from 'chai';
import { setupTestLogExporter } from '../../../tests/utils/index.ts';
import type { PageManager, Route } from '../../api-page/index.ts';
import {
  KEY_APP_SURFACE_LABEL,
  KEY_EMB_PAGE_ID,
  KEY_EMB_PAGE_PATH,
} from '../../constants/index.ts';
import { EmbracePageManager } from '../../managers/index.ts';
import { PageLogRecordProcessor } from './PageLogRecordProcessor.ts';

const { expect } = chai;

describe('PageLogRecordProcessor', () => {
  let memoryExporter: InMemoryLogRecordExporter;
  let pageManager: PageManager;
  let logger: Logger;

  const mockRoute: Route = {
    path: '/products/:id',
    url: '/products/123',
  };

  before(() => {
    pageManager = new EmbracePageManager();
    memoryExporter = setupTestLogExporter([
      new PageLogRecordProcessor({
        pageManager,
      }),
    ]);
    logger = logs.getLogger('test-logger');
  });

  afterEach(() => {
    memoryExporter.reset();
  });

  it('should attach route when emitted a log', () => {
    pageManager.setCurrentRoute(mockRoute);

    logger.emit({
      body: 'some log',
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes[KEY_EMB_PAGE_ID]).to.equal(
      pageManager.getCurrentPageId(),
    );
    expect(log.attributes[KEY_EMB_PAGE_PATH]).to.equal('/products/:id');
    void expect(log.attributes[KEY_APP_SURFACE_LABEL]).to.be.undefined;
  });

  it('should attach custom label when available', () => {
    pageManager.setCurrentRoute(mockRoute);
    pageManager.setPageLabel('CustomLabel');

    logger.emit({
      body: 'some log',
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    const log = finishedLogs[finishedLogs.length - 1];

    expect(log.attributes[KEY_APP_SURFACE_LABEL]).to.equal('CustomLabel');
  });

  it('should not override page attributes', () => {
    pageManager.setCurrentRoute(mockRoute);

    logger.emit({
      body: 'some log',
      attributes: {
        [KEY_EMB_PAGE_ID]: 'custom-page-id',
        [KEY_EMB_PAGE_PATH]: '/custom/path',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes[KEY_EMB_PAGE_ID]).to.equal('custom-page-id');
    expect(log.attributes[KEY_EMB_PAGE_PATH]).to.equal('/custom/path');
  });

  it('should leave every page attribute alone when the record carries its own page id', () => {
    pageManager.setCurrentRoute(mockRoute);
    pageManager.setPageLabel('CurrentLabel');

    logger.emit({
      body: 'some log',
      attributes: { 'app.surface.id': 'attributed-page-id' },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes['app.surface.id']).to.equal('attributed-page-id');
    void expect(log.attributes['app.surface.name']).to.be.undefined;
    void expect(log.attributes['app.surface.label']).to.be.undefined;
  });

  it('should replace a surface name the record has without a page id with the current page', () => {
    pageManager.setCurrentRoute(mockRoute);

    logger.emit({
      body: 'some log',
      attributes: { 'app.surface.name': '/custom/path' },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes['app.surface.name']).to.equal('/products/:id');
    expect(log.attributes['app.surface.id']).to.equal(
      pageManager.getCurrentPageId(),
    );
  });

  it('should not override surface label attribute', () => {
    pageManager.setCurrentRoute(mockRoute);
    pageManager.setPageLabel('DefaultLabel');

    logger.emit({
      body: 'some log',
      attributes: {
        [KEY_APP_SURFACE_LABEL]: 'ExistingLabel',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    const log = finishedLogs[finishedLogs.length - 1];

    expect(log.attributes[KEY_APP_SURFACE_LABEL]).to.equal('ExistingLabel');
  });

  it('should not attach surface name and id when route is null', () => {
    pageManager.clearCurrentRoute();

    logger.emit({
      body: 'some log',
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    void expect(log.attributes[KEY_EMB_PAGE_ID]).to.be.undefined;
    void expect(log.attributes[KEY_EMB_PAGE_PATH]).to.be.undefined;
  });

  it('should attach page id but not surface name when the route has no path yet', () => {
    pageManager.setCurrentRoute({ url: '/products/123' });

    logger.emit({
      body: 'some log',
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.attributes[KEY_EMB_PAGE_ID]).to.equal(
      pageManager.getCurrentPageId(),
    );
    void expect(log.attributes[KEY_EMB_PAGE_PATH]).to.be.undefined;
  });

  it('should make sure forceFlush no-op does not fail', () => {
    const processor = new PageLogRecordProcessor({
      pageManager: new EmbracePageManager(),
    });

    expect(async () => {
      await processor.forceFlush();
    }).to.not.throw();
  });

  it('should make sure shutdown no-op does not fail', () => {
    const processor = new PageLogRecordProcessor({
      pageManager: new EmbracePageManager(),
    });

    expect(async () => {
      await processor.shutdown();
    }).to.not.throw();
  });
});
