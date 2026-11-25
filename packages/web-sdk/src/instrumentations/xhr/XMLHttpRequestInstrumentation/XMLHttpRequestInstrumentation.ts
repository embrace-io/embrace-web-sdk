import type { Attributes, Context, Span } from '@opentelemetry/api';
import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';
import { OBSERVER_WAIT_TIME_MS } from '../../network/constants.ts';
import {
  addResourceTimingEvents,
  getResource,
} from '../../network/resourceTimings.ts';
import { normalizeHttpRequestMethod } from '../../network/upstream/utils/request.ts';
import {
  matchesUrl,
  serverPortFromUrl,
} from '../../network/upstream/utils/url.ts';
import type {
  XhrEventName,
  XhrOpenFunction,
  XhrRecord,
} from '../../network/upstream/xhr/instrumentation.ts';
import { XhrInstrumentation as OTelBrowserXhrInstrumentation } from '../../network/upstream/xhr/instrumentation.ts';
import type { XhrInstrumentationConfig as OTelBrowserXhrInstrumentationConfig } from '../../network/upstream/xhr/types.ts';
import { redactUrl, toUrlList } from '../../network/utils.ts';
import {
  XHR_EVENT_NAMES,
  XHR_INSTRUMENTATION_NAME,
  XHR_INSTRUMENTATION_VERSION,
} from './constants.ts';
import type { XMLHttpRequestInstrumentationConfig } from './types.ts';

interface ResolvedConfig extends OTelBrowserXhrInstrumentationConfig {
  clearTimingResources?: boolean;
  ignoreNetworkEvents?: boolean;
}

interface OpenState {
  time: number;
  context: Context;
}

interface SpanData {
  entries: PerformanceResourceTiming[];
  observer: PerformanceObserver;
  spanUrl: string;
  startOffset: number;
}

/**
 * The OpenTelemetry Browser XHR instrumentation, with spans in the shape of
 * the OTel JS XMLHttpRequest instrumentation: its scope, a span from `open()`
 * with `open` and `send` events, `url.full` redaction, its error statuses, and
 * resource timing events followed by a `loaded`, `error`, `abort` or `timeout`
 * event. The span ends once the resource timing entry arrives, with the time
 * the request ended.
 */
export class XMLHttpRequestInstrumentation extends OTelBrowserXhrInstrumentation<ResolvedConfig> {
  // Keyed by the URL that the request map holds for each open() call.
  private readonly _openStates = new WeakMap<URL, OpenState>();
  private readonly _spanData = new WeakMap<Span, SpanData>();
  private _usedResources = new WeakSet<PerformanceResourceTiming>();
  private _tasksCount = 0;

  public constructor({
    propagateTraceHeaderCorsUrls,
    ...config
  }: XMLHttpRequestInstrumentationConfig = {}) {
    super(
      {
        ...config,
        propagateTraceHeaderCorsUrls: toUrlList(propagateTraceHeaderCorsUrls),
        sanitizeUrl: redactUrl,
      },
      XHR_INSTRUMENTATION_NAME,
      XHR_INSTRUMENTATION_VERSION,
    );
  }

  protected override _onDisable(): void {
    this._tasksCount = 0;
    this._xhrSpanMap = new WeakMap();
    this._usedResources = new WeakSet<PerformanceResourceTiming>();
  }

  // The span starts at the open() call, not at send(), with the context active
  // then.
  protected override _patchOpen(): (
    original: XhrOpenFunction,
  ) => XhrOpenFunction {
    const patchOpen = super._patchOpen();
    const getRecord = (xhr: XMLHttpRequest) => this._xhrSpanMap.get(xhr);
    const onOpened = (
      xhr: XMLHttpRequest,
      url: string | URL,
      openState: OpenState,
      previousRecord: XhrRecord | undefined,
    ) => this._onOpened(xhr, url, openState, previousRecord);
    return (original) => {
      const patchedOpen = patchOpen(original);
      return function openWithState(
        this: XMLHttpRequest,
        ...args: Parameters<XhrOpenFunction>
      ) {
        const openState = { time: Date.now(), context: context.active() };
        const previousRecord = getRecord(this);
        patchedOpen.apply(this, args);
        onOpened(this, args[1], openState, previousRecord);
      } as XhrOpenFunction;
    };
  }

