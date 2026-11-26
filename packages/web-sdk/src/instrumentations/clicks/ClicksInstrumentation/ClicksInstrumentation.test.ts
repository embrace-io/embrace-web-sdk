import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import {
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
import { ClicksInstrumentation } from './ClicksInstrumentation.ts';

const { expect } = chai;

describe('ClicksInstrumentation', () => {
  let memoryExporter: InMemorySpanExporter;
  let instrumentation: ClicksInstrumentation;
  let userSessionManager: UserSessionManagerInternal;
  let testContainer: HTMLElement;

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
    testContainer = document.createElement('div');
    document.body.append(testContainer);
  });

  afterEach(() => {
    instrumentation.disable();
    testContainer.remove();
  });

  it('should add a span event to the session part when a click is detected', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const target = document.createElement('div');
    target.replaceChildren('HEY');
    testContainer.append(target);

    target.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);

    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>HEY</div>',
    });
  });

  it('should not record clicks for disabled elements', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const target = document.createElement('button');
    target.disabled = true;
    testContainer.append(target);

    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(0);
  });

  it("should include the target's className if available", () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const target = document.createElement('div');
    target.replaceChildren('HEY');
    target.className = 'my-css-class';
    testContainer.append(target);

    target.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);

    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div class="my-css-class">HEY</div>',
    });
  });

  it("should truncate the target's innerText if too long", () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const target = document.createElement('div');
    target.replaceChildren('my long inner text, plus some extra text');
    testContainer.append(target);

    target.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);

    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>my long inner text, plus some ...</div>',
    });
  });

  it('should not record the text of an editable target or its descendants', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    const paragraph = document.createElement('p');
    paragraph.replaceChildren('my card 4111 1111 1111 1111');
    editor.replaceChildren('typed by the user', paragraph);
    testContainer.append(editor);

    editor.click();
    paragraph.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    void expect(finishedSpans[0].events.map((e) => e.attributes)).to.deep.equal(
      [
        {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<div></div>',
        },
        {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<p></p>',
        },
      ],
    );
  });

  it('should use the customized inner text for an editable target', () => {
    instrumentation = new ClicksInstrumentation({
      innerTextForElement: () => 'Message composer',
    });
    instrumentation.enable();
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    editor.replaceChildren('typed by the user');
    testContainer.append(editor);

    editor.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    void expect(finishedSpans[0].events.map((e) => e.attributes)).to.deep.equal(
      [
        {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<div>Message composer</div>',
        },
      ],
    );
  });

  it('should record multiple clicks', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();

    const t1 = document.createElement('button');
    t1.replaceChildren('button1');
    testContainer.append(t1);

    const t2 = document.createElement('button');
    t2.replaceChildren('button2');
    testContainer.append(t2);

    t2.click();
    t1.click();
    t2.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(3);

    void expect(
      sessionSpan.events.map((e) => ({
        name: e.name,
        attributes: e.attributes,
      })),
    ).to.deep.equal([
      {
        name: 'click',
        attributes: {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<button>button2</button>',
        },
      },
      {
        name: 'click',
        attributes: {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<button>button1</button>',
        },
      },
      {
        name: 'click',
        attributes: {
          'emb.type': 'ux.tap',
          'tap.coords': '0,0',
          'view.name': '<button>button2</button>',
        },
      },
    ]);
  });

  it('should stop recording after the instrumentation has been disabled', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();

    const t1 = document.createElement('button');
    t1.replaceChildren('button1');
    testContainer.append(t1);

    const t2 = document.createElement('button');
    t2.replaceChildren('button2');
    testContainer.append(t2);

    t2.click();
    instrumentation.disable();
    t1.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);
    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<button>button2</button>',
    });
  });

  it('should not record if the session part is not active', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();

    const t1 = document.createElement('button');
    t1.replaceChildren('button1');
    testContainer.append(t1);

    const t2 = document.createElement('button');
    t2.replaceChildren('button2');
    testContainer.append(t2);

    t2.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });
    t1.click();

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);
    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<button>button2</button>',
    });
  });

  it('should allow tracking to be omitted for certain elements', () => {
    instrumentation = new ClicksInstrumentation({
      shouldTrack: (element) => !element.hasAttribute('data-is-sensitive'),
    });
    instrumentation.enable();
    const target1 = document.createElement('div');
    target1.setAttribute('data-is-sensitive', 'true');
    target1.replaceChildren('should not track');
    testContainer.append(target1);

    const target2 = document.createElement('div');
    target2.replaceChildren('should track');
    testContainer.append(target2);

    target1.click();
    target2.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(1);

    const clickEvent = sessionSpan.events[0];

    void expect(clickEvent.name).to.be.equal('click');

    void expect(clickEvent.attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>should track</div>',
    });
  });

  it('should allow the inner text parsing to be customized for certain elements', () => {
    instrumentation = new ClicksInstrumentation({
      innerTextForElement: (element) =>
        element.hasAttribute('data-is-sensitive')
          ? '[REDACTED]'
          : // biome-ignore lint/performance/useDomNodeTextContent: mirrors the SDK, which reads the text the user sees
            element.innerText,
    });
    instrumentation.enable();
    const target1 = document.createElement('div');
    target1.setAttribute('data-is-sensitive', 'true');
    target1.replaceChildren('should not track');
    testContainer.append(target1);

    const target2 = document.createElement('div');
    target2.replaceChildren('should track');
    testContainer.append(target2);

    target1.click();
    target2.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(2);

    void expect(sessionSpan.events[0].name).to.be.equal('click');
    void expect(sessionSpan.events[0].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>[REDACTED]</div>',
    });

    void expect(sessionSpan.events[1].name).to.be.equal('click');
    void expect(sessionSpan.events[1].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>should track</div>',
    });
  });

  it('should add the data-click-label of the clicked element or its closest labelled ancestor', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const labelled = document.createElement('div');
    labelled.setAttribute('data-click-label', 'checkout');
    labelled.replaceChildren('Checkout');
    testContainer.append(labelled);

    const button = document.createElement('button');
    button.setAttribute('data-click-label', 'add-to-basket');
    const icon = document.createElement('span');
    icon.replaceChildren('+');
    button.append(icon);
    testContainer.append(button);

    labelled.click();
    icon.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(2);

    void expect(sessionSpan.events[0].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>Checkout</div>',
      'emb.click.label': 'checkout',
    });
    void expect(sessionSpan.events[1].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<span>+</span>',
      'emb.click.label': 'add-to-basket',
    });
  });

  it('should add the id of the clicked element or of its closest interactive ancestor', () => {
    instrumentation = new ClicksInstrumentation();
    instrumentation.enable();
    const withId = document.createElement('div');
    withId.id = 'banner';
    withId.replaceChildren('Banner');
    testContainer.append(withId);

    const link = document.createElement('a');
    link.id = 'pricing-link';
    const linkText = document.createElement('span');
    linkText.replaceChildren('Pricing');
    link.append(linkText);
    testContainer.append(link);

    const section = document.createElement('section');
    section.id = 'content';
    const paragraph = document.createElement('p');
    paragraph.replaceChildren('Text');
    section.append(paragraph);
    testContainer.append(section);

    withId.click();
    linkText.click();
    paragraph.click();
    userSessionManager.endSessionPartInternal({
      reason: 'web_foreground_inactivity',
    });

    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const sessionSpan = finishedSpans[0];
    expect(sessionSpan.events).to.have.lengthOf(3);

    void expect(sessionSpan.events[0].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<div>Banner</div>',
      'emb.click.element_id': 'banner',
    });
    void expect(sessionSpan.events[1].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<span>Pricing</span>',
      'emb.click.element_id': 'pricing-link',
    });
    // An id on a non-interactive container doesn't identify what was clicked.
    void expect(sessionSpan.events[2].attributes).to.deep.equal({
      'emb.type': 'ux.tap',
      'tap.coords': '0,0',
      'view.name': '<p>Text</p>',
    });
  });
});
