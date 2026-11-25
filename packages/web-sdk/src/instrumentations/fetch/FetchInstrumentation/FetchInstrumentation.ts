import type { Context, Span } from '@opentelemetry/api';
import { propagation, SpanStatusCode, trace } from '@opentelemetry/api';
import { millisToHrTime } from '@opentelemetry/core';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import { ResourceTimingTracker } from '../../network/resourceTimings.ts';
import type { ResourceTimingConfig } from '../../network/types.ts';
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

interface ResolvedConfig
  extends OTelBrowserFetchInstrumentationConfig,
    ResourceTimingConfig {}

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
  private readonly _resourceTimings = new ResourceTimingTracker({
    initiatorType: 'fetch',
    getTracer: () => this.tracer,
    getConfig: () => this._config,
  });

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
    this._resourceTimings.resetUsedResources();
  }

  protected override _createSpan(
    url: string,
    options: Partial<Request | RequestInit> = {},
  ): Span {
    const span = super._createSpan(url, options);
    this._resourceTimings.start(span, url);
    return span;
  }

  protected override _endSpan(span: Span, response: FetchResponse): void {
    // The span ends after the resource timing wait, but records when the
    // request ended.
    const endTime = millisToHrTime(Date.now());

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

    this._resourceTimings.end(span, () => span.end(endTime));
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
      return this._injectHeaders(options, url, ctx);
    } catch (e) {
      // The request goes out untraced, so its span never ends.
      const span = trace.getSpan(ctx);
      if (span) {
        this._resourceTimings.drop(span);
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
}
