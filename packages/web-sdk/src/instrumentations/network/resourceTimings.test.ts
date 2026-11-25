import type { Span } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import {
  addResourceTimingEvents,
  getResource,
  ResourceTimingTracker,
} from './resourceTimings.ts';
import type { ResourceTimingConfig } from './types.ts';

const { expect } = chai;

const CROSS_ORIGIN_URL = 'https://api.other-origin.example/data';
const SAME_ORIGIN_URL = new URL('/data', location.href).href;

const entry = (
  overrides: Partial<PerformanceResourceTiming>,
): PerformanceResourceTiming =>
  ({
    name: SAME_ORIGIN_URL,
    initiatorType: 'fetch',
    startTime: 100,
    fetchStart: 100,
    domainLookupStart: 0,
    domainLookupEnd: 0,
    connectStart: 0,
    secureConnectionStart: 0,
    connectEnd: 0,
    requestStart: 110,
    responseStart: 120,
    responseEnd: 130,
    ...overrides,
  }) as PerformanceResourceTiming;

describe('getResource', () => {
  it('returns the only entry for the URL inside the span', () => {
    const match = entry({});

    const result = getResource(
      SAME_ORIGIN_URL,
      90,
      140,
      [entry({ name: 'https://elsewhere.example/' }), match],
      new WeakSet(),
      'fetch',
    );

    expect(result).to.deep.equal({ mainRequest: match });
  });

  it('skips entries outside the span, of another initiator type, or already used', () => {
    const used = entry({});
    const result = getResource(
      SAME_ORIGIN_URL,
      90,
      140,
      [
        entry({ fetchStart: 80 }),
        entry({ responseEnd: 150 }),
        entry({ initiatorType: 'xmlhttprequest' }),
        used,
      ],
      new WeakSet([used]),
      'fetch',
    );

    expect(result).to.deep.equal({ mainRequest: undefined });
  });

  it('matches the initiator type case-insensitively', () => {
    const match = entry({ initiatorType: 'XMLHttpRequest' });

    const result = getResource(
      SAME_ORIGIN_URL,
      90,
      140,
      [match],
      new WeakSet(),
      'xmlhttprequest',
    );

    expect(result.mainRequest).to.equal(match);
  });

  it('returns the first matching entry of a same-origin request', () => {
    const later = entry({ fetchStart: 105, responseEnd: 135 });
    const earlier = entry({ fetchStart: 100, responseEnd: 130 });

    const result = getResource(
      SAME_ORIGIN_URL,
      90,
      140,
      [later, earlier],
      new WeakSet(),
      'fetch',
    );

    expect(result).to.deep.equal({ mainRequest: later });
  });

  it('splits a cross-origin request into its CORS preflight and main request', () => {
    const preflight = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 100,
      responseEnd: 110,
    });
    const mainRequest = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 112,
      responseEnd: 130,
    });

    const result = getResource(
      CROSS_ORIGIN_URL,
      90,
      140,
      [mainRequest, preflight],
      new WeakSet(),
      'fetch',
    );

    expect(result).to.deep.equal({
      corsPreFlightRequest: preflight,
      mainRequest,
    });
  });

  it('treats overlapping cross-origin entries as one request without a preflight', () => {
    const first = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 100,
      responseEnd: 120,
    });
    const overlapping = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 110,
      responseEnd: 130,
    });

    const result = getResource(
      CROSS_ORIGIN_URL,
      90,
      140,
      [first, overlapping],
      new WeakSet(),
      'fetch',
    );

    expect(result).to.deep.equal({ mainRequest: first });
  });

  it('picks the main request that ends closest to the span end', () => {
    const preflight = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 100,
      responseEnd: 105,
    });
    const farther = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 106,
      responseEnd: 115,
    });
    const closer = entry({
      name: CROSS_ORIGIN_URL,
      fetchStart: 107,
      responseEnd: 135,
    });

    const result = getResource(
      CROSS_ORIGIN_URL,
      90,
      140,
      [preflight, farther, closer],
      new WeakSet(),
      'fetch',
    );

    expect(result.mainRequest).to.equal(closer);
  });
});

describe('addResourceTimingEvents', () => {
  const addedEvents = (
    resource: PerformanceResourceTiming,
    ignoreNetworkEvents?: boolean,
  ) => {
    const addEvent = sinon.stub();
    addResourceTimingEvents(
      { addEvent } as unknown as Span,
      resource,
      ignoreNetworkEvents,
    );
    return addEvent.args;
  };

  it('adds the non-zero marks as events with their raw offsets, in order', () => {
    expect(
      addedEvents(entry({ connectStart: 104, connectEnd: 106 })),
    ).to.deep.equal([
      ['fetchStart', 100],
      ['connectStart', 104],
      ['connectEnd', 106],
      ['requestStart', 110],
      ['responseStart', 120],
      ['responseEnd', 130],
    ]);
  });

  it('keeps zero marks of an entry that starts at time origin', () => {
    expect(
      addedEvents(entry({ startTime: 0, fetchStart: 0 })).map(([name]) => name),
    ).to.deep.equal([
      'fetchStart',
      'domainLookupStart',
      'domainLookupEnd',
      'connectStart',
      'secureConnectionStart',
      'connectEnd',
      'requestStart',
      'responseStart',
      'responseEnd',
    ]);
  });

  it('adds nothing with ignoreNetworkEvents', () => {
    expect(addedEvents(entry({}), true)).to.be.empty;
  });
});

