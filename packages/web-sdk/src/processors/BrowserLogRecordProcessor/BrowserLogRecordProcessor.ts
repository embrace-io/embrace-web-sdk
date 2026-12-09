import type {
  LogRecordProcessor,
  ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';
import { KEY_BROWSER_URL_FULL } from '../../constants/index.ts';
import type { BrowserLogRecordProcessorArgs } from './types.ts';

/**
 * BrowserLogRecordProcessor sets the browser.url.full attribute on all log
 * records to the URL of the page the log is emitted on.
 */
export class BrowserLogRecordProcessor implements LogRecordProcessor {
  private readonly _urlDocument: URLDocument;
  private readonly _pageManager: PageManagerInternal | undefined;

  public constructor({
    urlDocument = window.document,
    pageManager,
  }: BrowserLogRecordProcessorArgs = {}) {
    this._urlDocument = urlDocument;
    this._pageManager = pageManager;
  }

  // no-op
  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  public onEmit(logRecord: ReadWriteLogRecord): void {
    if (!logRecord.attributes[KEY_BROWSER_URL_FULL]) {
      logRecord.setAttribute(KEY_BROWSER_URL_FULL, this._currentUrl());
    }
  }

  // no-op
  public shutdown(): Promise<void> {
    return Promise.resolve(undefined);
  }

  private _currentUrl(): string {
    return this._pageManager?.getCurrentUrl() ?? this._urlDocument.URL;
  }
}
