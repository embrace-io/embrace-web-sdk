import type { DiagLogger } from '@opentelemetry/api';
import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import { withConsoleOnReentry } from './index.ts';

chai.use(sinonChai);

const { expect } = chai;

const LEVELS = ['error', 'warn', 'info', 'debug', 'verbose'] as const;

describe('withConsoleOnReentry', () => {
  it('forwards every level with its arguments', () => {
    const logger: DiagLogger = {
      error: sinon.spy(),
      warn: sinon.spy(),
      info: sinon.spy(),
      debug: sinon.spy(),
      verbose: sinon.spy(),
    };
    const wrapped = withConsoleOnReentry(logger);

    for (const level of LEVELS) {
      wrapped[level](`${level} message`, 1, 'two');
      expect(logger[level]).to.have.been.calledOnceWithExactly(
        `${level} message`,
        1,
        'two',
      );
    }
  });

  it('does not call the logger again from inside its own call', () => {
    let wrapped: DiagLogger | undefined;
    const error = sinon.spy((message: string) => {
      wrapped?.error(`nested ${message}`);
    });
    wrapped = withConsoleOnReentry({
      error,
      warn: () => {},
      info: () => {},
      debug: () => {},
      verbose: () => {},
    });

    expect(() => wrapped?.error('outer')).to.not.throw();
    expect(error).to.have.been.calledOnceWithExactly('outer');
  });

  it('forwards to the logger again after a call that threw', () => {
    const error = sinon.stub().onFirstCall().throws(new Error('logger failed'));
    const wrapped = withConsoleOnReentry({
      error,
      warn: () => {},
      info: () => {},
      debug: () => {},
      verbose: () => {},
    });

    expect(() => wrapped.error('first')).to.throw('logger failed');
    wrapped.error('second');
    expect(error).to.have.been.calledTwice;
    expect(error.secondCall).to.have.been.calledWithExactly('second');
  });
});