describe('ResourceTimingTracker', () => {
  let spanExporter: InMemorySpanExporter;
  let tracerProvider: TracerProvider;
  let clock: sinon.SinonFakeTimers;
  let now: sinon.SinonStub<[], number>;
  let resources: PerformanceResourceTiming[];
  let clearResourceTimings: sinon.SinonStub;

  beforeEach(() => {
    spanExporter = new InMemorySpanExporter();
    tracerProvider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
    });
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    now = sinon.stub(performance, 'now').returns(90);
    resources = [];
    sinon.stub(performance, 'getEntriesByType').callsFake(() => resources);
    clearResourceTimings = sinon.stub(performance, 'clearResourceTimings');
  });

  afterEach(() => {
    clock.restore();
    sinon.restore();
  });

  const createTracker = (
    config: ResourceTimingConfig = {},
    onClearResources?: () => void,
  ) =>
    new ResourceTimingTracker({
      initiatorType: 'fetch',
      getTracer: () => tracerProvider.getTracer('test'),
      getConfig: () => config,
      onClearResources,
    });

  const startSpan = (tracker: ResourceTimingTracker, url: string) => {
    const span = tracerProvider.getTracer('test').startSpan('GET');
    tracker.start(span, url);
    return span;
  };

  it('adds the events of the request after the wait, then calls finish', async () => {
    resources = [entry({})];
    const tracker = createTracker();
    const span = startSpan(tracker, SAME_ORIGIN_URL);
    const finish = sinon.spy(() => span.end());

    now.returns(140);
    tracker.end(span, finish);
    await clock.tickAsync(299);
    void expect(finish.called).to.be.false;
    await clock.tickAsync(1);

    void expect(finish.calledOnce).to.be.true;
    expect(
      spanExporter.getFinishedSpans()[0].events.map((event) => event.name),
    ).to.deep.equal([
      'fetchStart',
      'requestStart',
      'responseStart',
      'responseEnd',
    ]);
  });

  it('adds the CORS preflight of a cross-origin request as a child span', async () => {
    resources = [
      entry({ name: CROSS_ORIGIN_URL, fetchStart: 100, responseEnd: 105 }),
      entry({ name: CROSS_ORIGIN_URL, fetchStart: 110, responseEnd: 130 }),
    ];
    const tracker = createTracker();
    const span = startSpan(tracker, CROSS_ORIGIN_URL);

    now.returns(140);
    tracker.end(span, () => span.end());
    await clock.tickAsync(300);

    const [preflight, request] = spanExporter.getFinishedSpans();
    expect(preflight.name).to.equal('CORS Preflight');
    expect(preflight.parentSpanContext?.spanId).to.equal(
      request.spanContext().spanId,
    );
  });

  it('matches an entry to one request only', async () => {
    resources = [entry({})];
    const tracker = createTracker();
    const first = startSpan(tracker, SAME_ORIGIN_URL);
    const second = startSpan(tracker, SAME_ORIGIN_URL);

    now.returns(140);
    tracker.end(first, () => first.end());
    tracker.end(second, () => second.end());
    await clock.tickAsync(300);

    expect(
      spanExporter.getFinishedSpans().map((span) => span.events.length),
    ).to.deep.equal([4, 0]);
  });

  it('clears the resource timing buffer with clearTimingResources once no request is in flight', async () => {
    const tracker = createTracker({ clearTimingResources: true });
    const first = startSpan(tracker, SAME_ORIGIN_URL);
    const second = startSpan(tracker, SAME_ORIGIN_URL);
    tracker.drop(startSpan(tracker, SAME_ORIGIN_URL));

    tracker.end(first, () => first.end());
    await clock.tickAsync(300);
    void expect(clearResourceTimings.called).to.be.false;

    tracker.end(second, () => second.end());
    await clock.tickAsync(300);
    void expect(clearResourceTimings.calledOnce).to.be.true;
  });

  it('runs onClearResources after clearing the resource timing buffer', async () => {
    const onClearResources = sinon.spy();
    const tracker = createTracker(
      { clearTimingResources: true },
      onClearResources,
    );
    const span = startSpan(tracker, SAME_ORIGIN_URL);

    tracker.end(span, () => span.end());
    await clock.tickAsync(300);

    void expect(onClearResources.calledAfter(clearResourceTimings)).to.be.true;
  });

  it('forgets the requests in flight on dropAll, but not the ended ones', async () => {
    resources = [entry({})];
    const tracker = createTracker({ clearTimingResources: true });
    startSpan(tracker, SAME_ORIGIN_URL);
    const ended = startSpan(tracker, SAME_ORIGIN_URL);

    now.returns(140);
    tracker.end(ended, () => ended.end());
    tracker.dropAll();
    await clock.tickAsync(300);

    void expect(clearResourceTimings.calledOnce).to.be.true;
    expect(spanExporter.getFinishedSpans()[0].events).to.have.length(4);
  });

  it('keeps the resource timing buffer without clearTimingResources', async () => {
    const tracker = createTracker();
    const span = startSpan(tracker, SAME_ORIGIN_URL);

    tracker.end(span, () => span.end());
    await clock.tickAsync(300);

    void expect(clearResourceTimings.called).to.be.false;
  });
});
