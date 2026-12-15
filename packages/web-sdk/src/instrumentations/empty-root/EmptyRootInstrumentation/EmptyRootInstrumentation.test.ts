import { diag } from '@opentelemetry/api';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import {
  setupTestDiagLogger,
  setupTestStorage,
  setupTestTraceExporter,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../../../tests/utils/index.ts';
import { session } from '../../../api-sessions/index.ts';
import type { UserSessionManagerInternal } from '../../../managers/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
  EmbraceUserSessionManager,
} from '../../../managers/index.ts';
import { OTelPerformanceManager } from '../../../utils/index.ts';
import { EmptyRootInstrumentation } from './EmptyRootInstrumentation.ts';

const { expect } = chai;

describe('EmptyInstrumentation', () => {
  let memoryExporter: InMemorySpanExporter;
  let instrumentation: EmptyRootInstrumentation;
  let userSessionManager: UserSessionManagerInternal;
  let clock: sinon.SinonFakeTimers | undefined;

  before(() => {
    memoryExporter = setupTestTraceExporter();
  });

  beforeEach(() => {
    memoryExporter.reset();
    userSessionManager = new EmbraceUserSessionManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      limitManager: new EmbraceLimitManager(DEFAULT_LIMITS),
      perf: new OTelPerformanceManager(),
      storage: setupTestStorage(),
      visibilityDoc: window.document,
    });
    session.setGlobalUserSessionManager(userSessionManager);
    userSessionManager.startSessionPartInternal({ reason: 'init' });
  });

  afterEach(() => {
    instrumentation.disable();
    clock?.restore();
    clock = undefined;
    diag.disable();
  });

  it('should not emit from an empty check that was pending when disabled', async () => {
    // The user session manager armed real timers in beforeEach and clears them when the part ends
    clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldClearNativeTimers: true,
    });
    const rootNode = document.createElement('div');
    const child = document.createElement('div');
    rootNode.append(child);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    child.remove();

    // MutationObserver callbacks run as a microtask queued before this await resolves
    await Promise.resolve();
    expect(clock.countTimers()).to.equal(1);

    instrumentation.disable();
    expect(clock.countTimers()).to.equal(0);

    clock.tick(10);

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].events).to.have.lengthOf(0);
  });

  it('should observe the root node again after disable() and enable()', async () => {
    clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
      shouldClearNativeTimers: true,
    });
    const rootNode = document.createElement('div');
    const child = document.createElement('div');
    rootNode.append(child);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();
    instrumentation.disable();
    instrumentation.enable();

    child.remove();

    // MutationObserver callbacks run as a microtask queued before this await resolves
    await Promise.resolve();
    expect(clock.countTimers()).to.equal(1);
  });

  it('should add a span event to the session part when the root node becomes empty', async () => {
    const rootNode = document.createElement('div');
    const child1 = document.createElement('div');
    const child2 = document.createElement('div');

    rootNode.append(child1, child2);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    // Clear out the root node
    child1.remove();
    child2.remove();

    // Yield so that the mutation observer callbacks can trigger
    await new Promise((r) => setTimeout(r, 1));

    // The instrumentation shouldn't immediately emit the event
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    let finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    let sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
    memoryExporter.reset();

    userSessionManager.startSessionPartInternal({ reason: 'init' });

    await new Promise((r) => setTimeout(r, 20));

    // Should now emit if the node is still empty after the timeout
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);

    const event = sessionSpan.events[0];
    expect(event.name).to.be.equal('empty-root-node');
    expect(event.attributes).to.deep.equal({
      'emb.type': 'ux.empty_root_node',
    });
  });

  it('should not emit if the root node was not fully emptied', async () => {
    const rootNode = document.createElement('div');
    const child1 = document.createElement('div');
    const child2 = document.createElement('div');

    rootNode.append(child1, child2);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    child1.remove();

    // Yield so that the mutation observer callbacks can trigger
    await new Promise((r) => setTimeout(r, 1));

    // Wait for the empty check to be performed
    await new Promise((r) => setTimeout(r, 20));

    // Should not emit the event
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
  });

  it('should not emit if the root node was populated after being emptied', async () => {
    const rootNode = document.createElement('div');
    const child1 = document.createElement('div');
    const child2 = document.createElement('div');

    rootNode.append(child1, child2);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    child1.remove();
    child2.remove();

    // Yield so that the mutation observer callbacks can trigger
    await new Promise((r) => setTimeout(r, 1));

    rootNode.append(child1);

    // Wait for the empty check to be performed
    await new Promise((r) => setTimeout(r, 20));

    // Should not emit the event
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
  });

  it('should handle root node being removed after init', async () => {
    const container = document.createElement('div');
    const rootNode = document.createElement('div');

    container.append(rootNode);

    instrumentation = new EmptyRootInstrumentation({
      rootNode,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    rootNode.remove();

    // Yield so that the mutation observer callbacks can trigger
    await new Promise((r) => setTimeout(r, 1));

    // Wait for the empty check to be performed
    await new Promise((r) => setTimeout(r, 20));

    // Should not emit the event
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
  });

  it('logs an error and stays off without a rootNode', () => {
    const diagLogger = setupTestDiagLogger({
      namespace: 'EmptyRootInstrumentation',
    });
    // @ts-expect-error: a JavaScript caller can leave rootNode out
    instrumentation = new EmptyRootInstrumentation({});
    instrumentation.enable();

    void expect(instrumentation.isEnabled()).to.be.false;
    expect(diagLogger.messages('error')).to.deep.equal([
      'init failed, so this instrumentation stays off: rootNode is missing or null: pass an element that exists when initSDK runs',
    ]);
  });

  it('should handle supplied root node being null', async () => {
    const diagLogger = setupTestDiagLogger({
      namespace: 'EmptyRootInstrumentation',
    });
    instrumentation = new EmptyRootInstrumentation({
      rootNode: null,
      emptyCheckDelayMs: 10,
    });
    instrumentation.enable();

    void expect(instrumentation.isEnabled()).to.be.false;
    expect(diagLogger.messages('error')).to.deep.equal([
      'init failed, so this instrumentation stays off: rootNode is missing or null: pass an element that exists when initSDK runs',
    ]);

    // Yield so that the mutation observer callbacks can trigger
    await new Promise((r) => setTimeout(r, 1));

    // Wait for the empty check to be performed
    await new Promise((r) => setTimeout(r, 20));

    // Should not emit the event
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
  });
});
