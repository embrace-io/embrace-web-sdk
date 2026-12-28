import { SeverityNumber } from '@opentelemetry/api';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import {
  ATTR_EXCEPTION_MESSAGE,
  ATTR_EXCEPTION_STACKTRACE,
  ATTR_EXCEPTION_TYPE,
} from '@opentelemetry/semantic-conventions';
import * as chai from 'chai';
import sinonChai from 'sinon-chai';
import {
  FailingStorage,
  InMemoryDiagLogger,
  setupTestLogExporter,
  setupTestStorage,
  setupTestTraceExporter,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../../tests/utils/index.ts';
import type { VisibilityStateDocument } from '../../common/index.ts';
import {
  KEY_EMB_ERROR_LOG_COUNT,
  KEY_EMB_JS_FILE_BUNDLE_IDS,
  KEY_EMB_UNHANDLED_EXCEPTIONS_COUNT,
} from '../../constants/attributes.ts';
import {
  KEY_EMB_EXCEPTION_HANDLING,
  KEY_EMB_JS_EXCEPTION_STACKTRACE,
  KEY_EMB_TYPE,
} from '../../constants/index.ts';
import type { PerformanceManager } from '../../utils/index.ts';
import {
  GLOBAL_CONFIG,
  NamespacedStorage,
  OTelPerformanceManager,
} from '../../utils/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
} from '../EmbraceLimitManager/index.ts';
import type { UserSessionManagerInternal } from '../EmbraceUserSessionManager/index.ts';
import { EmbraceUserSessionManager } from '../EmbraceUserSessionManager/index.ts';
import { EmbraceLogManager } from './EmbraceLogManager.ts';

chai.use(sinonChai);
const { expect } = chai;

class MyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MyErrorName';
  }
}

