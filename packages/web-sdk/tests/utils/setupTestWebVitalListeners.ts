import * as sinon from 'sinon';
import { WebVitalsInstrumentation } from '../../src/instrumentations/web-vitals/index.ts';
import type { WebVitalListeners } from '../../src/instrumentations/web-vitals/WebVitalsInstrumentation/types.ts';

let listenersStub: sinon.SinonStub | undefined;

/** Points every WebVitalsInstrumentation at stub entry points until `restoreTestWebVitalListeners()`. */
export const installTestWebVitalListeners = () => {
  const clsStub = sinon.stub();
  const fcpStub = sinon.stub();
  const lcpStub = sinon.stub();
  const inpStub = sinon.stub();
  const ttfbStub = sinon.stub();
  const listeners: WebVitalListeners = {
    CLS: clsStub,
    FCP: fcpStub,
    LCP: lcpStub,
    INP: inpStub,
    TTFB: ttfbStub,
  };
  listenersStub?.restore();
  listenersStub = sinon
    .stub(
      WebVitalsInstrumentation.prototype as unknown as {
        listeners: WebVitalListeners;
      },
      'listeners',
    )
    .get(() => listeners);
  return { clsStub, fcpStub, lcpStub, inpStub, ttfbStub, listeners };
};

export const restoreTestWebVitalListeners = () => {
  listenersStub?.restore();
  listenersStub = undefined;
};
