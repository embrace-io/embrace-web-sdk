/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Copied from OpenTelemetry Browser
 * https://github.com/open-telemetry/opentelemetry-browser/blob/60fbd296ea3db6261c823abfd4a6673c971c3c2e/packages/instrumentation/src/xhr/instrumentation.ts
 * It differs so that the SDK can extend it: the config is a required
 * parameter whose type is a type parameter, the scope name and version are
 * constructor parameters, _xhrSpanMap, _patchOpen, _createSpan and
 * _applyAttributesAfterSend are protected, _createSpan takes a start time and
 * a parent context, the class is abstract with _endSpan and _addHeaders left
 * to the subclass, XhrRecord has no start time, XhrOpenFunction, XhrEventName
 * and XhrRecord are exported, it does not trace a `send` of a request in
 * flight (https://github.com/open-telemetry/opentelemetry-browser/pull/603),
 * and it registers no network contexts, which nothing in the SDK reads.
 */

import type { Attributes, Context, Span, TimeInput } from '@opentelemetry/api';
import { context, SpanKind, trace } from '@opentelemetry/api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';
import { isTracingSuppressed } from '../utils/isTracingSuppressed.ts';
import {
  getXHRBodyLength,
  normalizeHttpRequestMethod,
} from '../utils/request.ts';
import { matchesUrl, parseUrl, serverPortFromUrl } from '../utils/url.ts';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from './semconv.ts';
import type { XhrInstrumentationConfig } from './types.ts';

export type XhrOpenFunction = typeof XMLHttpRequest.prototype.open;
type XhrSendFunction = typeof XMLHttpRequest.prototype.send;
export type XhrEventName = 'abort' | 'timeout' | 'error' | 'load';
export type XhrRecord = {
  method: string;
  url: URL;
  span?: Span;
  listeners?: Record<XhrEventName, (...args: unknown[]) => unknown>;
};

export abstract class XhrInstrumentation<
  ConfigType extends XhrInstrumentationConfig = XhrInstrumentationConfig,
> extends InstrumentationBase<ConfigType> {
  // To keep references to span/xhr tuples across XHR events and stores
  // init data like URL and method
  protected _xhrSpanMap: WeakMap<XMLHttpRequest, XhrRecord> = new WeakMap();

  constructor(
    config: ConfigType,
    instrumentationName = '@opentelemetry/browser-instrumentation/xhr',
    instrumentationVersion = '0.12.1',
  ) {
    super(instrumentationName, instrumentationVersion, config);
  }

  protected override _init(): void {
    // `_wrap` throws if a third-party script has locked the target methods via
    // Object.defineProperty(XMLHttpRequest.prototype, 'open', { configurable: false, ... }).
    try {
      this._wrap(XMLHttpRequest.prototype, 'open', this._patchOpen());
    } catch (err) {
      throw new Error(
        `Failed to patch XMLHttpRequest.prototype.open: ${this._toError(err).message}`,
        { cause: err },
      );
    }

    try {
      this._wrap(XMLHttpRequest.prototype, 'send', this._patchSend());
    } catch (err) {
      throw new Error(
        `Failed to patch XMLHttpRequest.prototype.send: ${this._toError(err).message}. The open patch stays in place and passes calls through.`,
        { cause: err },
      );
    }
  }

  /**
   * Patches the "open" method of XmlHttpRequest
   */
  protected _patchOpen(): (original: XhrOpenFunction) => XhrOpenFunction {
    return (original) => {
      const instrumentation = this;

      return function patchedOpen(
        this: XMLHttpRequest,
        ...args: Parameters<XhrOpenFunction>
      ): ReturnType<XhrOpenFunction> {
        if (!instrumentation.isEnabled()) {
          return original.apply(this, args);
        }
        try {
          const method = args[0];
          const urlArgument =
            typeof args[1] === 'string' ? args[1] : args[1].toString();
          const url = parseUrl(urlArgument);
          const shouldIgnoreUrl = matchesUrl(
            url.href,
            instrumentation._config.ignoreUrls,
          );
          if (shouldIgnoreUrl) {
            return original.apply(this, args);
          }
          instrumentation._xhrSpanMap.set(this, { method, url });
        } catch (e: unknown) {
          instrumentation._diag.error(
            'Failed to instrument XmlHttpRequest.open',
            e,
          );
        }
        return original.apply(this, args);
      } as XhrOpenFunction;
    };
  }

  /**
   * Patches the "send" method of XmlHttpRequest
   */
  private _patchSend(): (original: XhrSendFunction) => XhrSendFunction {
    return (original) => {
      const instrumentation = this;

      return function patchedSend(
        this: XMLHttpRequest,
        ...args: Parameters<XhrSendFunction>
      ): ReturnType<XhrSendFunction> {
        // Exporters suppress tracing around their own requests. Pass those
        // through untouched, so hooks and propagators never see them. Checked
        // in `send`, not `open`, because `send` starts the request.
        if (
          !instrumentation.isEnabled() ||
          isTracingSuppressed(context.active())
        ) {
          return original.apply(this, args);
        }

        // Instrument the method if the XHR was previously picked in `open`
        const xhrRecord = instrumentation._xhrSpanMap.get(this);
        // A record with a span is in flight: the browser throws an
        // InvalidStateError for this `send`, which must not replace that span.
        // https://xhr.spec.whatwg.org/#the-send()-method
        if (xhrRecord && !xhrRecord.span) {
          try {
            const { method, url } = xhrRecord;
            const span = instrumentation._createSpan(url, method);
            xhrRecord.span = span;

            if (instrumentation._config.measureRequestSize && args?.[0]) {
              const bodyLength = getXHRBodyLength(args[0]);
              if (bodyLength) {
                span.setAttribute(ATTR_HTTP_REQUEST_BODY_SIZE, bodyLength);
              }
            }

            const onAbort = () => instrumentation._endSpan(this, 'abort');
            const onError = () => instrumentation._endSpan(this, 'error');
            const onTimeout = () => instrumentation._endSpan(this, 'timeout');
            const onLoad = () => instrumentation._endSpan(this, 'load');
            xhrRecord.listeners = {
              abort: onAbort,
              error: onError,
              timeout: onTimeout,
              load: onLoad,
            };

            const xhrContext = trace.setSpan(context.active(), span);
            context.with(xhrContext, () => {
              this.addEventListener('abort', onAbort);
              this.addEventListener('error', onError);
              this.addEventListener('timeout', onTimeout);
              this.addEventListener('load', onLoad);
              instrumentation._callRequestHook(span, this);
              instrumentation._addHeaders(this, url, xhrContext);
            });
          } catch (e: unknown) {
            // failed to instrument request, remove span
            instrumentation._diag.error(
              'Failed to instrument XMLHttpRequest.send',
              e,
            );
            instrumentation._xhrSpanMap.delete(this);
          }
        }
        return original.apply(this, args);
      } as XhrSendFunction;
    };
  }

  /**
   * Creates a new span when method "send" is called
   */
  protected _createSpan(
    url: URL,
    method: string,
    startTime?: TimeInput,
    parentContext?: Context,
  ): Span {
    const origMethod = method;
    const normMethod = normalizeHttpRequestMethod(method);
    const attributes = {} as Attributes;
    const { sanitizeUrl } = this._config;

    attributes[ATTR_HTTP_REQUEST_METHOD] = normMethod;
    if (normMethod !== origMethod) {
      attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = origMethod;
    }
    attributes[ATTR_URL_FULL] = sanitizeUrl ? sanitizeUrl(url.href) : url.href;
    attributes[ATTR_SERVER_ADDRESS] = url.hostname;
    const serverPort = serverPortFromUrl(url);
    if (serverPort) {
      attributes[ATTR_SERVER_PORT] = serverPort;
    }

    return this.tracer.startSpan(
      normMethod,
      { kind: SpanKind.CLIENT, attributes, startTime },
      parentContext,
    );
  }

  protected abstract _endSpan(
    xhr: XMLHttpRequest,
    eventName: XhrEventName,
  ): void;

  /**
   * Runs the user provided `applyCustomAttributesOnSpan` function
   */
  protected _applyAttributesAfterSend(span: Span, xhr: XMLHttpRequest) {
    const applyCustomAttributesOnSpan =
      this._config.applyCustomAttributesOnSpan;
    if (applyCustomAttributesOnSpan) {
      this._safeExecute('applyCustomAttributesOnSpan hook failed', () =>
        applyCustomAttributesOnSpan(span, xhr),
      );
    }
  }

  private _callRequestHook(span: Span, xhr: XMLHttpRequest) {
    const requestHook = this._config.requestHook;

    if (requestHook) {
      this._safeExecute('requestHook failed', () => requestHook(span, xhr));
    }
  }

  protected abstract _addHeaders(
    xhr: XMLHttpRequest,
    url: URL,
    ctx: Context,
  ): void;
}
