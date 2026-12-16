import * as chai from 'chai';
import { getResourceTimingMarks } from './addSpanNetworkEvents.ts';

const { expect } = chai;

const resourceEntry = (timing: Partial<Record<string, number>> = {}) => ({
  startTime: 100,
  fetchStart: 100,
  domainLookupStart: 101,
  domainLookupEnd: 102,
  connectStart: 103,
  secureConnectionStart: 0,
  connectEnd: 105,
  requestStart: 106,
  responseStart: 107,
  responseEnd: 108,
  ...timing,
});

describe('getResourceTimingMarks', () => {
  it('returns every recorded mark of a plain HTTP request, without secureConnectionStart', () => {
    expect(getResourceTimingMarks(resourceEntry())).to.deep.equal([
      { name: 'fetchStart', offset: 100 },
      { name: 'domainLookupStart', offset: 101 },
      { name: 'domainLookupEnd', offset: 102 },
      { name: 'connectStart', offset: 103 },
      { name: 'connectEnd', offset: 105 },
      { name: 'requestStart', offset: 106 },
      { name: 'responseStart', offset: 107 },
      { name: 'responseEnd', offset: 108 },
    ]);
  });

  it('includes secureConnectionStart for a TLS request', () => {
    expect(
      getResourceTimingMarks(resourceEntry({ secureConnectionStart: 104 })).map(
        ({ name }) => name,
      ),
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

  it('leaves out the marks a cross-origin entry hides', () => {
    expect(
      getResourceTimingMarks(
        resourceEntry({
          domainLookupStart: 0,
          domainLookupEnd: 0,
          connectStart: 0,
          connectEnd: 0,
          requestStart: 0,
          responseStart: 0,
        }),
      ),
    ).to.deep.equal([
      { name: 'fetchStart', offset: 100 },
      { name: 'responseEnd', offset: 108 },
    ]);
  });

  it('keeps the zero marks of a navigation entry, except secureConnectionStart', () => {
    expect(
      getResourceTimingMarks(
        resourceEntry({ startTime: 0, fetchStart: 0, domainLookupStart: 0 }),
      ).map(({ name }) => name),
    ).to.deep.equal([
      'fetchStart',
      'domainLookupStart',
      'domainLookupEnd',
      'connectStart',
      'connectEnd',
      'requestStart',
      'responseStart',
      'responseEnd',
    ]);
  });
});
