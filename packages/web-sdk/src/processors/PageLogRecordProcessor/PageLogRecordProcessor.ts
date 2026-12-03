import type { LogRecordProcessor, SdkLogRecord } from '@opentelemetry/sdk-logs';
import type { PageManager } from '../../api-page/index.ts';
import {
  KEY_APP_SURFACE_LABEL,
  KEY_EMB_PAGE_ID,
  KEY_EMB_PAGE_PATH,
} from '../../constants/index.ts';
import type { PageLogRecordProcessorArgs } from './types.ts';

export class PageLogRecordProcessor implements LogRecordProcessor {
  private readonly _pageManager: PageManager;

  public constructor({ pageManager }: PageLogRecordProcessorArgs) {
    this._pageManager = pageManager;
  }

  // no-op
  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  public onEmit(logRecord: SdkLogRecord): void {
    // A record with a page id was attributed when captured (web vitals), possibly
    // to an earlier page than the current one.
    if (logRecord.attributes[KEY_EMB_PAGE_ID]) {
      return;
    }

    const currentRoute = this._pageManager.getCurrentRoute();

    if (currentRoute) {
      if (currentRoute.path && !logRecord.attributes[KEY_EMB_PAGE_PATH]) {
        logRecord.setAttribute(KEY_EMB_PAGE_PATH, currentRoute.path);
      }

      logRecord.setAttribute(
        KEY_EMB_PAGE_ID,
        this._pageManager.getCurrentPageId(),
      );
    }

    const appSurfaceLabel = this._pageManager.getPageLabel();
    if (appSurfaceLabel && !logRecord.attributes[KEY_APP_SURFACE_LABEL]) {
      logRecord.setAttribute(KEY_APP_SURFACE_LABEL, appSurfaceLabel);
    }
  }

  // no-op
  public shutdown(): Promise<void> {
    return Promise.resolve(undefined);
  }
}
