import type {
  LogRecordProcessor,
  ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import { ATTR_URL_FULL } from '@opentelemetry/semantic-conventions';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type {
  URLDocument,
  VisibilityStateDocument,
} from '../../common/index.ts';
import {
  EMB_STATES,
  EMB_TYPES,
  KEY_EMB_IS_FOCUSED,
  KEY_EMB_IS_VISIBLE,
  KEY_EMB_TYPE,
} from '../../constants/index.ts';
import { getVisibilityState } from '../../utils/index.ts';
import type { EmbraceLogRecordProcessorArgs } from './types.ts';

export class EmbraceLogRecordProcessor implements LogRecordProcessor {
  private readonly _urlDocument: URLDocument;
  private readonly _visibilityDocument: VisibilityStateDocument;
  private readonly _pageManager: PageManagerInternal | undefined;

  public constructor({
    urlDocument = window.document,
    visibilityDocument = window.document,
    pageManager,
  }: EmbraceLogRecordProcessorArgs = {}) {
    this._urlDocument = urlDocument;
    this._visibilityDocument = visibilityDocument;
    this._pageManager = pageManager;
  }

  // no-op
  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  public onEmit(logRecord: ReadWriteLogRecord) {
    if (!logRecord.attributes[KEY_EMB_TYPE]) {
      logRecord.setAttribute(KEY_EMB_TYPE, EMB_TYPES.SystemLog);
    }

    if (!logRecord.attributes[ATTR_URL_FULL]) {
      logRecord.setAttribute(
        ATTR_URL_FULL,
        this._pageManager?.getCurrentUrl() ?? this._urlDocument.URL,
      );
    }

    if (logRecord.attributes[KEY_EMB_IS_VISIBLE] === undefined) {
      logRecord.setAttribute(
        KEY_EMB_IS_VISIBLE,
        getVisibilityState(this._visibilityDocument) === EMB_STATES.Foreground,
      );
    }

    if (logRecord.attributes[KEY_EMB_IS_FOCUSED] === undefined) {
      logRecord.setAttribute(
        KEY_EMB_IS_FOCUSED,
        this._visibilityDocument.hasFocus(),
      );
    }
  }

  // no-op
  public shutdown(): Promise<void> {
    return Promise.resolve(undefined);
  }
}