  protected override _createSpan(url: URL, method: string): Span {
    const normalizedMethod = normalizeHttpRequestMethod(method);
    const attributes: Attributes = {
      [ATTR_HTTP_REQUEST_METHOD]: normalizedMethod,
    };
    if (normalizedMethod !== method) {
      attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = method;
    }
    attributes[ATTR_URL_FULL] = redactUrl(url.href);
    attributes[ATTR_SERVER_ADDRESS] = url.hostname;
    const serverPort = serverPortFromUrl(url);
    if (serverPort) {
      attributes[ATTR_SERVER_PORT] = serverPort;
    }

    const openState = this._openStates.get(url);
    const span = this.tracer.startSpan(
      normalizedMethod,
      { kind: SpanKind.CLIENT, attributes, startTime: openState?.time },
      openState?.context,
    );
    span.addEvent(XHR_EVENT_NAMES.open, openState?.time);
    span.addEvent(XHR_EVENT_NAMES.send);
    this._spanData.set(span, this._observeResources(url.href));
    this._tasksCount++;
    return span;
  }

  protected override _endSpan(
    xhr: XMLHttpRequest,
    eventName: XhrEventName,
  ): void {
    const xhrRecord = this._xhrSpanMap.get(xhr);
    for (const [type, listener] of Object.entries(xhrRecord?.listeners ?? {})) {
      xhr.removeEventListener(type, listener);
    }
    const span = xhrRecord?.span;
    if (!span) {
      return;
    }
    this._xhrSpanMap.delete(xhr);

    const { status } = xhr;
    this._applyAttributesAfterSend(span, xhr);
    if (eventName === 'error' || eventName === 'timeout') {
      span.setStatus({ code: SpanStatusCode.ERROR, message: eventName });
      span.setAttribute(ATTR_ERROR_TYPE, eventName);
    } else if (status >= 400) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttribute(ATTR_ERROR_TYPE, String(status));
    }
    // A 3xx that was not followed still ends with an error event, but only a
    // 4xx or 5xx sets the error status.
    const terminalEvent =
      eventName === 'load'
        ? status < 299
          ? XHR_EVENT_NAMES.load
          : XHR_EVENT_NAMES.error
        : XHR_EVENT_NAMES[eventName];

