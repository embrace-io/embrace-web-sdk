import type { Context, Span } from '@opentelemetry/api';
import {
  context,
  propagation,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { millisToHrTime } from '@opentelemetry/core';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import { OBSERVER_WAIT_TIME_MS } from '../../network/constants.ts';
import {
  addResourceTimingEvents,
  getResource,
} from '../../network/resourceTimings.ts';
import { FetchInstrumentation as OTelBrowserFetchInstrumentation } from '../../network/upstream/fetch/instrumentation.ts';
import type {
  FetchResponse,
  FetchInstrumentationConfig as OTelBrowserFetchInstrumentationConfig,
} from '../../network/upstream/fetch/types.ts';
import {
  matchesUrl,
  parseUrl,
  serverPortFromUrl,
} from '../../network/upstream/utils/url.ts';
import { redactUrl, toUrlList } from '../../network/utils.ts';
import {
  FETCH_INSTRUMENTATION_NAME,
  FETCH_INSTRUMENTATION_VERSION,
} from './constants.ts';
import type { FetchInstrumentationConfig } from './types.ts';

interface ResolvedConfig extends OTelBrowserFetchInstrumentationConfig {
  clearTimingResources?: boolean;
  ignoreNetworkEvents?: boolean;
}

interface SpanData {
  entries: PerformanceResourceTiming[];
  observer: PerformanceObserver;
  spanUrl: string;
  startOffset: number;
}

const setHeader = (headers: Headers, key: string, value: unknown): void => {
  headers.set(key, typeof value === 'string' ? value : String(value));
};

/**
 * The OpenTelemetry Browser fetch instrumentation, with spans in the shape of
 * the OTel JS fetch instrumentation: its scope, `url.full` redaction,
 * `server.*` from the final URL, status code 0 without an error status for a
 * failed request, and resource timing events. The span ends once the resource
 * timing entry arrives, with the time the request ended.
 */
export class FetchInstrumentation extends OTelBrowserFetchInstrumentation<ResolvedConfig> {
  private readonly _spanData = new WeakMap<Span, SpanData>();
  private _usedResources = new WeakSet<PerformanceResourceTiming>();
  private _tasksCount = 0;

  public constructor({
    propagateTraceHeaderCorsUrls,
    ...config
  }: FetchInstrumentationConfig = {}) {
    super(
      {
        ...config,
        propagateTraceHeaderCorsUrls: toUrlList(propagateTraceHeaderCorsUrls),
        sanitizeUrl: redactUrl,
      },
      FETCH_INSTRUMENTATION_NAME,
      FETCH_INSTRUMENTATION_VERSION,
    );
  }

  protected override _onDisable(): void {
    this._usedResources = new WeakSet<PerformanceResourceTiming>();
  }

  protected override _createSpan(
    url: string,
    options: Partial<Request | RequestInit> = {},
  ): Span {
    const span = super._createSpan(url, options);
    this._spanData.set(span, this._observeResources(url));
    return span;
  }

  protected override _endSpan(span: Span, response: FetchResponse): void {
    // The span ends after the wait below, but records when the request ended.
    const endTime = millisToHrTime(Date.now());
    const endOffset = performance.now();

    // Only a Response has a status: a failed request, body read or body clone
    // reports 0, without an error status.
    const status = response instanceof Response ? response.status : 0;
    if (response instanceof Response && status >= 200 && status < 400) {
      // The URL after redirects.
      const finalUrl = parseUrl(response.url);
      span.setAttribute(ATTR_SERVER_ADDRESS, finalUrl.hostname);
      const serverPort = serverPortFromUrl(finalUrl);
      if (serverPort) {
        span.setAttribute(ATTR_SERVER_PORT, serverPort);
      }
    }
    span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, status);
    // https://opentelemetry.io/docs/specs/semconv/http/http-spans/#status
    if (status >= 400) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttribute(ATTR_ERROR_TYPE, String(status));
    }

    const spanData = this._spanData.get(span);
    this._spanData.delete(span);
    setTimeout(() => {
      if (spanData) {
        spanData.observer.disconnect();
        this._findResourceAndAddNetworkEvents(span, spanData, endOffset);
      }
      this._tasksCount--;
      this._clearResources();
      span.end(endTime);
    }, OBSERVER_WAIT_TIME_MS);
  }

  // Trace headers go through the global propagator, which initSDK registers
  // only under registerGlobally: true. The deps propagator would add headers
  // that requests do not carry under registerGlobally: false.
  protected override _addHeaders(
    options: Request | RequestInit,
    url: string,
    ctx: Context,
  ): Request | RequestInit {
    try {
      const sent = this._injectHeaders(options, url, ctx);
      this._tasksCount++;
      return sent;
    } catch (e) {
      // The request goes out untraced, so its span never ends.
      const span = trace.getSpan(ctx);
      if (span) {
        this._spanData.get(span)?.observer.disconnect();
        this._spanData.delete(span);
      }
      throw e;
    }
  }

  private _injectHeaders(
    options: Request | RequestInit,
    url: string,
    ctx: Context,
  ): Request | RequestInit {
    const sameOrigin = parseUrl(url).origin === location.origin;
    if (
      !sameOrigin &&
      !matchesUrl(url, this._config.propagateTraceHeaderCorsUrls)
    ) {
      // Still injected into a scratch carrier: the network span forwarding
      // propagator records the trace parent on the span when it injects.
      const headers: Partial<Record<string, unknown>> = {};
      propagation.inject(ctx, headers);
      if (Object.keys(headers).length > 0) {
        this._diag.debug('headers inject skipped due to CORS policy');
      }
      return options;
    }

    if (options instanceof Request) {
      // Request.headers is read-only, so it is changed in place.
      propagation.inject(ctx, options.headers, { set: setHeader });
      return options;
    }
    // A copy, so an init and headers that the caller reuses are not changed.
    const headers = new Headers(options.headers);
    propagation.inject(ctx, headers, { set: setHeader });
    return { ...options, headers };
  }

  private _observeResources(spanUrl: string): SpanData {
    const startOffset = performance.now();
    const entries: PerformanceResourceTiming[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
        if (entry.initiatorType === 'fetch' && entry.name === spanUrl) {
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
      'fetch',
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
      this._usedResources = new WeakSet<PerformanceResourceTiming>();
    }
  }
}
