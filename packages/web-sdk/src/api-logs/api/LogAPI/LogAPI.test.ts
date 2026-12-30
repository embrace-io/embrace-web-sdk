import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import type { LogManager } from '../../manager/index.ts';
import { ProxyLogManager } from '../../manager/index.ts';
import type { LogAPIInstance } from './LogAPI.ts';
import { LogAPI } from './LogAPI.ts';

chai.use(sinonChai);
const { expect } = chai;

afterEach(() => {
  sinon.restore();
  LogAPI.resetInstance();
});

describe('LogAPI', () => {
  let logAPI: LogAPIInstance;

  beforeEach(() => {
    logAPI = LogAPI.getInstance();
  });

  it('should return the same instance', () => {
    const instance1 = LogAPI.getInstance();
    const instance2 = LogAPI.getInstance();
    expect(instance1).to.equal(instance2);
  });

  it('should return the global log manager', () => {
    const logAPI = LogAPI.getInstance();
    const logManager: LogManager = {
      // Mock implementation of LogManager
      message: sinon.stub(),
      logException: sinon.stub(),
      logConversion: sinon.stub(),
    };
    logAPI.setGlobalLogManager(logManager);
    const result = logAPI.getLogManager();
    expect(result).to.be.instanceOf(ProxyLogManager);
    expect((result as ProxyLogManager).getDelegate()).to.equal(logManager);
  });

  it('should forward calls to the log manager', () => {
    const mockLogManager: LogManager = {
      // Mock implementation of LogManager
      message: sinon.stub(),
      logException: sinon.stub(),
      logConversion: sinon.stub(),
    };
    logAPI.setGlobalLogManager(mockLogManager);

    logAPI.message('This is an info log', 'info', {
      attributes: { key: 'value' },
    });
    expect(mockLogManager.message).to.have.been.calledOnceWith(
      'This is an info log',
      'info',
      {
        attributes: { key: 'value' },
      },
    );

    const ts = Date.now();
    const err = new Error();
    logAPI.logException(err, {
      handled: true,
      attributes: { key: 'value' },
      timestamp: ts,
    });
    expect(mockLogManager.logException).to.have.been.calledOnceWith(err, {
      handled: true,
      attributes: { key: 'value' },
      timestamp: ts,
    });

    logAPI.logConversion('checkout', { total: 99.5 });
    expect(mockLogManager.logConversion).to.have.been.calledOnceWith(
      'checkout',
      { total: 99.5 },
    );
  });
});
