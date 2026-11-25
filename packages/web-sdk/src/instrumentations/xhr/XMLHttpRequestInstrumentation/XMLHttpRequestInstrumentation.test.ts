import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import {
  hrTimeToMilliseconds,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { XMLHttpRequestInstrumentation as OTelJSXMLHttpRequestInstrumentation } from '@opentelemetry/instrumentation-xml-http-request';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  StackContextManager,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import type { XMLHttpRequestInstrumentationConfig } from './types.ts';
import { XMLHttpRequestInstrumentation } from './XMLHttpRequestInstrumentation.ts';

const { expect } = chai;

const NOW = 1_700_000_000_000;
const URL_A = 'https://example.com/a';

interface FakeRequest {
  readonly requestHeaders: Partial<Record<string, string>>;
  respond(status: number): void;
  fail(): void;
  timeOut(): void;
}

// A fresh class per test, so the wrappers of earlier tests do not pile up on
// its prototype. Listeners run with the request as `this`, as on a real one.
const createFakeXMLHttpRequest = (requests: FakeRequest[]) =>
  class FakeXMLHttpRequest extends EventTarget implements FakeRequest {
    public status = 0;
    public statusText = '';
    public readonly requestHeaders: Partial<Record<string, string>> = {};

    public constructor() {
      super();
      requests.push(this);
    }

    public open(): void {}

    public send(): void {}

    public setRequestHeader(key: string, value: string): void {
      this.requestHeaders[key] = value;
    }

    public abort(): void {
      this._finish('abort');
    }

    public respond(status: number): void {
      this.status = status;
      this._finish('load');
    }

    public fail(): void {
      this._finish('error');
    }

    public timeOut(): void {
      this._finish('timeout');
    }

    private _finish(type: string): void {
      this.dispatchEvent(new Event(type));
      this.dispatchEvent(new Event('loadend'));
    }
  };

describe('XMLHttpRequestInstrumentation', () => {
  let spanExporter: InMemorySpanExporter;
  let tracerProvider: TracerProvider;

  beforeEach(() => {
    spanExporter = new InMemorySpanExporter();
    tracerProvider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
    });
    context.setGlobalContextManager(new StackContextManager().enable());
  });

  afterEach(() => {
    context.disable();
    propagation.disable();
  });

  describe('with a fake XMLHttpRequest', () => {
    let originalXMLHttpRequest: typeof XMLHttpRequest;
    let requests: FakeRequest[];
    let clock: sinon.SinonFakeTimers;
    let instrumentations: { disable: () => void }[];

    beforeEach(() => {
      requests = [];
      originalXMLHttpRequest = window.XMLHttpRequest;
      Object.defineProperty(window, 'XMLHttpRequest', {
        value: createFakeXMLHttpRequest(requests),
        configurable: true,
        writable: true,
      });
      clock = sinon.useFakeTimers({
        now: NOW,
        toFake: ['setTimeout', 'clearTimeout', 'Date'],
      });
      instrumentations = [];
    });

    afterEach(() => {
      for (const instrumentation of instrumentations) {
        instrumentation.disable();
      }
      clock.restore();
      Object.defineProperty(window, 'XMLHttpRequest', {
        value: originalXMLHttpRequest,
        configurable: true,
        writable: true,
      });
    });

    const enableInstrumentation = (
      config: XMLHttpRequestInstrumentationConfig = {},
    ) => {
      const instrumentation = new XMLHttpRequestInstrumentation(config);
      instrumentation.enable({ tracerProvider });
      instrumentations.push(instrumentation);
      return instrumentation;
    };

    type Outcome = (request: FakeRequest, xhr: XMLHttpRequest) => void;

    const respondWith =
      (status: number): Outcome =>
      (request) => {
        request.respond(status);
      };
    const failWithNetworkError: Outcome = (request) => {
      request.fail();
    };
    const abort: Outcome = (_request, xhr) => {
      xhr.abort();
    };
    const timeOut: Outcome = (request) => {
      request.timeOut();
    };

    const requestAndSettle = async ({
      method = 'GET',
      url = URL_A,
      body,
      outcome = respondWith(200),
      beforeSend,
    }: {
      method?: string;
      url?: string;
      body?: Document | XMLHttpRequestBodyInit;
      outcome?: Outcome;
      beforeSend?: (xhr: XMLHttpRequest) => void;
    } = {}) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, url);
      beforeSend?.(xhr);
      xhr.send(body);
      outcome(requests[requests.length - 1], xhr);
      // The span ends 300ms after the request, once resource timings arrive.
      await clock.tickAsync(300);
      return xhr;
    };

    const onlySpan = (): ReadableSpan => {
      const spans = spanExporter.getFinishedSpans();
      expect(spans).to.have.lengthOf(1);
      return spans[0];
    };

    const eventNames = (span: ReadableSpan) =>
      span.events.map((event) => event.name);

    it('records a CLIENT span from open() to load, under the OTel JS XHR scope', async () => {
      enableInstrumentation();

      await requestAndSettle();

      const span = onlySpan();
      expect(span.name).to.equal('GET');
      expect(span.kind).to.equal(SpanKind.CLIENT);
      expect(span.instrumentationScope.name).to.equal(
        '@opentelemetry/instrumentation-xml-http-request',
      );
      expect(span.instrumentationScope.version).to.equal('0.301.2');
      expect(span.attributes).to.deep.equal({
        'http.request.method': 'GET',
        'url.full': URL_A,
        'server.address': 'example.com',
        'server.port': 443,
        'http.response.status_code': 200,
      });
      expect(span.status).to.deep.equal({ code: SpanStatusCode.UNSET });
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'loaded']);
    });

    it('ends the span and the terminal event at the time the request ended', async () => {
      enableInstrumentation();

      await requestAndSettle();

      const span = onlySpan();
      expect(hrTimeToMilliseconds(span.endTime)).to.equal(NOW);
      expect(hrTimeToMilliseconds(span.events[2].time)).to.equal(NOW);
    });

    it('redacts url.full and resolves a relative URL', async () => {
      enableInstrumentation();

      await requestAndSettle({ url: '/path?sig=abc&b=1' });

      expect(onlySpan().attributes['url.full']).to.equal(
        new URL('/path?sig=REDACTED&b=1', location.href).href,
      );
    });

    it('marks a 4xx or 5xx response as an error with an error event', async () => {
      enableInstrumentation();

      await requestAndSettle({ method: 'POST', outcome: respondWith(500) });

      const span = onlySpan();
      expect(span.status).to.deep.equal({ code: SpanStatusCode.ERROR });
      expect(span.attributes['error.type']).to.equal('500');
      expect(span.attributes['http.response.status_code']).to.equal(500);
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'error']);
    });

    it('ends a 3xx response with an error event but no error status', async () => {
      enableInstrumentation();

      await requestAndSettle({ outcome: respondWith(304) });

      const span = onlySpan();
      expect(span.status).to.deep.equal({ code: SpanStatusCode.UNSET });
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'error']);
    });

    it('marks a network error and omits the 0 status code', async () => {
      enableInstrumentation();

      await requestAndSettle({ outcome: failWithNetworkError });

      const span = onlySpan();
      expect(span.status).to.deep.equal({
        code: SpanStatusCode.ERROR,
        message: 'error',
      });
      expect(span.attributes['error.type']).to.equal('error');
      void expect(span.attributes['http.response.status_code']).to.be.undefined;
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'error']);
    });

    it('marks a timeout', async () => {
      enableInstrumentation();

      await requestAndSettle({ outcome: timeOut });

      const span = onlySpan();
      expect(span.status).to.deep.equal({
        code: SpanStatusCode.ERROR,
        message: 'timeout',
      });
      expect(span.attributes['error.type']).to.equal('timeout');
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'timeout']);
    });

    it('records an abort without an error status', async () => {
      enableInstrumentation();

      await requestAndSettle({ outcome: abort });

      const span = onlySpan();
      expect(span.status).to.deep.equal({ code: SpanStatusCode.UNSET });
      expect(eventNames(span)).to.deep.equal(['open', 'send', 'abort']);
    });

    it('records an unknown method as _OTHER and keeps the original', async () => {
      enableInstrumentation();

      await requestAndSettle({ method: 'Custom' });

      const span = onlySpan();
      expect(span.name).to.equal('_OTHER');
      expect(span.attributes['http.request.method_original']).to.equal(
        'Custom',
      );
    });

    it('does not trace a URL that equals a string or matches a RegExp in ignoreUrls', async () => {
      enableInstrumentation({ ignoreUrls: [URL_A, /\/ignored\//] });

      await requestAndSettle();
      await requestAndSettle({ url: 'https://example.com/ignored/b' });
      await requestAndSettle({ url: 'https://example.com/b' });

      expect(
        spanExporter
          .getFinishedSpans()
          .map((span) => span.attributes['url.full']),
      ).to.deep.equal(['https://example.com/b']);
    });

    it('does not end the span of a request opened with an empty URL', async () => {
      enableInstrumentation();

      await requestAndSettle({ url: '' });

      void expect(spanExporter.getFinishedSpans()).to.be.empty;
    });

    it('drops the span of a request that is opened again before it ends', async () => {
      enableInstrumentation();
      const xhr = new XMLHttpRequest();
      xhr.open('GET', URL_A);
      xhr.send();
      xhr.open('POST', URL_A);
      xhr.send();
      requests[requests.length - 1].respond(200);
      await clock.tickAsync(300);

      expect(onlySpan().name).to.equal('POST');
    });

    // The resource timing buffer is cleared only once no traced request is in
    // flight, which shows that a request stopped being counted.
    const stubClearResourceTimings = () => {
      const stub = sinon.stub();
      Object.defineProperty(performance, 'clearResourceTimings', {
        value: stub,
        configurable: true,
        writable: true,
      });
      return {
        stub,
        restore: () =>
          Reflect.deleteProperty(performance, 'clearResourceTimings'),
      };
    };

    it('stops tracking a request that is opened again before it ends', async () => {
      const clearResourceTimings = stubClearResourceTimings();
      try {
        enableInstrumentation({ clearTimingResources: true });
        const xhr = new XMLHttpRequest();
        xhr.open('GET', URL_A);
        xhr.send();
        xhr.open('POST', URL_A);
        xhr.send();
        requests[requests.length - 1].respond(200);
        await clock.tickAsync(300);

        expect(onlySpan().name).to.equal('POST');
        expect(clearResourceTimings.stub.callCount).to.equal(1);
      } finally {
        clearResourceTimings.restore();
      }
    });

    it('stops tracking a request whose trace headers cannot be set', async () => {
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      const clearResourceTimings = stubClearResourceTimings();
      try {
        enableInstrumentation({ clearTimingResources: true });
        await requestAndSettle({
          url: '/api',
          beforeSend: (xhr) => {
            Object.defineProperty(xhr, 'setRequestHeader', {
              value: () => {
                throw new DOMException('not opened', 'InvalidStateError');
              },
            });
          },
        });
        void expect(spanExporter.getFinishedSpans()).to.be.empty;

        await requestAndSettle();

        expect(onlySpan().attributes['url.full']).to.equal(URL_A);
        expect(clearResourceTimings.stub.callCount).to.equal(1);
      } finally {
        clearResourceTimings.restore();
      }
    });

    it('keeps tracking a request that is sent again while in flight', async () => {
      const clearResourceTimings = stubClearResourceTimings();
      try {
        enableInstrumentation({ clearTimingResources: true });
        const xhr = new XMLHttpRequest();
        xhr.open('GET', URL_A);
        xhr.send();
        // The browser throws an InvalidStateError here, the fake does not.
        xhr.send();
        requests[requests.length - 1].respond(200);
        await clock.tickAsync(300);

        expect(onlySpan().attributes['http.response.status_code']).to.equal(
          200,
        );
        expect(clearResourceTimings.stub.callCount).to.equal(1);
      } finally {
        clearResourceTimings.restore();
      }
    });

    it('parents the span to the context active at open()', async () => {
      enableInstrumentation();
      const parent = tracerProvider.getTracer('test').startSpan('parent');
      const xhr = new XMLHttpRequest();
      context.with(trace.setSpan(context.active(), parent), () => {
        xhr.open('GET', URL_A);
      });
      xhr.send();
      requests[requests.length - 1].respond(200);
      await clock.tickAsync(300);

      expect(onlySpan().parentSpanContext?.spanId).to.equal(
        parent.spanContext().spanId,
      );
    });

    it('keeps the open time when the request is opened again with an ignored URL', async () => {
      enableInstrumentation({ ignoreUrls: [/ignored/] });
      const xhr = new XMLHttpRequest();
      xhr.open('GET', URL_A);
      await clock.tickAsync(50);
      xhr.open('GET', 'https://example.com/ignored');
      xhr.send();
      requests[requests.length - 1].respond(200);
      await clock.tickAsync(300);

      expect(hrTimeToMilliseconds(onlySpan().startTime)).to.equal(NOW);
    });

    it('passes calls through while disabled', async () => {
      const instrumentation = enableInstrumentation();
      instrumentation.disable();

      await requestAndSettle();

      expect(requests).to.have.lengthOf(1);
      void expect(spanExporter.getFinishedSpans()).to.be.empty;
    });

    it('passes an unparsable URL to the native open() without tracing it', () => {
      enableInstrumentation();
      const xhr = new XMLHttpRequest();

      xhr.open('GET', 'http://[invalid');

      void expect(spanExporter.getFinishedSpans()).to.be.empty;
    });

    it('calls applyCustomAttributesOnSpan with the request once it ends', async () => {
      const seen: number[] = [];
      enableInstrumentation({
        applyCustomAttributesOnSpan: (span, xhr) => {
          seen.push(xhr.status);
          span.setAttribute('custom', true);
        },
      });

      await requestAndSettle({ outcome: respondWith(201) });

      expect(seen).to.deep.equal([201]);
      expect(onlySpan().attributes['custom']).to.equal(true);
    });

    it('records http.request.body.size when measureRequestSize is set', async () => {
      enableInstrumentation({ measureRequestSize: true });

      await requestAndSettle({ method: 'POST', body: 'héllo' });

      expect(onlySpan().attributes['http.request.body.size']).to.equal(6);
    });

    it('measures a Document body as the length of its serialization', async () => {
      enableInstrumentation({ measureRequestSize: true });
      const body = document.implementation.createHTMLDocument('é');

      await requestAndSettle({ method: 'POST', body });

      expect(onlySpan().attributes['http.request.body.size']).to.equal(
        new XMLSerializer().serializeToString(body).length,
      );
    });

    describe('trace headers', () => {
      beforeEach(() => {
        propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      });

      it('sets them on a same-origin request', async () => {
        enableInstrumentation();

        await requestAndSettle({ url: '/api' });

        const { traceId, spanId } = onlySpan().spanContext();
        expect(requests[0].requestHeaders['traceparent']).to.equal(
          `00-${traceId}-${spanId}-01`,
        );
      });

      it('skips a cross-origin request unless propagateTraceHeaderCorsUrls matches it', async () => {
        enableInstrumentation({
          propagateTraceHeaderCorsUrls: ['https://allowed.example/b'],
        });

        await requestAndSettle({ url: 'https://other.example/b' });
        await requestAndSettle({ url: 'https://allowed.example/b' });

        void expect(requests[0].requestHeaders['traceparent']).to.be.undefined;
        void expect(requests[1].requestHeaders['traceparent']).to.be.a(
          'string',
        );
      });
    });

    describe('compared with the OTel JS XHR instrumentation', () => {
      const comparable = (span: ReadableSpan, runStart: number) => ({
        name: span.name,
        kind: span.kind,
        scope: [
          span.instrumentationScope.name,
          span.instrumentationScope.version,
        ],
        attributes: span.attributes,
        status: span.status,
        events: eventNames(span),
        endOffset: hrTimeToMilliseconds(span.endTime) - runStart,
        parent: span.parentSpanContext,
      });

      const scenarios: {
        name: string;
        request: Parameters<typeof requestAndSettle>[0];
      }[] = [
        { name: 'a 2xx GET', request: {} },
        {
          name: 'a 4xx POST',
          request: { method: 'POST', outcome: respondWith(404) },
        },
        { name: 'an unfollowed 3xx', request: { outcome: respondWith(302) } },
        { name: 'a network error', request: { outcome: failWithNetworkError } },
        { name: 'an abort', request: { outcome: abort } },
        { name: 'a timeout', request: { outcome: timeOut } },
        { name: 'an unknown method', request: { method: 'Custom' } },
        {
          name: 'redacted credentials',
          request: { url: 'https://u:p@example.com/a?X-Amz-Signature=1' },
        },
        {
          name: 'an explicit port',
          request: { url: 'http://example.com:8080/a' },
        },
      ];

      for (const scenario of scenarios) {
        it(`records the same span for ${scenario.name}`, async () => {
          const otelJSInstrumentation = new OTelJSXMLHttpRequestInstrumentation(
            { enabled: false },
          );
          otelJSInstrumentation.setTracerProvider(tracerProvider);
          otelJSInstrumentation.enable();
          instrumentations.push(otelJSInstrumentation);
          const expectedRunStart = Date.now();
          await requestAndSettle(scenario.request);
          otelJSInstrumentation.disable();
          const [expected] = spanExporter.getFinishedSpans();
          spanExporter.reset();

          enableInstrumentation();
          const actualRunStart = Date.now();
          await requestAndSettle(scenario.request);
          const [actual] = spanExporter.getFinishedSpans();

          expect(comparable(actual, actualRunStart)).to.deep.equal(
            comparable(expected, expectedRunStart),
          );
        });
      }
    });
  });

  describe('with a real request', () => {
    let instrumentation: XMLHttpRequestInstrumentation;

    afterEach(() => {
      instrumentation.disable();
    });

    const requestThisModule = async () => {
      // A real request, so the browser records a resource timing entry.
      await new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.addEventListener('loadend', () => resolve());
        xhr.open('GET', import.meta.url);
        xhr.send();
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
    };

    it('adds the resource timing marks between send and the terminal event', async () => {
      instrumentation = new XMLHttpRequestInstrumentation();
      instrumentation.enable({ tracerProvider });

      await requestThisModule();

      const [span] = spanExporter.getFinishedSpans();
      expect(span.attributes['http.response.status_code']).to.equal(200);
      const names = span.events.map((event) => event.name);
      expect(names.slice(0, 3)).to.deep.equal(['open', 'send', 'fetchStart']);
      expect(names.slice(-2)).to.deep.equal(['responseEnd', 'loaded']);
    });
  });
});
