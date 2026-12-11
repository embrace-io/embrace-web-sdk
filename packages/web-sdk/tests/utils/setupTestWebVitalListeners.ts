import * as sinon from 'sinon';
import { WEB_VITALS_ID_TO_LISTENER } from '../../src/instrumentations/web-vitals/WebVitalsInstrumentation/constants.ts';

export const setupTestWebVitalListeners = () => {
  const clsStub = sinon.stub();
  const fcpStub = sinon.stub();
  const lcpStub = sinon.stub();
  const inpStub = sinon.stub();
  const ttfbStub = sinon.stub();
  return {
    clsStub,
    fcpStub,
    lcpStub,
    inpStub,
    ttfbStub,
    listeners: {
      CLS: clsStub,
      FCP: fcpStub,
      LCP: lcpStub,
      INP: inpStub,
      TTFB: ttfbStub,
      FID: undefined,
    },
  };
};

const originalWebVitalListeners = { ...WEB_VITALS_ID_TO_LISTENER };

/** Points the SDK's own web-vitals entry points at stubs until `restoreTestWebVitalListeners()`. */
export const installTestWebVitalListeners = () => {
  const testWebVitalListeners = setupTestWebVitalListeners();
  Object.assign(WEB_VITALS_ID_TO_LISTENER, testWebVitalListeners.listeners);
  return testWebVitalListeners;
};

export const restoreTestWebVitalListeners = () => {
  Object.assign(WEB_VITALS_ID_TO_LISTENER, originalWebVitalListeners);
};