    // The span ends after the wait below, but records when the request ended.
    const endOffset = performance.now();
    const endTime = Date.now();
    const spanData = this._spanData.get(span);
    this._spanData.delete(span);
    setTimeout(() => {
      if (spanData) {
        spanData.observer.disconnect();
        this._findResourceAndAddNetworkEvents(span, spanData, endOffset);
      }
      span.addEvent(terminalEvent, endTime);
      // XHR reports 0 before a response, which is not a status code.
      if (status) {
        span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, status);
      }
      span.end(endTime);
      this._tasksCount--;
      this._clearResources();
    }, OBSERVER_WAIT_TIME_MS);
  }

  // Trace headers go through the global propagator, which initSDK registers
  // only under registerGlobally: true. The deps propagator would add headers
  // that requests do not carry under registerGlobally: false.
  protected override _addHeaders(
    xhr: XMLHttpRequest,
    url: URL,
    ctx: Context,
  ): void {
    try {
      this._injectHeaders(xhr, url, ctx);
    } catch (e) {
      // The request goes out untraced, so its span never ends.
      const span = trace.getSpan(ctx);
      if (span) {
        this._dropSpanData(span);
      }
      throw e;
    }
  }

  private _injectHeaders(xhr: XMLHttpRequest, url: URL, ctx: Context): void {
    const headers: Partial<Record<string, unknown>> = {};
    if (
      url.origin !== location.origin &&
      !matchesUrl(url.href, this._config.propagateTraceHeaderCorsUrls)
    ) {
      // Still injected into a scratch carrier: the network span forwarding
      // propagator records the trace parent on the span when it injects.
      propagation.inject(ctx, headers);
      if (Object.keys(headers).length > 0) {
        this._diag.debug('headers inject skipped due to CORS policy');
      }
      return;
    }
    propagation.inject(ctx, headers);
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, String(value));
    }
  }

  private _onOpened(
    xhr: XMLHttpRequest,
    url: string | URL,
    openState: OpenState,
    previousRecord: XhrRecord | undefined,
  ): void {
    const xhrRecord = this._xhrSpanMap.get(xhr);
    // open() kept the earlier record: the instrumentation is off or the URL is
    // ignored.
    if (!xhrRecord || xhrRecord === previousRecord) {
      return;
    }
    // A request opened again drops its earlier span without ending it.
    if (previousRecord?.span) {
      for (const [type, listener] of Object.entries(
        previousRecord.listeners ?? {},
      )) {
        xhr.removeEventListener(type, listener);
      }
      this._dropSpanData(previousRecord.span);
    }
    if (String(url) === '') {
      // The OTel JS instrumentation never ends the span of a request opened
      // with an empty URL, so it exports nothing for it.
      this._xhrSpanMap.delete(xhr);
      return;
    }
    this._openStates.set(xhrRecord.url, openState);
  }

  private _dropSpanData(span: Span): void {
    const spanData = this._spanData.get(span);
    if (spanData) {
      spanData.observer.disconnect();
      this._spanData.delete(span);
      this._tasksCount--;
    }
  }

  private _observeResources(spanUrl: string): SpanData {
    const startOffset = performance.now();
    const entries: PerformanceResourceTiming[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (
          entry.initiatorType === 'xmlhttprequest' &&
          entry.name === spanUrl
        ) {
          entries.push(entry);
        }
      }
    });
    observer.observe({ entryTypes: ['resource'] });
    return { entries, observer, spanUrl, startOffset };
  }

  private _findResourceAndAddNetworkEvents(
    span: Span,
    spanData: SpanData,
    endOffset: number,
  ): void {
    // The observer can miss the entry when it arrives after the wait.
    const resources = spanData.entries.length
      ? spanData.entries
      : (performance.getEntriesByType(
          'resource',
        ) as PerformanceResourceTiming[]);
    const { mainRequest, corsPreFlightRequest } = getResource(
      spanData.spanUrl,
      spanData.startOffset,
      endOffset,
      resources,
      this._usedResources,
      'xmlhttprequest',
    );
    if (!mainRequest) {
      return;
    }

    this._usedResources.add(mainRequest);
    if (corsPreFlightRequest) {
      this._addCorsPreFlightSpan(span, corsPreFlightRequest);
      this._usedResources.add(corsPreFlightRequest);
    }
    addResourceTimingEvents(
      span,
      mainRequest,
      this._config.ignoreNetworkEvents,
    );
  }

  private _addCorsPreFlightSpan(
    span: Span,
    corsPreFlightRequest: PerformanceResourceTiming,
  ): void {
    const childSpan = this.tracer.startSpan(
      'CORS Preflight',
      { startTime: corsPreFlightRequest.fetchStart },
      trace.setSpan(context.active(), span),
    );
    addResourceTimingEvents(
      childSpan,
      corsPreFlightRequest,
      this._config.ignoreNetworkEvents,
    );
    childSpan.end(corsPreFlightRequest.responseEnd);
  }

  private _clearResources(): void {
    if (this._tasksCount === 0 && this._config.clearTimingResources) {
      performance.clearResourceTimings();
      this._xhrSpanMap = new WeakMap();
      this._usedResources = new WeakSet<PerformanceResourceTiming>();
    }
  }
}
