import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';
import { KEY_BROWSER_URL_FULL } from '../../constants/index.ts';
import type { BrowserSpanProcessorArgs } from './types.ts';

/**
 * BrowserSpanProcessor sets the browser.url.full attribute on all spans to
 * the URL of the page the span ends on.
 */
export class BrowserSpanProcessor implements SpanProcessor {
  private readonly _urlDocument: URLDocument;
  private readonly _pageManager: PageManagerInternal | undefined;

  public constructor({
    urlDocument = window.document,
    pageManager,
  }: BrowserSpanProcessorArgs = {}) {
    this._urlDocument = urlDocument;
    this._pageManager = pageManager;
  }

  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  public onEnding(span: Span): void {
    if (!span.attributes[KEY_BROWSER_URL_FULL]) {
      span.attributes[KEY_BROWSER_URL_FULL] = this._currentUrl();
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

  private _currentUrl(): string {
    return this._pageManager?.getCurrentUrl() ?? this._urlDocument.URL;
  }
}
