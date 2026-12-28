import { expect } from 'chai';
import {
  setupTestStorage,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../tests/utils/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
  EmbraceLogManager,
  EmbraceUserSessionManager,
} from '../managers/index.ts';
import { OTelPerformanceManager } from '../utils/index.ts';
import { log } from './logAPI.ts';

describe('logAPI', () => {
  it('should export a log instance with expected methods', () => {
    expect(log).to.have.property('message');
    expect(log).to.have.property('logException');
    expect(log).to.have.property('logConversion');
    expect(log).to.have.property('setGlobalLogManager');
  });

  describe('incorrect usage', () => {
    let manager: EmbraceLogManager;

    type IncorrectUsageTest = {
      name: string;
      invocation: () => unknown;
    };

    const tests: IncorrectUsageTest[] = [
      {
        name: 'message',
        // @ts-expect-error
        invocation: () => log.message('foo', null),
      },
      {
        name: 'logConversion',
        // @ts-expect-error
        invocation: () => log.logConversion(undefined, null),
      },
    ];

    beforeEach(() => {
      const limitManager = new EmbraceLimitManager({ ...DEFAULT_LIMITS });
      const storage = setupTestStorage();
      const perf = new OTelPerformanceManager();
      manager = new EmbraceLogManager({
        userSessionManager: new EmbraceUserSessionManager({
          dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
          limitManager,
          perf,
          storage,
          visibilityDoc: window.document,
        }),
        limitManager,
        storage,
        visibilityDoc: window.document,
      });
      log.setGlobalLogManager(manager);
    });

    tests.forEach((test) => {
      it(`${test.name} should handle incorrect usage`, async () => {
        expect(() => {
          test.invocation();
        }).to.not.throw();
      });
    });
  });
});
