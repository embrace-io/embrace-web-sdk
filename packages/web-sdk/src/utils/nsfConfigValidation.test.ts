import { CompositePropagator } from '@opentelemetry/core';
import * as chai from 'chai';
import {
  InMemoryDiagLogger,
  NOT_SAMPLED_UUID,
  SAMPLED_UUID,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../tests/utils/index.ts';
import { EmbraceSDKFeaturesManager } from '../managers/index.ts';
import { nsfConfigValidation } from './nsfConfigValidation.ts';

const { expect } = chai;

describe('nsfConfigValidation', () => {
  let diag: InMemoryDiagLogger;

  beforeEach(() => {
    diag = new InMemoryDiagLogger();
  });

  it('should return false if the feature is turned off through dynamic configuration', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: NOT_SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs().length).to.equal(0);
  });

  it('should return false if the feature is off through the block config', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: true,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs().length).to.equal(0);
  });

  it('should return true if the feature is on and the config is valid', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
      }),
    ).to.equal(true);
    expect(diag.getWarnLogs().length).to.equal(0);
  });

  it('should warn about not registering globally', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: false,
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs()).to.deep.equal([
      'Network span forwarding cannot be used when `registerGlobally` is set to false. Turning off network span forwarding.',
    ]);
  });

  it('should warn when a custom propagator is set', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        propagator: new CompositePropagator(),
        registerGlobally: true,
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs()).to.deep.equal([
      'Network span forwarding cannot be used alongside a custom `propagator`. Turning off network span forwarding.',
    ]);
  });

  it('should warn when the fetch and xhr instrumentations are turned off', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
        defaultInstrumentationConfig: {
          xhr: { enabled: false },
          fetch: { enabled: false },
        },
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs()).to.deep.equal([
      'Network span forwarding cannot be used when both the fetch and xhr instrumentations are turned off. Turning off network span forwarding.',
    ]);
  });

  it('should consider the configuration valid when only the xhr instrumentation is turned off', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
        defaultInstrumentationConfig: {
          xhr: { enabled: false },
        },
      }),
    ).to.equal(true);
    expect(diag.getWarnLogs()).to.deep.equal([]);
  });

  it('should consider the configuration valid when only the fetch instrumentation is turned off', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        registerGlobally: true,
        defaultInstrumentationConfig: {
          fetch: { enabled: false },
        },
      }),
    ).to.equal(true);
    expect(diag.getWarnLogs()).to.deep.equal([]);
  });

  it('should warn when there are multiple configuration issues', () => {
    const featureManager = new EmbraceSDKFeaturesManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      deviceId: SAMPLED_UUID,
      blockNetworkSpanForwarding: false,
    });

    expect(
      nsfConfigValidation({
        diag,
        featureManager,
        propagator: new CompositePropagator(),
        registerGlobally: false,
      }),
    ).to.equal(false);
    expect(diag.getWarnLogs()).to.deep.equal([
      'Network span forwarding cannot be used when `registerGlobally` is set to false. Turning off network span forwarding.',
      'Network span forwarding cannot be used alongside a custom `propagator`. Turning off network span forwarding.',
    ]);
  });
});
