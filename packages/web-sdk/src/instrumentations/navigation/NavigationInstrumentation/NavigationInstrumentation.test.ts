import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import {
  InMemoryDiagLogger,
  setupTestStorage,
  setupTestTraceExporter,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../../../tests/utils/index.ts';
import type { Route } from '../../../api-page/index.ts';
import { page } from '../../../api-page/index.ts';
import { session } from '../../../api-sessions/index.ts';
import type { UserSessionManagerInternal } from '../../../managers/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
  EmbracePageManager,
  EmbraceUserSessionManager,
} from '../../../managers/index.ts';
import {
  BrowserSpanProcessor,
  PageSpanProcessor,
} from '../../../processors/index.ts';
import { OTelPerformanceManager } from '../../../utils/index.ts';
import { NavigationInstrumentation } from './NavigationInstrumentation.ts';

const { expect } = chai;

describe('NavigationInstrumentation', () => {
  let navigationInstrumentation: NavigationInstrumentation;
  let memoryExporter: InMemorySpanExporter;
  let diag: InMemoryDiagLogger;
  let pageManager: EmbracePageManager;
  let userSessionManager: UserSessionManagerInternal;

  before(() => {
    memoryExporter = setupTestTraceExporter();
  });

  beforeEach(() => {
    memoryExporter.reset();
    diag = new InMemoryDiagLogger();
    pageManager = new EmbracePageManager();
    // EmbracePageManager's constructor sets an initial route from the test
    // page's real location; reset to the clean "no route yet" state these
    // tests assume before NavigationInstrumentation subscribes.
    pageManager.clearCurrentRoute();

    userSessionManager = new EmbraceUserSessionManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      limitManager: new EmbraceLimitManager(DEFAULT_LIMITS),
      perf: new OTelPerformanceManager(),
      storage: setupTestStorage(),
      visibilityDoc: window.document,
    });
    session.setGlobalUserSessionManager(userSessionManager);
  });

  const surfaceSpans = () =>
    memoryExporter
      .getFinishedSpans()
      .filter((s) => s.attributes['emb.type'] === 'ux.surface');

  // The _isEnabled guard hides a leaked listener from span output, so the
  // registrations on the page manager are counted directly.
  const trackRouteChangedListeners = () => {
    const addRouteChangedListener = pageManager.addRouteChangedListener;
    let active = 0;
    const add = sinon
      .stub(pageManager, 'addRouteChangedListener')
      .callsFake((listener: (route: Route) => void) => {
        const remove = addRouteChangedListener(listener);
        active += 1;
        let removed = false;
        return () => {
          if (!removed) {
            removed = true;
            active -= 1;
          }
          remove();
        };
      });
    return { add, active: () => active };
  };

  it('should start a route span the first time a route is reported', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    const pageId = pageManager.getCurrentPageId();

    expect(memoryExporter.getFinishedSpans()).to.have.lengthOf(0);

    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/test/:id');
    expect(finishedSpans[0].attributes).to.deep.equal({
      'emb.type': 'ux.surface',
      'app.surface.name': '/test/:id',
      'app.surface.id': pageId,
      'browser.url.full': window.location.href,
    });

    expect(diag.getDebugLogs()).to.deep.equal([
      'NavigationInstrumentation enabled, listening for navigation events.',
      'Starting route span for url: /test/123',
      'Ending route span for url: /test/123',
      'Starting route span for url: /other',
    ]);
  });

  it('should start a route span on enable for a route already set on the page manager', () => {
    // Mirrors production: EmbracePageManager sets its initial route on its own
    // construction, before NavigationInstrumentation is constructed and
    // enabled, so that route must not be missed.
    pageManager.setCurrentRoute({
      path: '/already-set',
      url: '/already-set',
    });

    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    expect(surfaceSpans()).to.have.lengthOf(0);

    pageManager.setCurrentRoute({ path: '/next', url: '/next' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/already-set');
  });

  it('should fall back to the global page manager when none is provided', () => {
    page.setGlobalPageManager(pageManager);
    navigationInstrumentation = new NavigationInstrumentation({ diag });
    navigationInstrumentation.enable();

    page.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    page.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/test/:id');
  });

  it('should not start a new span or log anything for a redundant report of the same route', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });

    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    expect(surfaceSpans()).to.have.lengthOf(1);
    expect(diag.getDebugLogs()).to.deep.equal([
      'NavigationInstrumentation enabled, listening for navigation events.',
      'Starting route span for url: /test/123',
      'Ending route span for url: /test/123',
      'Starting route span for url: /other',
    ]);
  });

  it('should rename the open span in place when the same url resolves to a different path', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    // The raw pathname reported first (e.g. by EmbracePageManager on soft
    // nav — a complete, valid route on its own), then a react-router
    // integration reports a nicer templated path for the same url.
    pageManager.setCurrentRoute({
      path: '/products/123',
      url: '/products/123',
    });
    pageManager.setCurrentRoute({
      path: '/products/:id',
      url: '/products/123',
    });

    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    // One span for /products/123, renamed to the route template. The
    // raw-pathname-to-template change does not open a second span.
    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/products/:id');
    expect(finishedSpans[0].attributes['app.surface.name']).to.equal(
      '/products/:id',
    );

    expect(diag.getDebugLogs()).to.deep.equal([
      'NavigationInstrumentation enabled, listening for navigation events.',
      'Starting route span for url: /products/123',
      'Resolved route span path to: /products/:id',
      'Ending route span for url: /products/123',
      'Starting route span for url: /other',
    ]);
  });

  it('falls back to the url as the span name and app.surface.name when path is not yet known', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    // EmbracePageManager reports a path-less route on soft navigation (it
    // never guesses path); the router integration's own correction for the
    // same url follows shortly after.
    pageManager.setCurrentRoute({ url: '/products/123' });
    pageManager.setCurrentRoute({
      path: '/products/:id',
      url: '/products/123',
    });

    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/products/:id');
    expect(finishedSpans[0].attributes['app.surface.name']).to.equal(
      '/products/:id',
    );

    expect(diag.getDebugLogs()).to.deep.equal([
      'NavigationInstrumentation enabled, listening for navigation events.',
      'Starting route span for url: /products/123',
      'Resolved route span path to: /products/:id',
      'Ending route span for url: /products/123',
      'Starting route span for url: /other',
    ]);
  });

  it('keeps the span named by url, never unnamed, when no path ever arrives for that navigation', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ url: '/products/123' });
    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/products/123');
    expect(finishedSpans[0].attributes).to.not.have.property(
      'app.surface.name',
    );
  });

  it('does not start a duplicate span when a path-less route is replayed for the same url', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    // e.g. onEnable's replay of an already-set route, followed by
    // _onSessionPartStarted's replay of the same route when a session part
    // starts with no navigation in between — both report the same url with
    // no path yet.
    pageManager.setCurrentRoute({ url: '/products/123' });
    pageManager.setCurrentRoute({ url: '/products/123' });

    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/products/123');
  });

  it('should end the old span and start a new one immediately when the url changes, with no session-part boundary needed', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/first', url: '/first' });
    expect(surfaceSpans()).to.have.lengthOf(0);

    pageManager.setCurrentRoute({ path: '/second', url: '/second' });
    expect(surfaceSpans()).to.have.lengthOf(1);

    pageManager.setCurrentRoute({ path: '/third', url: '/third' });
    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(2);
    expect(finishedSpans[0].name).to.equal('/first');
    expect(finishedSpans[1].name).to.equal('/second');
  });

  it('should keep the URL and page keys of a path-less route span on its own page when the next route ends it', () => {
    const location = {
      href: 'https://example.com/orders/456',
      pathname: '/orders/456',
    };
    const urlDocument = { URL: location.href };
    const routePageManager = new EmbracePageManager({
      navigationHost: { location },
    });
    const exporter = new InMemorySpanExporter();
    const tracerProvider = new TracerProvider({
      spanProcessors: [
        new BrowserSpanProcessor({
          urlDocument,
          pageManager: routePageManager,
        }),
        new PageSpanProcessor({ pageManager: routePageManager }),
        new SimpleSpanProcessor({ exporter }),
      ],
    });
    navigationInstrumentation = new NavigationInstrumentation({
      pageManager: routePageManager,
      urlDocument,
    });
    navigationInstrumentation.setTracerProvider(tracerProvider);
    navigationInstrumentation.enable();
    const ordersPageID = routePageManager.getCurrentPageId();

    location.href = 'https://example.com/cart';
    location.pathname = '/cart';
    urlDocument.URL = location.href;
    routePageManager.setCurrentRoute({ url: '/cart' });
    navigationInstrumentation.disable();

    const ordersSpan = exporter
      .getFinishedSpans()
      .find((span) => span.name === '/orders/456');
    expect(ordersSpan?.attributes).to.include({
      'browser.url.full': 'https://example.com/orders/456',
      'app.surface.id': ordersPageID,
    });
    expect(ordersSpan?.attributes).to.not.have.property('app.surface.name');
  });

  it('should clean up the path options from the route name if configured', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({
      path: '/test/:time(hourly|daily|weekly|monthly)/:type(typeA|typeB)',
      url: '/test/hourly',
    });
    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/test/:time/:type');
  });

  it('should not clean up the path options from the route name if configured', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
      shouldCleanupPathOptionsFromRouteName: false,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({
      path: '/test/:time(hourly|daily|weekly|monthly)',
      url: '/test/hourly',
    });
    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal(
      '/test/:time(hourly|daily|weekly|monthly)',
    );
  });

  it('should apply path-options cleanup through the rename path too', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/test/hourly', url: '/test/hourly' });
    pageManager.setCurrentRoute({
      path: '/test/:time(hourly|daily)',
      url: '/test/hourly',
    });
    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans[0].name).to.equal('/test/:time');
  });

  it('should be a no-op when not enabled', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();
    navigationInstrumentation.disable();

    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    pageManager.setCurrentRoute({ path: '/other', url: '/other' });

    expect(surfaceSpans()).to.have.lengthOf(0);
  });

  it('should not register a route listener before enable', () => {
    const routeListeners = trackRouteChangedListeners();

    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });

    expect(routeListeners.add.callCount).to.equal(0);
    expect(routeListeners.active()).to.equal(0);
  });

  it('should remove its route listener when disabled', () => {
    const routeListeners = trackRouteChangedListeners();
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();
    expect(routeListeners.active()).to.equal(1);

    navigationInstrumentation.disable();

    expect(routeListeners.active()).to.equal(0);
  });

  it('should hold exactly one route listener across disable and enable cycles', () => {
    const routeListeners = trackRouteChangedListeners();
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });

    navigationInstrumentation.enable();
    navigationInstrumentation.disable();
    navigationInstrumentation.enable();
    navigationInstrumentation.disable();
    navigationInstrumentation.enable();

    expect(routeListeners.add.callCount).to.equal(3);
    expect(routeListeners.active()).to.equal(1);

    pageManager.setCurrentRoute({ path: '/first', url: '/first' });
    pageManager.setCurrentRoute({ path: '/second', url: '/second' });

    expect(surfaceSpans().map((span) => span.name)).to.deep.equal(['/first']);
  });

  it('should end an open route span when disabled', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    expect(surfaceSpans()).to.have.lengthOf(0);

    navigationInstrumentation.disable();

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/test/:id');
  });

  it('should end an open route span when the session part ends, even without a url change', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    userSessionManager.startSessionPartInternal({ reason: 'init' });
    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    expect(surfaceSpans()).to.have.lengthOf(0);

    userSessionManager.endSessionPartInternal({ reason: 'background' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/test/:id');

    expect(diag.getDebugLogs()).to.include('Session ended, ending route span.');
  });

  it('should open a new route span when a session part starts with no route change (e.g. resuming from the background)', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/test/:id', url: '/test/123' });
    userSessionManager.startSessionPartInternal({ reason: 'init' });
    userSessionManager.endSessionPartInternal({ reason: 'background' });
    expect(surfaceSpans()).to.have.lengthOf(1);

    userSessionManager.startSessionPartInternal({ reason: 'web_activity' });
    userSessionManager.endSessionPartInternal({ reason: 'background' });

    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(2);
    expect(finishedSpans[0].name).to.equal('/test/:id');
    expect(finishedSpans[1].name).to.equal('/test/:id');
  });

  it('should not open a spurious span for the outgoing route when a session part starts from a soft-navigation rollover', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    userSessionManager.startSessionPartInternal({ reason: 'init' });
    pageManager.setCurrentRoute({ path: '/first', url: '/first' });
    expect(surfaceSpans()).to.have.lengthOf(0);

    // Mirrors EmbracePageManager._onSoftNavigation: the rollover happens
    // before the new route is reported, so at session-part-started time the
    // page manager still holds the outgoing route.
    userSessionManager.rolloverSessionPartInternal({
      endReason: 'web_soft_navigation',
      startReason: 'web_soft_navigation',
    });
    pageManager.setCurrentRoute({ path: '/second', url: '/second' });

    // Only the outgoing span is finished. No span for '/first' is opened
    // and closed in between.
    const finishedSpans = surfaceSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    expect(finishedSpans[0].name).to.equal('/first');

    userSessionManager.endSessionPartInternal({ reason: 'background' });

    const allFinishedSpans = surfaceSpans();
    expect(allFinishedSpans).to.have.lengthOf(2);
    expect(allFinishedSpans[1].name).to.equal('/second');
  });

  it('should not throw when a session part ends with no open route span', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    expect(() => {
      userSessionManager.startSessionPartInternal({ reason: 'init' });
      userSessionManager.endSessionPartInternal({ reason: 'background' });
    }).to.not.throw();

    expect(surfaceSpans()).to.have.lengthOf(0);
  });

  it('should work correctly after disable() then enable()', () => {
    navigationInstrumentation = new NavigationInstrumentation({
      diag,
      pageManager,
    });
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/first', url: '/first' });

    navigationInstrumentation.disable();
    navigationInstrumentation.enable();

    pageManager.setCurrentRoute({ path: '/second', url: '/second' });
    pageManager.setCurrentRoute({ path: '/third', url: '/third' });

    // Re-enabling picks the current route back up rather than waiting for the
    // next navigation, so '/first' is covered by a span on either side of the
    // disable.
    expect(surfaceSpans().map((span) => span.name)).to.deep.equal([
      '/first',
      '/first',
      '/second',
    ]);
  });
});
