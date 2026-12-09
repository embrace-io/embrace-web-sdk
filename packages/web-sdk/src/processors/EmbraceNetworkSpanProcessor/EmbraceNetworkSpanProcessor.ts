import type { AttributeValue } from '@opentelemetry/api';
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import {
  ATTR_ERROR_TYPE,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';
import {
  EMB_TYPES,
  KEY_EMB_IS_EMBRACE_EXPORT,
  KEY_EMB_TYPE,
} from '../../constants/index.ts';
import { isNetworkSpan } from '../../utils/index.ts';
import type { EmbraceNetworkSpanProcessorArgs } from './types.ts';

// The backend keys network error monitors on error.type in a 64-character column.
const MAX_ERROR_TYPE_LENGTH = 64;

/**
 * Sets emb.type on network spans, flags requests to the given exporter
 * endpoints with emb.is_embrace_export, and bounds the length of error.type.
 */
export class EmbraceNetworkSpanProcessor implements SpanProcessor {
  private readonly _embraceExporterEndpoints: ReadonlySet<string>;

  public constructor({
    embraceExporterEndpoints = [],
  }: EmbraceNetworkSpanProcessorArgs = {}) {
    // The fetch/XHR instrumentations record url.full as an href resolved against document.baseURI.
    this._embraceExporterEndpoints = new Set(
      embraceExporterEndpoints.map(normalizeUrl),
    );
  }

  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  // onEnding rather than onStart: a hook can rewrite url.full until the span ends.
  public onEnding(span: Span): void {
    if (isNetworkSpan(span)) {
      span.attributes[KEY_EMB_TYPE] = EMB_TYPES.Network;
      if (this._isExportRequest(span.attributes[ATTR_URL_FULL])) {
        span.attributes[KEY_EMB_IS_EMBRACE_EXPORT] = true;
      }
      const errorType = span.attributes[ATTR_ERROR_TYPE];
      if (
        typeof errorType === 'string' &&
        errorType.length > MAX_ERROR_TYPE_LENGTH
      ) {
        span.attributes[ATTR_ERROR_TYPE] = errorType.slice(
          0,
          MAX_ERROR_TYPE_LENGTH,
        );
      }
    }
  }

  public onStart(this: void): void {
    // do nothing.
  }

  public onEnd(this: void): void {
    // do nothing.
  }

  public shutdown(): Promise<void> {
    return Promise.resolve(undefined);
  }

  private _isExportRequest(url: AttributeValue | undefined): boolean {
    return typeof url === 'string' && this._embraceExporterEndpoints.has(url);
  }
}

const normalizeUrl = (url: string): string => {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    // fetch rejects the same URL at export; keep it rather than throw from init.
    return url;
  }
};