describe('EmbraceLogManager', () => {
  let manager: EmbraceLogManager;
  let memoryExporter: InMemoryLogRecordExporter;
  let spanExporter: InMemorySpanExporter;
  let perf: PerformanceManager;
  let userSessionManager: UserSessionManagerInternal;
  let limitManager: EmbraceLimitManager;
  let diag: InMemoryDiagLogger;
  let storage: NamespacedStorage;

  before(() => {
    memoryExporter = setupTestLogExporter();
    spanExporter = setupTestTraceExporter();
  });

  beforeEach(() => {
    memoryExporter.reset();
    perf = new OTelPerformanceManager();
    diag = new InMemoryDiagLogger();
    limitManager = new EmbraceLimitManager({
      diag,
      ...DEFAULT_LIMITS,
      maxAllowed: {
        ...DEFAULT_LIMITS.maxAllowed,
        error_log: 20,
        warning_log: 4,
        exception: 3,
      },
      maxLength: {
        ...DEFAULT_LIMITS.maxLength,
        info_log: 60,
        exception: 50,
        log_attribute_key: 10,
        log_attribute_value: 12,
        exception_attribute_key: 10,
        exception_attribute_value: 12,
      },
      maxAttributes: {
        ...DEFAULT_LIMITS.maxAttributes,
        error_log: 2,
        exception: 3,
      },
    });

    storage = setupTestStorage();
    userSessionManager = new EmbraceUserSessionManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      limitManager,
      perf,
      storage,
      visibilityDoc: window.document,
    });
    manager = new EmbraceLogManager({
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc: window.document,
    });
  });

  afterEach(() => {
    memoryExporter.reset();
    spanExporter.reset();
  });

  it('should initialize a EmbraceLogManager', () => {
    expect(manager).to.be.instanceOf(EmbraceLogManager);
  });

  it('should reject whitespace-only messages', () => {
    const testDiag = new InMemoryDiagLogger();
    const testManager = new EmbraceLogManager({
      diag: testDiag,
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc: window.document,
    });

    testManager.message('   ', 'info');
    testManager.message('\t\n', 'error');

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(0);

    const warningLogs = testDiag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(2);
    expect(warningLogs[0]).to.equal('Message must be a non-empty string');
  });

  it('should reject invalid severity', () => {
    const testDiag = new InMemoryDiagLogger();
    const testManager = new EmbraceLogManager({
      diag: testDiag,
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc: window.document,
    });

    // @ts-expect-error testing invalid severity
    testManager.message('test message', 'debug');
    // @ts-expect-error testing invalid severity
    testManager.message('test message', 'critical');

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(0);

    const warningLogs = testDiag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(2);
    expect(warningLogs[0]).to.equal('Severity must be info, warning, or error');
  });

  it('should reject arrays passed as message attributes', () => {
    const testDiag = new InMemoryDiagLogger();
    const testManager = new EmbraceLogManager({
      diag: testDiag,
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc: window.document,
    });

    testManager.message('test message', 'info', {
      // @ts-expect-error testing invalid attributes
      attributes: ['foo', 'bar'],
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);

    // Should still log but with empty attributes (array rejected)
    expect(finishedLogs[0].attributes).to.not.have.property('0');
    expect(finishedLogs[0].attributes).to.not.have.property('1');

    const warningLogs = testDiag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(1);
    expect(warningLogs[0]).to.equal('attributes must be a plain object');
  });

  it('should reject arrays passed as exception attributes', () => {
    const testDiag = new InMemoryDiagLogger();
    const testManager = new EmbraceLogManager({
      diag: testDiag,
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc: window.document,
    });

    testManager.logException(new Error('test'), {
      // @ts-expect-error testing invalid attributes
      attributes: ['foo', 'bar'],
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);

    // Should still log but with empty attributes (array rejected)
    expect(finishedLogs[0].attributes).to.not.have.property('0');
    expect(finishedLogs[0].attributes).to.not.have.property('1');

    const warningLogs = testDiag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(1);
    expect(warningLogs[0]).to.equal('attributes must be a plain object');
  });

  it('should name the message log record', () => {
    manager.message('a message', 'info');

    const [log] = memoryExporter.getFinishedLogRecords();
    expect(log.eventName).to.equal('emb-log');
  });

  it('should name the exception log record', () => {
    manager.logException(new Error('boom'));

    const [log] = memoryExporter.getFinishedLogRecords();
    expect(log.eventName).to.equal('emb-exception');
  });

  it('should log an info log without stacktrace', () => {
    expect(() => {
      manager.message(
        'this is an info log without stacktrace and one attribute',
        'info',
        {
          attributes: {
            attr_key: 'attr value',
          },
        },
      );
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal(
      'this is an info log without stacktrace and one attribute',
    );
    expect(log.severityNumber).to.be.equal(SeverityNumber.INFO);
    expect(log.severityText).to.be.equal('INFO');

    expect(log.attributes).to.have.property('attr_key', 'attr value');
    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
    expect(log.attributes).to.not.have.property(
      KEY_EMB_JS_EXCEPTION_STACKTRACE,
    );
  });

  it('should log a warning log with stacktrace', () => {
    expect(() => {
      manager.message('this is a warning log with stacktrace', 'warning', {
        attributes: {
          attr_key: 'attr value',
        },
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is a warning log with stacktrace');
    expect(log.severityNumber).to.be.equal(SeverityNumber.WARN);
    expect(log.severityText).to.be.equal('WARNING');

    expect(log.attributes).to.have.property('attr_key', 'attr value');
    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
    expect(log.attributes).to.have.property(KEY_EMB_JS_EXCEPTION_STACKTRACE);
  });

  it('should log a warning log without stacktrace', () => {
    expect(() => {
      manager.message('this is a warning log with stacktrace', 'warning', {
        includeStacktrace: false,
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is a warning log with stacktrace');
    expect(log.severityNumber).to.be.equal(SeverityNumber.WARN);
    expect(log.severityText).to.be.equal('WARNING');
    expect(log.attributes).to.deep.equal({
      [KEY_EMB_TYPE]: 'sys.log',
      'emb.state': 'foreground',
    });
  });

  it('should log a warning log without stacktrace and attributes', () => {
    expect(() => {
      manager.message('this is a warning log with stacktrace', 'warning', {
        attributes: {
          attr_key: 'attr value',
        },
        includeStacktrace: false,
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is a warning log with stacktrace');
    expect(log.severityNumber).to.be.equal(SeverityNumber.WARN);
    expect(log.severityText).to.be.equal('WARNING');
    expect(log.attributes).to.deep.equal({
      [KEY_EMB_TYPE]: 'sys.log',
      attr_key: 'attr value',
      'emb.state': 'foreground',
    });
  });

  it('should log an error log with stacktrace', () => {
    GLOBAL_CONFIG._EmbraceFileBundleIDs = {
      'Error\n at file1.js:1:169': 'b350cbb4-6d53-4a3a-aa3e-29ebbc39b11c',
    };
    expect(() => {
      manager.message('this is an error log with stacktrace', 'error', {
        attributes: {
          attr_key: 'attr value',
        },
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an error log with stacktrace');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');

    expect(log.attributes).to.have.property('attr_key', 'attr value');
    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
    expect(log.attributes).to.have.property(KEY_EMB_JS_EXCEPTION_STACKTRACE);
  });

  it('should log an error log with default options', () => {
    expect(() => {
      manager.message('this is an error log with stacktrace', 'error');
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an error log with stacktrace');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');

    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
    expect(log.attributes).to.have.property(KEY_EMB_JS_EXCEPTION_STACKTRACE);
    expect(log.attributes).to.have.property(
      KEY_EMB_JS_FILE_BUNDLE_IDS,
      '{"Error\\n at file1.js:1:169":"b350cbb4-6d53-4a3a-aa3e-29ebbc39b11c"}',
    );
    expect(log.attributes).to.have.property('emb.state', 'foreground');
    expect(Object.keys(log.attributes)).to.have.lengthOf(4);
  });

  it('should log an exception with stacktrace', () => {
    expect(() => {
      manager.logException(new Error('this is an exception'), {
        attributes: {
          attr_key: 'attr value',
        },
        timestamp: perf.getNow(),
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');
    expect(log.attributes).to.have.property('exception.stacktrace');
    expect(log.attributes).to.containSubset({
      attr_key: 'attr value',
      'emb.type': 'sys.exception',
      'emb.exception_handling': 'handled',
      'exception.type': 'Error',
      'exception.name': 'Error',
      'exception.message': 'this is an exception',
      'exception.stacktrace': log.attributes['exception.stacktrace'],
      'emb.exception_cause': '',
      'emb.state': 'foreground',
    });
  });

  it('should log an exception with attributes', () => {
    expect(() => {
      manager.logException(new Error('this is an exception'), {
        attributes: {
          attr_key: 'attr value',
        },
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');

    expect(log.attributes).to.have.property('attr_key', 'attr value');
    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
    expect(log.attributes).to.have.property(
      KEY_EMB_EXCEPTION_HANDLING,
      'handled',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Error');
    expect(log.attributes).to.have.property('exception.name', 'Error');
    expect(log.attributes).to.have.property(
      ATTR_EXCEPTION_MESSAGE,
      'this is an exception',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
  });

  it('should log an exception whose attribute value cannot be converted to a string', () => {
    const unconvertible: unknown = Object.create(null);

    expect(() => {
      manager.logException(new Error('this is an exception'), {
        attributes: { attr_key: unconvertible as string },
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    // '[object Object]' cut to the 12-character value limit set above
    expect(finishedLogs[0].attributes).to.have.property(
      'attr_key',
      '[object Obje',
    );
  });

  it('should log a message whose attribute value cannot be converted to a string', () => {
    const unconvertible: unknown = Object.create(null);

    expect(() => {
      manager.message('this is a message', 'info', {
        attributes: { attr_key: unconvertible as string },
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    // '[object Object]' cut to the 12-character value limit set above
    expect(finishedLogs[0].attributes).to.have.property(
      'attr_key',
      '[object Obje',
    );
  });

  it('should log undefined and null attribute values as empty strings', () => {
    manager.logException(new Error('this is an exception'), {
      // A JavaScript caller can pass null.
      attributes: { undef_key: undefined, null_key: null as unknown as string },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    expect(finishedLogs[0].attributes).to.have.property('undef_key', '');
    expect(finishedLogs[0].attributes).to.have.property('null_key', '');
  });

  it('should log a thrown value that can be neither serialized nor converted to a string', () => {
    const thrown: Record<string, unknown> = Object.create(null);
    thrown['self'] = thrown;

    expect(() => {
      manager.logException(thrown);
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    expect(finishedLogs[0].body).to.equal('[object Object]');
    expect(finishedLogs[0].attributes).to.have.property(
      ATTR_EXCEPTION_MESSAGE,
      '[object Object]',
    );
    expect(finishedLogs[0].attributes).to.have.property(
      ATTR_EXCEPTION_TYPE,
      'object',
    );
  });

  it('should not throw when emitting a log record throws', () => {
    // As on a browser without Object.hasOwn, which OpenTelemetry JS 3 calls for every attribute.
    const throwingLoggerProvider = {
      getLogger: () => ({
        emit: () => {
          throw new TypeError('Object.hasOwn is not a function');
        },
      }),
    };
    const diagLogger = new InMemoryDiagLogger();
    const manager = new EmbraceLogManager({
      diag: diagLogger,
      userSessionManager,
      limitManager,
      loggerProvider: throwingLoggerProvider as unknown as LoggerProvider,
      storage,
      visibilityDoc: window.document,
    });

    expect(() => {
      manager.logException(new Error('this is an exception'));
      manager.message('this is a message', 'error');
    }).to.not.throw();
    expect(diagLogger.getErrorLogs()).to.deep.equal([
      'failed to log an exception',
      'failed to log a message',
    ]);
  });

  it('should log an exception from a custom Error class', () => {
    expect(() => {
      manager.logException(new MyError('this is an exception'));
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');

    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
    expect(log.attributes).to.have.property(
      KEY_EMB_EXCEPTION_HANDLING,
      'handled',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'MyError');
    expect(log.attributes).to.have.property('exception.name', 'MyErrorName');
    expect(log.attributes).to.have.property(
      ATTR_EXCEPTION_MESSAGE,
      'this is an exception',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
  });

  it('should log an exception with default options', () => {
    expect(() => {
      manager.logException(new Error('this is an exception'));
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');
    void expect(hrTimeToMilliseconds(log.hrTime)).to.be.lessThanOrEqual(
      perf.getNow(),
    );

    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
    expect(log.attributes).to.have.property(
      KEY_EMB_EXCEPTION_HANDLING,
      'handled',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Error');
    expect(log.attributes).to.have.property('exception.name', 'Error');
    expect(log.attributes).to.have.property(
      ATTR_EXCEPTION_MESSAGE,
      'this is an exception',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
  });

  it('should allow logging an exception has unhandled', () => {
    expect(() => {
      manager.logException(new Error('this is an exception'), {
        handled: false,
      });
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');
    void expect(hrTimeToMilliseconds(log.hrTime)).to.be.lessThanOrEqual(
      perf.getNow(),
    );

    expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
    expect(log.attributes).to.have.property(
      KEY_EMB_EXCEPTION_HANDLING,
      'unhandled',
    );
    expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Error');
    expect(log.attributes).to.have.property('exception.name', 'Error');
  });

  it('should report counts of logging on the active session part span', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    // Error logs should be counted
    manager.message('this is an error log', 'error');
    manager.message('this is another error log', 'error');

    // Other severities should not
    manager.message('this is a warning log', 'warning');
    manager.message('this is an info log', 'info');

    // Unhandled exceptions should be counted
    manager.logException(new Error('this is an exception'), { handled: false });
    manager.logException(new Error('this is another exception'), {
      handled: false,
    });
    manager.logException(new Error('this is a third exception'), {
      handled: false,
    });

    // Handled exceptions should not
    manager.logException(new Error('this is a handled exception'), {
      handled: true,
    });

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.attributes[KEY_EMB_ERROR_LOG_COUNT]).to.be.equal(2);
    expect(
      sessionSpan.attributes[KEY_EMB_UNHANDLED_EXCEPTIONS_COUNT],
    ).to.be.equal(3);
  });

  it('should handle report counts of logging when there is no active session part span', () => {
    expect(() => {
      manager.message('this is an error log', 'error');
      manager.logException(new Error('this is an exception'), {
        handled: false,
      });
    }).to.not.throw();

    userSessionManager.startSessionPartInternal({ reason: 'init' });
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.attributes).not.to.have.property(
      KEY_EMB_ERROR_LOG_COUNT,
    );
    expect(sessionSpan.attributes).not.to.have.property(
      KEY_EMB_UNHANDLED_EXCEPTIONS_COUNT,
    );
  });

  it('should limit the amount of logs per severity per session', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    for (let i = 0; i < 10; i++) {
      manager.message('this is a warning log', 'warning');
    }

    for (let i = 0; i < 10; i++) {
      manager.message('this is an error log', 'error');
    }

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(14);

    // The warning logs should be limited
    for (let i = 0; i < 4; i++) {
      expect(finishedLogs[i].body).to.equal('this is a warning log');
    }

    // All the error logs should be available
    for (let i = 4; i < 14; i++) {
      expect(finishedLogs[i].body).to.equal('this is an error log');
    }

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes['emb.app.applied_limit.warning_log.drop.count'],
    ).to.be.equal(6);
    expect(sessionSpan.attributes).not.to.have.property(
      'emb.app.applied_limit.error_log.drop.count',
    );

    const warningLogs = diag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(6);
    for (let i = 0; i < warningLogs.length; i++) {
      expect(warningLogs[i]).to.equal(
        'disallowing warning_log because the maximum number of 4 has already been reached for this session',
      );
    }

    // A new session should reset the limit
    memoryExporter.reset();
    userSessionManager.startSessionPartInternal({ reason: 'init' });
    manager.message('this is a warning log', 'warning');
    const nextSessionFinishedLogs = memoryExporter.getFinishedLogRecords();
    expect(nextSessionFinishedLogs).to.have.lengthOf(1);
    expect(nextSessionFinishedLogs[0].body).to.equal('this is a warning log');
  });

  it('should truncate log messages', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.message('this is an info log', 'info');
    manager.message(
      'this is an info log which has a message longer than the allowed maximum length',
      'info',
    );

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(2);
    expect(finishedLogs[0].body).to.equal('this is an info log');
    expect(finishedLogs[1].body).to.equal(
      'this is an info log which has a message longer than the allo',
    );

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.info_log.truncate_string.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(1);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating info_log because it is longer than 60 characters: "this is an info log which has a message longer than the allowed maximum length"',
    );
  });

  it('should truncate log messages longer than 4000 characters with the default limits', () => {
    const defaultLimitManager = new EmbraceLimitManager({
      diag,
      ...DEFAULT_LIMITS,
    });
    const defaultLimitLogManager = new EmbraceLogManager({
      userSessionManager,
      limitManager: defaultLimitManager,
      storage,
      visibilityDoc: window.document,
    });
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    const maxLengthMessage = 'a'.repeat(4000);
    for (const severity of ['info', 'warning', 'error'] as const) {
      defaultLimitLogManager.message(maxLengthMessage, severity);
      defaultLimitLogManager.message(`${maxLengthMessage}b`, severity);
    }

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(6);
    for (const finishedLog of finishedLogs) {
      expect(finishedLog.body).to.equal(maxLengthMessage);
    }
    expect(diag.getWarnLogs()).to.have.lengthOf(3);
  });

  it('should truncate the number of log attributes', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.message('this is an error log', 'error', {
      attributes: {
        key1: '1',
        key2: '2',
      },
    });

    manager.message('this is an error log with truncated attributes', 'error', {
      attributes: {
        key1: '1',
        key2: '2',
        key3: '3',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(2);
    expect(finishedLogs[0].body).to.equal('this is an error log');
    expect(finishedLogs[1].body).to.equal(
      'this is an error log with truncated attributes',
    );

    expect(finishedLogs[0].attributes['key1']).to.be.equal('1');
    expect(finishedLogs[0].attributes['key2']).to.be.equal('2');

    expect(finishedLogs[1].attributes['key1']).to.be.equal('1');
    expect(finishedLogs[1].attributes['key2']).to.be.equal('2');
    // Seems to be deterministic that this is always the one to be removed, adding sorting if the test becomes flaky
    expect(finishedLogs[1].attributes).not.to.have.property('key3');

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.error_log.truncate_attributes.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(1);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating error_log attributes because there are more than 2 set',
    );
  });

  it('should truncate the key and value of a log attribute', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.message('this is an error log', 'error', {
      attributes: {
        'a-very-long-log-attribute-key': 'a-very-long-log-attribute-value',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    expect(finishedLogs[0].body).to.equal('this is an error log');

    expect(finishedLogs[0].attributes['a-very-lon']).to.be.equal(
      'a-very-long-',
    );

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.log_attribute_key.truncate_string.count'
      ],
    ).to.be.equal(1);
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.log_attribute_value.truncate_string.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(2);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating log_attribute_key because it is longer than 10 characters: "a-very-long-log-attribute-key"',
    );
    expect(diag.getWarnLogs()[1]).to.equal(
      'truncating log_attribute_value because it is longer than 12 characters: "a-very-long-log-attribute-value"',
    );
  });

  it('should limit the amount of exceptions per session', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    for (let i = 0; i < 10; i++) {
      manager.logException(new Error('this is an exception'));
    }

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(3);

    for (let i = 0; i < 3; i++) {
      expect(finishedLogs[i].body).to.equal('this is an exception');
    }

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes['emb.app.applied_limit.exception.drop.count'],
    ).to.be.equal(7);

    const warningLogs = diag.getWarnLogs();
    expect(warningLogs).to.have.lengthOf(7);
    for (let i = 0; i < warningLogs.length; i++) {
      expect(warningLogs[i]).to.equal(
        'disallowing exception because the maximum number of 3 has already been reached for this session',
      );
    }

    // A new session should reset the limit
    memoryExporter.reset();
    userSessionManager.startSessionPartInternal({ reason: 'init' });
    manager.logException(new Error('this is an exception'));
    const nextSessionFinishedLogs = memoryExporter.getFinishedLogRecords();
    expect(nextSessionFinishedLogs).to.have.lengthOf(1);
    expect(nextSessionFinishedLogs[0].body).to.equal('this is an exception');
  });

  it('should truncate exception messages', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.logException(
      new Error(
        'this is an exception which has a message longer than the allowed maximum length',
      ),
    );

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    expect(finishedLogs[0].body).to.equal(
      'this is an exception which has a message longer th',
    );

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.exception.truncate_string.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(1);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating exception because it is longer than 50 characters: "this is an exception which has a message longer than the allowed maximum length"',
    );
  });

  it('should truncate the number of exception attributes', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.logException('this is an exception', {
      attributes: {
        key1: '1',
        key2: '2',
        key3: '3',
      },
    });

    manager.logException('this is an exception with truncated attributes', {
      attributes: {
        key1: '1',
        key2: '2',
        key3: '3',
        key4: '4',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(2);
    expect(finishedLogs[0].body).to.equal('this is an exception');
    expect(finishedLogs[1].body).to.equal(
      'this is an exception with truncated attributes',
    );

    expect(finishedLogs[0].attributes['key1']).to.be.equal('1');
    expect(finishedLogs[0].attributes['key2']).to.be.equal('2');
    expect(finishedLogs[0].attributes['key3']).to.be.equal('3');

    expect(finishedLogs[1].attributes['key1']).to.be.equal('1');
    expect(finishedLogs[1].attributes['key2']).to.be.equal('2');
    expect(finishedLogs[1].attributes['key3']).to.be.equal('3');
    expect(finishedLogs[1].attributes).not.to.have.property('key4');

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.exception.truncate_attributes.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(1);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating exception attributes because there are more than 3 set',
    );
  });

  it('should truncate the key and value of an exception attribute', () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    manager.logException('this is an exception', {
      attributes: {
        'a-very-long-exception-attribute-key':
          'a-very-long-exception-attribute-value',
      },
    });

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    expect(finishedLogs[0].body).to.equal('this is an exception');

    expect(finishedLogs[0].attributes['a-very-lon']).to.be.equal(
      'a-very-long-',
    );

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = spanExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.exception_attribute_key.truncate_string.count'
      ],
    ).to.be.equal(1);
    expect(
      sessionSpan.attributes[
        'emb.app.applied_limit.exception_attribute_value.truncate_string.count'
      ],
    ).to.be.equal(1);

    expect(diag.getWarnLogs()).to.have.lengthOf(2);
    expect(diag.getWarnLogs()[0]).to.equal(
      'truncating exception_attribute_key because it is longer than 10 characters: "a-very-long-exception-attribute-key"',
    );
    expect(diag.getWarnLogs()[1]).to.equal(
      'truncating exception_attribute_value because it is longer than 12 characters: "a-very-long-exception-attribute-value"',
    );
  });

  it('should record the state attribute when a log occurs in the foreground', () => {
    manager.message('info log on a visible page', 'info');
    manager.logException('error');
    const finishedLogs = memoryExporter.getFinishedLogRecords();

    expect(finishedLogs).to.have.lengthOf(2);
    expect(finishedLogs[0].attributes).to.have.property(
      'emb.state',
      'foreground',
    );
    expect(finishedLogs[1].attributes).to.have.property(
      'emb.state',
      'foreground',
    );
  });

  it('should record the state attribute when a log occurs in the background', () => {
    const visibilityDoc: VisibilityStateDocument = {
      visibilityState: 'hidden',
      hasFocus: () => false,
    };
    const backgroundManager = new EmbraceLogManager({
      userSessionManager,
      limitManager,
      storage,
      visibilityDoc,
    });

    backgroundManager.message('info log on a visible page', 'info');
    backgroundManager.logException('error');
    const finishedLogs = memoryExporter.getFinishedLogRecords();

    expect(finishedLogs).to.have.lengthOf(2);
    expect(finishedLogs[0].attributes).to.have.property(
      'emb.state',
      'background',
    );
    expect(finishedLogs[1].attributes).to.have.property(
      'emb.state',
      'background',
    );
  });

  // When visibilityState is missing, emb.state must fall back to background
  // per the getVisibilityState contract. Pins the semantics for log attributes.
  it('should record emb.state as background when visibilityState is missing', () => {
    const cases: Array<{
      name: string;
      visibilityDoc: VisibilityStateDocument;
    }> = [
      {
        name: 'missing visibilityState',
        visibilityDoc: {} as VisibilityStateDocument,
      },
    ];

    for (const { visibilityDoc } of cases) {
      const localManager = new EmbraceLogManager({
        userSessionManager,
        limitManager,
        storage,
        visibilityDoc,
      });

      localManager.message('info log', 'info');
    }

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(cases.length);
    for (const log of finishedLogs) {
      expect(log.attributes).to.have.property('emb.state', 'background');
    }
  });

  it('should record an attribute when there is an error.cause available', () => {
    expect(() => {
      manager.logException(
        new Error('this is an exception', {
          cause: new Error('initial error'),
        }),
        {
          attributes: {
            attr_key: 'attr value',
          },
          timestamp: perf.getNow(),
        },
      );
    }).to.not.throw();

    const finishedLogs = memoryExporter.getFinishedLogRecords();
    expect(finishedLogs).to.have.lengthOf(1);
    const log = finishedLogs[0];

    expect(log.body).to.equal('this is an exception');
    expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
    expect(log.severityText).to.be.equal('ERROR');
    expect(log.attributes).to.have.property('exception.stacktrace');
    expect(log.attributes).to.containSubset({
      attr_key: 'attr value',
      'emb.type': 'sys.exception',
      'emb.exception_handling': 'handled',
      'exception.type': 'Error',
      'exception.name': 'Error',
      'exception.message': 'this is an exception',
      'exception.stacktrace': log.attributes['exception.stacktrace'],
      'emb.exception_cause': 'present',
      'emb.state': 'foreground',
    });
  });

  describe('log exceptions with non Error types', () => {
    it('should handle strings', () => {
      expect(() => {
        manager.logException('this is a string error');
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('this is a string error');
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'String');
      expect(log.attributes).to.have.property('exception.name', 'String');
      expect(log.attributes).to.have.property(
        ATTR_EXCEPTION_MESSAGE,
        'this is a string error',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });

    it('should handle numbers', () => {
      expect(() => {
        manager.logException(123);
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('123');
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Number');
      expect(log.attributes).to.have.property('exception.name', 'Number');
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_MESSAGE, '123');
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });

    it('should handle objects', () => {
      const dummyObj = new Map<string, string>();
      for (let i = 1; i <= 20; i++) {
        dummyObj.set(`key${String(i)}`, `value${String(i)}`);
      }

      const errorObj = Object.fromEntries(dummyObj);

      expect(() => {
        manager.logException(errorObj);
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal(
        '{"key1":"value1","key2":"value2","key3":"value3","',
      );
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Object');
      expect(log.attributes).to.have.property('exception.name', 'Object');
      expect(log.attributes).to.have.property(
        ATTR_EXCEPTION_MESSAGE,
        '{"key1":"value1","key2":"value2","key3":"value3","',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });

    it('should handle malformed object (circular references)', () => {
      const errorObj = {
        message: {},
      };
      // @ts-expect-error create circular reference
      errorObj.message.self = errorObj.message;

      expect(() => {
        manager.logException(errorObj);
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('[object Object]');
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'Object');
      expect(log.attributes).to.have.property('exception.name', 'Object');
      expect(log.attributes).to.have.property(
        ATTR_EXCEPTION_MESSAGE,
        '[object Object]',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });

    it('logException received a null error', () => {
      expect(() => {
        manager.logException(null);
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('null');
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'object');
      expect(log.attributes).to.have.property('exception.name', 'object');
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_MESSAGE, 'null');
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });

    it('should handle undefined', () => {
      expect(() => {
        // @ts-expect-error testing undefined
        manager.logException();
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('undefined');
      expect(log.severityNumber).to.be.equal(SeverityNumber.ERROR);
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.exception');
      expect(log.attributes).to.have.property(
        KEY_EMB_EXCEPTION_HANDLING,
        'handled',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_TYPE, 'undefined');
      expect(log.attributes).to.have.property('exception.name', 'undefined');
      expect(log.attributes).to.have.property(
        ATTR_EXCEPTION_MESSAGE,
        'undefined',
      );
      expect(log.attributes).to.have.property(ATTR_EXCEPTION_STACKTRACE);
      expect(log.attributes[ATTR_EXCEPTION_STACKTRACE]).to.equal('');
    });
  });

  describe('messages with stacktrace passed in', () => {
    it('should log an info log but ignore stacktrace when stacktrace passed in', () => {
      expect(() => {
        manager.message('this is an info log with a stacktrace', 'info', {
          stacktrace: 'i am stacktrace passed in by the user',
        });
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('this is an info log with a stacktrace');
      expect(log.severityNumber).to.be.equal(SeverityNumber.INFO);
      expect(log.severityText).to.be.equal('INFO');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
      expect(log.attributes).to.not.have.property(
        KEY_EMB_JS_EXCEPTION_STACKTRACE,
      );
    });

    it('should log a warning log with stacktrace passed in', () => {
      expect(() => {
        manager.message('this is a warning log with a stacktrace', 'warning', {
          stacktrace: 'i am stacktrace passed in by the user',
        });
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('this is a warning log with a stacktrace');
      expect(log.severityText).to.be.equal('WARNING');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
      expect(log.attributes).to.have.property(
        KEY_EMB_JS_EXCEPTION_STACKTRACE,
        'i am stacktrace passed in by the user',
      );
    });

    it('should log an error log with stacktrace passed in', () => {
      expect(() => {
        manager.message('this is an error log with a stacktrace', 'error', {
          stacktrace: 'i am stacktrace passed in by the user',
        });
      }).to.not.throw();

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('this is an error log with a stacktrace');
      expect(log.severityText).to.be.equal('ERROR');

      expect(log.attributes).to.have.property(KEY_EMB_TYPE, 'sys.log');
      expect(log.attributes).to.have.property(
        KEY_EMB_JS_EXCEPTION_STACKTRACE,
        'i am stacktrace passed in by the user',
      );
    });

    it('should suppress auto-generated stacktrace when empty string is passed', () => {
      manager.message('error log without stacktrace', 'error', {
        stacktrace: '',
      });

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      const log = finishedLogs[0];

      expect(log.body).to.equal('error log without stacktrace');
      expect(log.attributes).to.not.have.property(
        KEY_EMB_JS_EXCEPTION_STACKTRACE,
      );
    });

    it('should allow overriding the global logger provider', () => {
      // Global logger provider is set when we call setupTestLogExporter on `before`
      const secondMemoryExporter = new InMemoryLogRecordExporter();
      const loggerProvider = new LoggerProvider({
        processors: [
          new SimpleLogRecordProcessor({ exporter: secondMemoryExporter }),
        ],
      });

      const manager = new EmbraceLogManager({
        userSessionManager,
        limitManager,
        loggerProvider,
        storage,
        visibilityDoc: window.document,
      });

      manager.message('Test message', 'info');

      expect(memoryExporter.getFinishedLogRecords()).to.have.lengthOf(0);
      expect(secondMemoryExporter.getFinishedLogRecords()).to.have.lengthOf(1);
    });

    it('should include exception number when logging an exception', () => {
      manager.logException(new Error('exception 1'));
      manager.logException(new Error('exception 2'));
      manager.logException(new Error('exception 3'));

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(3);

      expect(finishedLogs[0].attributes).to.have.property(
        'emb.exception_number',
        1,
      );
      expect(finishedLogs[1].attributes).to.have.property(
        'emb.exception_number',
        2,
      );
      expect(finishedLogs[2].attributes).to.have.property(
        'emb.exception_number',
        3,
      );
    });

    it('should count exceptions within the page when storage is failing', () => {
      manager = new EmbraceLogManager({
        userSessionManager,
        limitManager,
        storage: new NamespacedStorage({ storage: new FailingStorage(), diag }),
        visibilityDoc: window.document,
      });
      manager.logException(new Error('exception 1'));
      manager.logException(new Error('exception 2'));

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(2);

      expect(finishedLogs[0].attributes).to.have.property(
        'emb.exception_number',
        1,
      );
      expect(finishedLogs[1].attributes).to.have.property(
        'emb.exception_number',
        2,
      );
    });

    it('should handle being setup with a non-functional storage', () => {
      expect(
        () =>
          new EmbraceLogManager({
            userSessionManager,
            limitManager,
            storage: new NamespacedStorage({
              storage: new FailingStorage(),
              diag,
            }),
            visibilityDoc: window.document,
          }),
      ).to.not.throw();
    });
  });

  describe('logConversion', () => {
    let conversionDiag: InMemoryDiagLogger;

    beforeEach(() => {
      conversionDiag = new InMemoryDiagLogger();
      manager = new EmbraceLogManager({
        diag: conversionDiag,
        userSessionManager,
        limitManager,
        storage,
        visibilityDoc: window.document,
      });
    });

    it('should emit a log with the event name, type and attributes', () => {
      manager.logConversion('checkout', {
        total: 99.5,
        currency: 'USD',
        items: 5,
        express: true,
      });

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      expect(finishedLogs[0].eventName).to.equal('conversion');
      expect(finishedLogs[0].severityNumber).to.equal(9);
      expect(finishedLogs[0].body).to.equal(undefined);
      expect(finishedLogs[0].attributes).to.deep.equal({
        total: '99.5',
        currency: 'USD',
        items: '5',
        express: 'true',
        'emb.type': 'emb.otel_log',
        'emb.conversion.type': 'checkout',
      });
    });

    it('should emit one log per call, with or without attributes', () => {
      manager.logConversion('signup');
      manager.logConversion('signup');

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(2);
      for (const { attributes } of finishedLogs) {
        expect(attributes).to.deep.equal({
          'emb.type': 'emb.otel_log',
          'emb.conversion.type': 'signup',
        });
      }
    });

    it('should record the type as given', () => {
      manager.logConversion(' Checkout ');
      manager.logConversion(' ');

      expect(
        memoryExporter
          .getFinishedLogRecords()
          .map(({ attributes }) => attributes['emb.conversion.type']),
      ).to.deep.equal([' Checkout ', ' ']);
    });

    it('should drop a call whose type is not a non-empty string', () => {
      manager.logConversion('');
      for (const type of [undefined, null, 42, {}]) {
        // @ts-expect-error testing invalid types
        manager.logConversion(type);
      }

      expect(memoryExporter.getFinishedLogRecords()).to.have.lengthOf(0);
      expect(conversionDiag.getWarnLogs()).to.deep.equal(
        Array(5).fill('Conversion type must be a non-empty string'),
      );
    });

    it('should keep the conversion without attributes that are not a plain object', () => {
      // @ts-expect-error testing invalid attributes
      manager.logConversion('checkout', ['x']);

      const finishedLogs = memoryExporter.getFinishedLogRecords();
      expect(finishedLogs).to.have.lengthOf(1);
      expect(finishedLogs[0].attributes).to.deep.equal({
        'emb.type': 'emb.otel_log',
        'emb.conversion.type': 'checkout',
      });
      expect(conversionDiag.getWarnLogs()).to.deep.equal([
        'attributes must be a plain object',
      ]);
    });

    it('should not let an attribute replace the log or conversion type', () => {
      manager.logConversion('checkout', {
        'emb.type': 'sys.log',
        'emb.conversion.type': 'other',
      });

      expect(
        memoryExporter.getFinishedLogRecords()[0].attributes,
      ).to.deep.equal({
        'emb.type': 'emb.otel_log',
        'emb.conversion.type': 'checkout',
      });
    });

    it('should not count invalid calls or info logs toward the conversion limit', () => {
      for (let i = 0; i < 100; i++) {
        manager.logConversion('');
        manager.message('some info log', 'info');
      }
      memoryExporter.reset();

      for (let i = 0; i < 101; i++) {
        manager.logConversion('checkout');
      }

      expect(memoryExporter.getFinishedLogRecords()).to.have.lengthOf(100);
    });

    it('should not throw when reading an attribute throws', () => {
      const attributes = {
        get total(): number {
          throw new Error('getter failed');
        },
      };

      expect(() => {
        manager.logConversion('checkout', attributes);
      }).to.not.throw();
      expect(memoryExporter.getFinishedLogRecords()).to.have.lengthOf(0);
      expect(conversionDiag.getErrorLogs()).to.deep.equal([
        'failed to log a conversion',
      ]);
    });
  });
});
