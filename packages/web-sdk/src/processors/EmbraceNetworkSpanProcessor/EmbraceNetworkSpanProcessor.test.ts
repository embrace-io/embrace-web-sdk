import type { Tracer } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { XhrInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/xhr';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import { setupTestTraceExporter } from '../../../tests/utils/index.ts';
import { EmbraceTracerProvider } from '../../managers/index.ts';
import {
  getResourceTimingMarks,
  OTelPerformanceManager,
} from '../../utils/index.ts';
import { EmbraceNetworkSpanProcessor } from './EmbraceNetworkSpanProcessor.ts';

const { expect } = chai;

// EmbraceExtendedSpan sets emb.perf_clock_lag_delta_ms on end, from two clocks, so its value varies by a millisecond.
describe('EmbraceNetworkSpanProcessor', () => {
  let memoryExporter: InMemorySpanExporter;
  let tracer: Tracer;

  before(() => {
    memoryExporter = setupTestTraceExporter([
      new EmbraceNetworkSpanProcessor({
        perf: new OTelPerformanceManager(),
        embraceExporterEndpoints: [
          'https://a-11111.data.emb-api.com/v2/spans',
          'https://Collector.Example.com:443/v2/logs',
          '/collector/v2/spans',
        ],
      }),
    ]);
    tracer = trace.getTracer('test-tracer');
  });

  afterEach(() => {
    memoryExporter.reset();
  });

  it('should add emb.type when the span represents a network request', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'http.response.status_code': 200,
          'http.response.body.size': 10,
          'http.request.body.size': 20,
          'url.full': 'https://example.com',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const networkRequest = finishedSpans[0];
    expect(networkRequest.attributes).to.be.deep.equal({
      'emb.type': 'perf.network_request',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'http.response.body.size': 10,
      'http.request.body.size': 20,
      'url.full': 'https://example.com',
      'emb.perf_clock_lag_delta_ms':
        networkRequest.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should add emb.type when the request got no response', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'url.full': 'https://example.com',
          'error.type': 'error',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const networkRequest = finishedSpans[0];
    expect(networkRequest.attributes).to.be.deep.equal({
      'emb.type': 'perf.network_request',
      'http.request.method': 'GET',
      'url.full': 'https://example.com',
      'error.type': 'error',
      'emb.perf_clock_lag_delta_ms':
        networkRequest.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should flag a request to an exporter endpoint as an Embrace export', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'POST',
          'http.response.status_code': 200,
          'url.full': 'https://a-11111.data.emb-api.com/v2/spans',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes['emb.is_embrace_export']).to.equal(true);
  });

  it('should match an exporter endpoint that differs from url.full only in host case and default port', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'POST',
          'http.response.status_code': 200,
          'url.full': 'https://collector.example.com/v2/logs',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes['emb.is_embrace_export']).to.equal(true);
  });

  it('should match a relative exporter endpoint against the absolute url.full', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'POST',
          'http.response.status_code': 200,
          'url.full': `${window.location.origin}/collector/v2/spans`,
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes['emb.is_embrace_export']).to.equal(true);
  });

  it('should keep matching valid exporter endpoints when one is unparseable', () => {
    const exporter = new InMemorySpanExporter();
    const localTracer = new TracerProvider({
      spanProcessors: [
        new EmbraceNetworkSpanProcessor({
          perf: new OTelPerformanceManager(),
          embraceExporterEndpoints: [
            'http://[',
            'https://a-11111.data.emb-api.com/v2/spans',
          ],
        }),
        new SimpleSpanProcessor({ exporter }),
      ],
    }).getTracer('test-tracer');

    localTracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'POST',
          'http.response.status_code': 200,
          'url.full': 'https://a-11111.data.emb-api.com/v2/spans',
        },
      })
      .end();

    const finishedSpans = exporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes['emb.is_embrace_export']).to.equal(true);
  });

  it('should not flag any network span when no exporter endpoints are given', () => {
    const exporter = new InMemorySpanExporter();
    const localTracer = new TracerProvider({
      spanProcessors: [
        new EmbraceNetworkSpanProcessor({ perf: new OTelPerformanceManager() }),
        new SimpleSpanProcessor({ exporter }),
      ],
    }).getTracer('test-tracer');

    localTracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'POST',
          'http.response.status_code': 200,
          'url.full': 'https://a-11111.data.emb-api.com/v2/spans',
        },
      })
      .end();

    const finishedSpans = exporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes).to.not.have.property(
      'emb.is_embrace_export',
    );
  });

  it('should not flag a request to another path on the exporter endpoint host', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'http.response.status_code': 200,
          'url.full': 'https://a-11111.data.emb-api.com/v2/config',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes['emb.type']).to.equal(
      'perf.network_request',
    );
    expect(finishedSpans[0].attributes).to.not.have.property(
      'emb.is_embrace_export',
    );
  });

  it('should do nothing for a non-network span', () => {
    tracer
      .startSpan('some-span', {
        attributes: {
          foo: 'bar',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const networkRequest = finishedSpans[0];
    expect(networkRequest.attributes).to.be.deep.equal({
      foo: 'bar',
      'emb.perf_clock_lag_delta_ms':
        networkRequest.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should do nothing if the network span does not have a valid url', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'http.response.status_code': 200,
          'http.response.body.size': 10,
          'http.request.body.size': 20,
          'url.full': '/some/path',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const networkRequest = finishedSpans[0];
    expect(networkRequest.attributes).to.be.deep.equal({
      'http.request.method': 'GET',
      'http.response.status_code': 200,
      'http.response.body.size': 10,
      'http.request.body.size': 20,
      'url.full': '/some/path',
      'emb.perf_clock_lag_delta_ms':
        networkRequest.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should add emb.type for network requests with a 0 response code', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'http.response.status_code': 0,
          'http.response.body.size': 10,
          'http.request.body.size': 20,
          'url.full': 'https://example.com',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const networkRequest = finishedSpans[0];
    expect(networkRequest.attributes).to.be.deep.equal({
      'emb.type': 'perf.network_request',
      'http.request.method': 'GET',
      'http.response.status_code': 0,
      'http.response.body.size': 10,
      'http.request.body.size': 20,
      'url.full': 'https://example.com',
      'emb.perf_clock_lag_delta_ms':
        networkRequest.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should add emb.type for a network request without a response status code', () => {
    tracer
      .startSpan('network-request', {
        attributes: {
          'http.request.method': 'GET',
          'url.full': 'https://example.com',
          'error.type': 'TypeError',
        },
      })
      .end();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].attributes).to.be.deep.equal({
      'emb.type': 'perf.network_request',
      'http.request.method': 'GET',
      'url.full': 'https://example.com',
      'error.type': 'TypeError',
    });
  });

  describe('resource timing events', () => {
    let exporter: InMemorySpanExporter;
    let processor: EmbraceNetworkSpanProcessor;
    let perf: ReturnType<typeof shiftedPerformanceManager>;
    let tracerProvider: EmbraceTracerProvider;
    let fetchInstrumentation: FetchInstrumentation;
    let xhrInstrumentation: XhrInstrumentation;
    let request = 0;
    // The number of events each span had when it was exported.
    let eventsAtExport: Map<ReadableSpan, number>;

    // The test server answers package.json with a body; any other path gets an
    // empty 404. A unique query per request keeps the browser cache and
    // earlier tests from supplying the entry.
    const nextUrl = (path = '/package.json') => {
      request += 1;
      return `${location.origin}${path}?network-span-processor=${request.toString()}`;
    };

    const waitUntil = async (condition: () => boolean) => {
      const deadline = performance.now() + 2000;
      while (!condition()) {
        if (performance.now() > deadline) {
          throw new Error('timed out');
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    const nextTask = () => new Promise((resolve) => setTimeout(resolve, 50));

    const endedSpans = async (count: number): Promise<ReadableSpan[]> => {
      await waitUntil(() => exporter.getFinishedSpans().length >= count);
      return exporter.getFinishedSpans();
    };

    const sendXhr = (url: string) =>
      new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url);
        xhr.addEventListener('loadend', () => {
          resolve();
        });
        xhr.send();
      });

    // Recorded by a separate observer: the processor's matches are checked
    // against them, including once the performance buffer is full.
    let recordedEntries: PerformanceResourceTiming[];
    let recorder: PerformanceObserver;

    const recorded = (url: string) =>
      recordedEntries.filter(({ name }) => name === url);

    const entryFor = async (url: string) => {
      await waitUntil(() => recorded(url).length > 0);
      return recorded(url)[0];
    };

    // The test runner's Chromium records only some marks, so the expected
    // event names are the entry's recorded ones; getResourceTimingMarks has
    // its own tests.
    const expectEventsOf = (
      span: ReadableSpan,
      entry: PerformanceResourceTiming,
    ) => {
      const marks = getResourceTimingMarks(entry);
      expect(span.events.map(({ name }) => name)).to.deep.equal(
        marks.map(({ name }) => name),
      );
      const start = hrTimeToMilliseconds(span.startTime);
      const end = hrTimeToMilliseconds(span.endTime);
      span.events.forEach(({ time }, index) => {
        const eventTime = hrTimeToMilliseconds(time);
        // Within the span, and as far from the first event as on the entry.
        expect(eventTime).to.be.within(start - 1, end + 1);
        expect(
          eventTime - hrTimeToMilliseconds(span.events[0].time),
        ).to.be.closeTo(marks[index].offset - marks[0].offset, 0.01);
      });
    };

    const exportRecorder: SpanProcessor = {
      onStart: () => undefined,
      onEnd: (span) => {
        eventsAtExport.set(span, span.events.length);
      },
      forceFlush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    };

    beforeEach(() => {
      performance.clearResourceTimings();
      performance.setResourceTimingBufferSize(1000);
      recordedEntries = [];
      recorder = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry instanceof PerformanceResourceTiming) {
            recordedEntries.push(entry);
          }
        }
      });
      recorder.observe({ type: 'resource' });
      eventsAtExport = new Map();
      exporter = new InMemorySpanExporter();
      perf = shiftedPerformanceManager();
      processor = new EmbraceNetworkSpanProcessor({ perf });
      tracerProvider = new EmbraceTracerProvider({
        perf,
        spanProcessors: [
          processor,
          exportRecorder,
          new SimpleSpanProcessor({ exporter }),
        ],
      });
      fetchInstrumentation = new FetchInstrumentation();
      fetchInstrumentation.enable({ tracerProvider });
      xhrInstrumentation = new XhrInstrumentation();
      xhrInstrumentation.enable({ tracerProvider });
    });

    afterEach(async () => {
      fetchInstrumentation.disable();
      xhrInstrumentation.disable();
      recorder.disconnect();
      await processor.shutdown();
      performance.clearResourceTimings();
      performance.setResourceTimingBufferSize(250);
    });

    it('should add the resource timing marks of a fetch by the time it is exported', async () => {
      const url = nextUrl();
      await fetch(url).then((response) => response.text());

      const [span] = await endedSpans(1);
      expect(span.events).to.not.be.empty;
      expect(eventsAtExport.get(span)).to.equal(span.events.length);
      expectEventsOf(span, await entryFor(url));
    });

    it('should add the resource timing marks of an XHR by the time it is exported', async () => {
      const url = nextUrl();
      await sendXhr(url);

      const [span] = await endedSpans(1);
      expect(span.events).to.not.be.empty;
      expect(eventsAtExport.get(span)).to.equal(span.events.length);
      expectEventsOf(span, await entryFor(url));
    });

    it('should add the events of an XHR by the time it is exported when the performance buffer is full', async () => {
      performance.setResourceTimingBufferSize(0);
      const url = nextUrl();
      await sendXhr(url);

      const [span] = await endedSpans(1);
      expect(performance.getEntriesByName(url, 'resource')).to.have.lengthOf(0);
      expect(span.events).to.not.be.empty;
      expect(eventsAtExport.get(span)).to.equal(span.events.length);
      expectEventsOf(span, await entryFor(url));
    });

    it('should add the events once the entry arrives when it comes after the span ended', async () => {
      // Chromium records an empty-body fetch's entry after the instrumentation
      // ended the span.
      const url = nextUrl('/network-span-processor-empty');
      await fetch(url).then((response) => response.text());

      const [span] = await endedSpans(1);
      expect(eventsAtExport.get(span)).to.equal(0);
      const entry = await entryFor(url);
      await waitUntil(() => span.events.length > 0);
      expectEventsOf(span, entry);
    });

    it('should give each of two overlapping requests to one URL its own entry', async () => {
      const url = nextUrl();
      const first = fetch(url).then((response) => response.text());
      // Apart enough that the two entries' coarsened start times differ.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const second = fetch(url).then((response) => response.text());
      await Promise.all([first, second]);

      const spans = await endedSpans(2);
      await waitUntil(() => recorded(url).length >= 2);
      const entries = recorded(url).sort((a, b) => a.startTime - b.startTime);
      const byStart = [...spans].sort(
        (a, b) =>
          hrTimeToMilliseconds(a.startTime) - hrTimeToMilliseconds(b.startTime),
      );
      expect(entries).to.have.lengthOf(2);
      expectEventsOf(byStart[0], entries[0]);
      expectEventsOf(byStart[1], entries[1]);
    });

    it('should not give a span the entry of a request that started before it', async () => {
      const url = nextUrl();
      fetchInstrumentation.disable();
      await fetch(url).then((response) => response.text());
      await entryFor(url);
      fetchInstrumentation.enable({ tracerProvider });

      tracerProvider
        .getTracer('@opentelemetry/browser-instrumentation/fetch')
        .startSpan('GET', {
          attributes: { 'http.request.method': 'GET', 'url.full': url },
        })
        .end();
      await nextTask();

      const [span] = await endedSpans(1);
      expect(span.events).to.deep.equal([]);
    });

    it('should not give a span the entry of an XHR when it is a fetch span', async () => {
      const url = nextUrl();
      const span = tracerProvider
        .getTracer('@opentelemetry/browser-instrumentation/fetch')
        .startSpan('GET', {
          attributes: { 'http.request.method': 'GET', 'url.full': url },
        });
      await sendXhr(url);
      await entryFor(url);
      span.end();
      await nextTask();

      const spans = await endedSpans(2);
      const fetchSpan = spans.find(
        (ended) =>
          ended.instrumentationScope.name ===
          '@opentelemetry/browser-instrumentation/fetch',
      );
      expect(fetchSpan?.events).to.deep.equal([]);
    });

    it('should add no events to a span from another instrumentation', async () => {
      const url = nextUrl();
      const other = tracerProvider
        .getTracer('other-instrumentation')
        .startSpan('GET', {
          attributes: {
            'http.request.method': 'GET',
            'http.response.status_code': 200,
            'url.full': url,
          },
        });
      await fetch(url).then((response) => response.text());
      await entryFor(url);
      other.end();
      await nextTask();

      const spans = await endedSpans(2);
      const otherSpan = spans.find(
        (ended) => ended.instrumentationScope.name === 'other-instrumentation',
      );
      expect(otherSpan?.attributes['emb.type']).to.equal(
        'perf.network_request',
      );
      expect(otherSpan?.events).to.deep.equal([]);
    });

    it('should add no events to a span whose entry arrives more than a second after it ended', async () => {
      const url = nextUrl('/network-span-processor-empty');
      await fetch(url).then((response) => response.text());
      await endedSpans(1);
      perf.shift = 2000;

      const [span] = exporter.getFinishedSpans();
      await entryFor(url);
      await nextTask();
      expect(span.events).to.deep.equal([]);
    });

    it('should add no events after shutdown', async () => {
      const url = nextUrl('/network-span-processor-empty');
      await fetch(url).then((response) => response.text());
      const [span] = await endedSpans(1);
      await processor.shutdown();

      await entryFor(url);
      await nextTask();
      expect(span.events).to.deep.equal([]);
    });
  });
});

// The processor's clock, moved forward by shift to make a pending span look
// expired.
const shiftedPerformanceManager = () => {
  const manager = new OTelPerformanceManager();
  const getOffsetFromOrigin = manager.getOffsetFromOrigin;
  const shifted = Object.assign(manager, { shift: 0 });
  shifted.getOffsetFromOrigin = () => getOffsetFromOrigin() + shifted.shift;
  return shifted;
};
