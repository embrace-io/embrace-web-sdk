import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
} from '@opentelemetry/api';
import {
  hrTimeToMilliseconds,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { FetchInstrumentation as OTelJSFetchInstrumentation } from '@opentelemetry/instrumentation-fetch';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  StackContextManager,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { FetchInstrumentation } from './FetchInstrumentation.ts';
import type { FetchError } from './types.ts';

const { expect } = chai;

const NOW = 1_700_000_000_000;

const responseFrom = (url: string, status: number, body?: string) => {
  const response = new Response(body ?? null, { status });
  Object.defineProperty(response, 'url', { value: url });
  return response;
};

describe('FetchInstrumentation', () => {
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

  describe('with a stubbed fetch', () => {
    let fetchStub: sinon.SinonStub;
    let clock: sinon.SinonFakeTimers;
    let instrumentations: { disable: () => void }[];

    beforeEach(() => {
      fetchStub = sinon
        .stub(window, 'fetch')
        .callsFake(() =>
          Promise.resolve(responseFrom('https://example.com/path', 200)),
        );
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
      // Restores the native fetch, which removes the wrappers.
      fetchStub.restore();
    });

    const enableInstrumentation = (
      config: ConstructorParameters<typeof FetchInstrumentation>[0] = {},
    ) => {
      const instrumentation = new FetchInstrumentation(config);
      instrumentation.enable({ tracerProvider });
      instrumentations.push(instrumentation);
      return instrumentation;
    };

    const fetchAndSettle = async (
      ...args: Parameters<typeof fetch>
    ): Promise<unknown> => {
      const result = await fetch(...args).then(
        (response) => response,
        (error: unknown) => error,
      );
      // The span ends 300ms after the response, once resource timings arrive.
      await clock.tickAsync(300);
      return result;
    };

    const onlySpan = (): ReadableSpan => {
      const spans = spanExporter.getFinishedSpans();
      expect(spans).to.have.lengthOf(1);
      return spans[0];
    };

    it('records a CLIENT span named after the method, under the OTel JS fetch scope', async () => {
      enableInstrumentation();

      await fetchAndSettle('https://example.com/path');

      const span = onlySpan();
      expect(span.name).to.equal('GET');
      expect(span.kind).to.equal(SpanKind.CLIENT);
      expect(span.instrumentationScope.name).to.equal(
        '@opentelemetry/instrumentation-fetch',
      );
      expect(span.instrumentationScope.version).to.equal('0.301.2');
      expect(span.attributes).to.deep.equal({
        'http.request.method': 'GET',
        'url.full': 'https://example.com/path',
        'http.response.status_code': 200,
        'server.address': 'example.com',
        'server.port': 443,
      });
      expect(span.status).to.deep.equal({ code: SpanStatusCode.UNSET });
    });

    it('ends the span at the time the response completed, not after the wait', async () => {
      enableInstrumentation();

      await fetchAndSettle('https://example.com/path');

      expect(hrTimeToMilliseconds(onlySpan().endTime)).to.equal(NOW);
    });

    it('ends the span once the response body has been read', async () => {
      fetchStub.callsFake(() =>
        Promise.resolve(responseFrom('https://example.com/path', 200, 'body')),
      );
      enableInstrumentation();

      const response = await fetchAndSettle('https://example.com/path');

      expect(onlySpan().name).to.equal('GET');
      // The caller gets the original response, with its body unread.
      expect(response).to.be.instanceOf(Response);
      expect(await (response as Response).text()).to.equal('body');
    });

    it('resolves a relative URL against the document', async () => {
      fetchStub.callsFake(() =>
        Promise.resolve(responseFrom(new URL('/api', location.href).href, 200)),
      );
      enableInstrumentation();

      await fetchAndSettle('/api');

      expect(onlySpan().attributes['url.full']).to.equal(
        new URL('/api', location.href).href,
      );
    });

    it('redacts credentials and sensitive query values in url.full', async () => {
      enableInstrumentation();

      await fetchAndSettle(
        'https://user:secret@example.com/path?a=1&X-Amz-Signature=xyz&sig=abc',
      );

      expect(onlySpan().attributes['url.full']).to.equal(
        'https://REDACTED:REDACTED@example.com/path?a=1&X-Amz-Signature=REDACTED&sig=REDACTED',
      );
    });

    it('reports the address and port of the final URL for a 2xx response', async () => {
      fetchStub.callsFake(() =>
        Promise.resolve(responseFrom('http://redirected.example:8080/', 200)),
      );
      enableInstrumentation();

      await fetchAndSettle('https://example.com/path');

      const span = onlySpan();
      expect(span.attributes['server.address']).to.equal('redirected.example');
      expect(span.attributes['server.port']).to.equal(8080);
    });

    it('marks a 4xx or 5xx response as an error and reports the request URL', async () => {
      fetchStub.callsFake(() =>
        Promise.resolve(responseFrom('https://redirected.example/', 404)),
      );
      enableInstrumentation();

      await fetchAndSettle('https://example.com/path', { method: 'POST' });

      const span = onlySpan();
      expect(span.name).to.equal('POST');
      expect(span.status).to.deep.equal({ code: SpanStatusCode.ERROR });
      expect(span.attributes).to.deep.equal({
        'http.request.method': 'POST',
        'url.full': 'https://example.com/path',
        'http.response.status_code': 404,
        'server.address': 'example.com',
        'server.port': 443,
        'error.type': '404',
      });
    });

    it('records status 0 without an error status when the request fails, and rethrows', async () => {
      const failure = new TypeError('Failed to fetch');
      fetchStub.callsFake(() => Promise.reject(failure));
      const results: (Response | FetchError)[] = [];
      enableInstrumentation({
        applyCustomAttributesOnSpan: (_span, _request, result) => {
          results.push(result);
        },
      });

      const result = await fetchAndSettle('https://example.com/path');

      expect(result).to.equal(failure);
      expect(results).to.deep.equal([failure]);
      const span = onlySpan();
      expect(span.attributes['http.response.status_code']).to.equal(0);
      expect(span.status).to.deep.equal({ code: SpanStatusCode.UNSET });
    });

    it('records an unknown method as _OTHER and keeps the original', async () => {
      enableInstrumentation();

      await fetchAndSettle('https://example.com/path', { method: 'Custom' });

      const span = onlySpan();
      expect(span.name).to.equal('_OTHER');
      expect(span.attributes['http.request.method']).to.equal('_OTHER');
      expect(span.attributes['http.request.method_original']).to.equal(
        'Custom',
      );
    });

    it('uses the method of an init that overrides a Request', async () => {
      enableInstrumentation();

      await fetchAndSettle(new Request('https://example.com/path'), {
        method: 'PUT',
      });

      expect(onlySpan().name).to.equal('PUT');
      const [request] = fetchStub.firstCall.args as [Request];
      expect(request.method).to.equal('PUT');
    });

    it('does not trace a URL that equals a string or matches a RegExp in ignoreUrls', async () => {
      enableInstrumentation({
        ignoreUrls: ['https://example.com/exact', /\/ignored\//],
      });

      await fetchAndSettle('https://example.com/exact');
      await fetchAndSettle('https://example.com/ignored/path');
      await fetchAndSettle('https://example.com/exact/not');

      expect(fetchStub.callCount).to.equal(3);
      expect(
        spanExporter
          .getFinishedSpans()
          .map((span) => span.attributes['url.full']),
      ).to.deep.equal(['https://example.com/exact/not']);
    });

    it('passes calls through while disabled', async () => {
      const instrumentation = enableInstrumentation();
      instrumentation.disable();

      await fetchAndSettle('https://example.com/path');

      expect(fetchStub.callCount).to.equal(1);
      expect(spanExporter.getFinishedSpans()).to.be.empty;
    });

    it('passes an unparsable URL to the native fetch without tracing it', async () => {
      enableInstrumentation();

      await fetchAndSettle('http://[invalid');

      expect(fetchStub.callCount).to.equal(1);
      expect(spanExporter.getFinishedSpans()).to.be.empty;
    });

    it('records http.request.body.size when measureRequestSize is set', async () => {
      enableInstrumentation({ measureRequestSize: true });

      await fetchAndSettle('https://example.com/path', {
        method: 'POST',
        body: 'héllo',
      });

      expect(onlySpan().attributes['http.request.body.size']).to.equal(6);
    });

    describe('trace headers', () => {
      beforeEach(() => {
        propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      });

      const sentHeaders = (): Headers => {
        const [input, init] = fetchStub.firstCall.args as [
          RequestInfo,
          RequestInit | undefined,
        ];
        return input instanceof Request
          ? input.headers
          : new Headers(init?.headers);
      };

      it('injects them into a same-origin request without changing the caller headers', async () => {
        enableInstrumentation();
        const callerHeaders = new Headers({ accept: 'text/plain' });

        await fetchAndSettle('/api', { headers: callerHeaders });

        const traceparent = sentHeaders().get('traceparent');
        expect(traceparent).to.equal(
          `00-${onlySpan().spanContext().traceId}-${onlySpan().spanContext().spanId}-01`,
        );
        expect(sentHeaders().get('accept')).to.equal('text/plain');
        void expect(callerHeaders.has('traceparent')).to.be.false;
      });

      it('injects them into the headers of a Request', async () => {
        enableInstrumentation();

        await fetchAndSettle(new Request('/api'));

        void expect(sentHeaders().has('traceparent')).to.be.true;
      });

      it('skips a cross-origin request unless propagateTraceHeaderCorsUrls matches it', async () => {
        enableInstrumentation({
          propagateTraceHeaderCorsUrls: /allowed\.example/,
        });

        await fetchAndSettle('https://other.example/path');
        void expect(sentHeaders().has('traceparent')).to.be.false;

        fetchStub.resetHistory();
        await fetchAndSettle('https://allowed.example/path');
        void expect(sentHeaders().has('traceparent')).to.be.true;
      });

      it('runs requestHook before injecting them', async () => {
        const headersSeenByHook: boolean[] = [];
        enableInstrumentation({
          requestHook: (_span, request) => {
            headersSeenByHook.push(
              new Headers(request.headers).has('traceparent'),
            );
          },
        });

        await fetchAndSettle('/api', { headers: {} });

        expect(headersSeenByHook).to.deep.equal([false]);
        void expect(sentHeaders().has('traceparent')).to.be.true;
      });
    });

    describe('compared with the OTel JS fetch instrumentation', () => {
      const comparable = (span: ReadableSpan, runStart: number) => ({
        name: span.name,
        kind: span.kind,
        scope: [
          span.instrumentationScope.name,
          span.instrumentationScope.version,
        ],
        attributes: span.attributes,
        status: span.status,
        events: span.events.map((event) => event.name),
        endOffset: hrTimeToMilliseconds(span.endTime) - runStart,
        parent: span.parentSpanContext,
      });

      const scenarios: {
        name: string;
        respond: () => Promise<Response>;
        args: Parameters<typeof fetch>;
      }[] = [
        {
          name: 'a 2xx GET',
          respond: () =>
            Promise.resolve(responseFrom('https://example.com/a?b=1', 200)),
          args: ['https://example.com/a?b=1'],
        },
        {
          name: 'a redirected 2xx',
          respond: () =>
            Promise.resolve(responseFrom('http://redirected.example:81/', 200)),
          args: ['https://example.com/a'],
        },
        {
          name: 'a 5xx POST with a body',
          respond: () =>
            Promise.resolve(responseFrom('https://example.com/a', 503, 'no')),
          args: ['https://example.com/a', { method: 'POST', body: 'x' }],
        },
        {
          name: 'a rejected request',
          respond: () => Promise.reject(new TypeError('Failed to fetch')),
          args: ['https://example.com/a'],
        },
        {
          name: 'an aborted request',
          respond: () =>
            Promise.reject(new DOMException('The user aborted', 'AbortError')),
          args: ['https://example.com/a'],
        },
        {
          name: 'a rejection with a string',
          respond: () => Promise.reject('offline'),
          args: ['https://example.com/a'],
        },
        {
          name: 'a response body that fails to read',
          respond: () =>
            Promise.resolve(
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.error(new TypeError('network error'));
                  },
                }),
              ),
            ),
          args: ['https://example.com/a'],
        },
        {
          name: 'a 4xx response whose body fails to read',
          respond: () =>
            Promise.resolve(
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.error(new TypeError('network error'));
                  },
                }),
                { status: 404 },
              ),
            ),
          args: ['https://example.com/a'],
        },
        {
          name: 'a body read that fails with a string',
          respond: () =>
            Promise.resolve(
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.error('component unmounted');
                  },
                }),
              ),
            ),
          args: ['https://example.com/a'],
        },
        {
          name: 'a response whose body cannot be cloned',
          respond: () => {
            const response = new Response('locked', { status: 500 });
            response.body?.getReader();
            return Promise.resolve(response);
          },
          args: ['https://example.com/a'],
        },
        {
          name: 'a rejection with a plain object',
          respond: () => Promise.reject({ message: 'boom', status: 0 }),
          args: ['https://example.com/a'],
        },
        {
          name: 'an unknown method on a Request',
          respond: () =>
            Promise.resolve(responseFrom('https://example.com/a', 200)),
          args: [new Request('https://example.com/a', { method: 'Custom' })],
        },
        {
          name: 'redacted credentials',
          respond: () =>
            Promise.resolve(responseFrom('https://example.com/a', 200)),
          args: ['https://u:p@example.com/a?sig=1'],
        },
      ];

      for (const scenario of scenarios) {
        it(`records the same span for ${scenario.name}`, async () => {
          fetchStub.callsFake(scenario.respond);

          const otelJSInstrumentation = new OTelJSFetchInstrumentation({
            enabled: false,
          });
          otelJSInstrumentation.setTracerProvider(tracerProvider);
          otelJSInstrumentation.enable();
          instrumentations.push(otelJSInstrumentation);
          const expectedRunStart = Date.now();
          await fetchAndSettle(...scenario.args);
          otelJSInstrumentation.disable();
          const [expected] = spanExporter.getFinishedSpans();
          spanExporter.reset();

          enableInstrumentation();
          const actualRunStart = Date.now();
          await fetchAndSettle(...scenario.args);
          const [actual] = spanExporter.getFinishedSpans();

          expect(comparable(actual, actualRunStart)).to.deep.equal(
            comparable(expected, expectedRunStart),
          );
        });
      }
    });
  });

  describe('with a real request', () => {
    let instrumentation: FetchInstrumentation;

    afterEach(() => {
      instrumentation.disable();
    });

    const fetchThisModule = async () => {
      // A real request, so the browser records a resource timing entry.
      await fetch(import.meta.url, { cache: 'no-store' }).then((response) =>
        response.text(),
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
    };

    it('adds the resource timing marks of the request as events, in order', async () => {
      instrumentation = new FetchInstrumentation();
      instrumentation.enable({ tracerProvider });

      await fetchThisModule();

      const [span] = spanExporter.getFinishedSpans();
      const names = span.events.map((event) => event.name);
      expect(names[0]).to.equal('fetchStart');
      expect(names[names.length - 1]).to.equal('responseEnd');
      const marks = [
        'fetchStart',
        'domainLookupStart',
        'domainLookupEnd',
        'connectStart',
        'secureConnectionStart',
        'connectEnd',
        'requestStart',
        'responseStart',
        'responseEnd',
      ];
      expect(names).to.deep.equal(marks.filter((mark) => names.includes(mark)));
    });

    it('adds no events with ignoreNetworkEvents', async () => {
      instrumentation = new FetchInstrumentation({ ignoreNetworkEvents: true });
      instrumentation.enable({ tracerProvider });

      await fetchThisModule();

      const [span] = spanExporter.getFinishedSpans();
      expect(span.events).to.be.empty;
    });
  });
});
