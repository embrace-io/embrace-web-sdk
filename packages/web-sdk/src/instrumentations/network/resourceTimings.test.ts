import type { Span } from '@opentelemetry/api';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { addResourceTimingEvents, getResource } from './resourceTimings.ts';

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
