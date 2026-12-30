import * as chai from 'chai';
import type { EmbracePerformanceResourceTiming } from './utils.ts';
import { isCacheRevalidated } from './utils.ts';

const { expect } = chai;

type ResourceSizes = Parameters<typeof isCacheRevalidated>[0];

// Values reported by Chromium 159, Firefox 159 and WebKit 27.2
const CASES: { name: string; resource: ResourceSizes; expected: boolean }[] = [
  {
    name: 'a Firefox revalidation, which reports the body size plus 300',
    resource: {
      transferSize: 1150,
      encodedBodySize: 850,
      deliveryType: 'cache',
      initiatorType: 'script',
      responseStatus: 200,
    },
    expected: true,
  },
  {
    name: 'a Chromium fetch revalidation',
    resource: {
      transferSize: 300,
      encodedBodySize: 508,
      deliveryType: 'cache',
      initiatorType: 'fetch',
      responseStatus: 200,
    },
    expected: true,
  },
  {
    name: 'a Chromium script revalidation, which reports no deliveryType',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'script',
      responseStatus: 200,
    },
    expected: true,
  },
  {
    name: 'a WebKit image revalidation, which has no responseStatus',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'img',
      responseStatus: undefined,
    },
    expected: true,
  },
  {
    name: 'a cache hit',
    resource: {
      transferSize: 0,
      encodedBodySize: 850,
      deliveryType: 'cache',
      initiatorType: 'script',
      responseStatus: 200,
    },
    expected: false,
  },
  {
    name: 'a WebKit cache hit',
    resource: {
      transferSize: 0,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'script',
      responseStatus: undefined,
    },
    expected: false,
  },
  {
    name: 'a downloaded resource',
    resource: {
      transferSize: 1150,
      encodedBodySize: 850,
      deliveryType: '',
      initiatorType: 'script',
      responseStatus: 200,
    },
    expected: false,
  },
  {
    name: 'a 204 response to fetch',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'fetch',
      responseStatus: 204,
    },
    expected: false,
  },
  {
    name: 'an empty 200 response to XMLHttpRequest',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'xmlhttprequest',
      responseStatus: 200,
    },
    expected: false,
  },
  {
    name: 'a beacon',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'beacon',
      responseStatus: undefined,
    },
    expected: false,
  },
  {
    name: 'a Firefox opaque image that passes Timing-Allow-Origin',
    resource: {
      transferSize: 300,
      encodedBodySize: 0,
      deliveryType: '',
      initiatorType: 'img',
      responseStatus: 0,
    },
    expected: false,
  },
];

const ELEMENT_FILES = ['script', 'style', 'image'];
const SCRIPT_FILES = ['fetch', 'xhr'];
const UNVALIDATED_FILES = ['cached', 'no-content', 'empty'];

const fileName = (entry: PerformanceEntry) =>
  new URL(entry.name).pathname.split('/').pop() ?? '';

const loadFrame = (src: string, token: string) =>
  new Promise<HTMLIFrameElement>((resolve, reject) => {
    const frame = document.createElement('iframe');
    const timeout = setTimeout(() => {
      reject(new Error(`${src} did not finish loading`));
    }, 10000);
    const onMessage = (event: MessageEvent) => {
      if (event.source === frame.contentWindow && event.data === token) {
        window.removeEventListener('message', onMessage);
        clearTimeout(timeout);
        resolve(frame);
      }
    };
    window.addEventListener('message', onMessage);
    frame.src = src;
    document.body.append(frame);
  });

const entryFor = (
  entries: EmbracePerformanceResourceTiming[],
  file: string,
): EmbracePerformanceResourceTiming => {
  const entry = entries.find((e) => fileName(e) === file);
  if (!entry) {
    throw new Error(`no resource entry for ${file}`);
  }
  return entry;
};

const resourceEntries = (frame: HTMLIFrameElement) => {
  const frameWindow = frame.contentWindow;
  if (!frameWindow) {
    throw new Error('the frame has no window');
  }
  return frameWindow.performance.getEntriesByType(
    'resource',
  ) as EmbracePerformanceResourceTiming[];
};

const readServerLog = async (
  base: string,
): Promise<Map<string, number | undefined>> => {
  const response = await fetch(`${base}log`);
  const log: { file: string; status: number }[] = await response.json();
  return new Map(log.map(({ file, status }) => [file, status]));
};

describe('isCacheRevalidated', () => {
  for (const { name, resource, expected } of CASES) {
    it(`should return ${expected} for ${name}`, () => {
      expect(isCacheRevalidated(resource)).to.equal(expected);
    });
  }

  describe('with responses from a real server', () => {
    let firstLoad: EmbracePerformanceResourceTiming[];
    let secondLoad: EmbracePerformanceResourceTiming[];
    let statuses: Map<string, number | undefined>;
    const frames: HTMLIFrameElement[] = [];

    before(async function () {
      this.timeout(30000);
      const token = Math.random().toString(36).slice(2);
      const base = `/__revalidation__/${token}/`;

      const first = await loadFrame(`${base}frame`, token);
      frames.push(first);
      firstLoad = resourceEntries(first);
      await readServerLog(base);
      // Chromium launched with --disable-web-security, as in the default test
      // config, reports every size as 0. The multi-browser config covers it
      if (firstLoad.every((entry) => entry.transferSize === 0)) {
        this.skip();
      }

      const second = await loadFrame(`${base}frame`, token);
      frames.push(second);
      secondLoad = resourceEntries(second);
      statuses = await readServerLog(base);
    });

    after(() => {
      for (const frame of frames) {
        frame.remove();
      }
    });

    it('should return false for every resource of the first load', () => {
      expect(firstLoad.map(fileName)).to.include.members([
        ...ELEMENT_FILES,
        ...SCRIPT_FILES,
        ...UNVALIDATED_FILES,
      ]);
      for (const entry of firstLoad) {
        expect(isCacheRevalidated(entry), fileName(entry)).to.equal(false);
      }
    });

    for (const file of ELEMENT_FILES) {
      it(`should return true for a revalidated ${file}`, () => {
        expect(statuses.get(file)).to.equal(304);
        expect(isCacheRevalidated(entryFor(secondLoad, file))).to.equal(true);
      });
    }

    for (const file of SCRIPT_FILES) {
      // WebKit reports a revalidated XMLHttpRequest with the values of an
      // empty 204 response, and does not revalidate fetch
      it(`should return true for a revalidated ${file} that reports deliveryType cache`, () => {
        const entry = entryFor(secondLoad, file);
        expect(isCacheRevalidated(entry)).to.equal(
          statuses.get(file) === 304 && entry.deliveryType === 'cache',
        );
      });
    }

    for (const file of UNVALIDATED_FILES) {
      it(`should return false for ${file}, which was not revalidated`, () => {
        expect(statuses.get(file)).to.not.equal(304);
        expect(isCacheRevalidated(entryFor(secondLoad, file))).to.equal(false);
      });
    }
  });
});
