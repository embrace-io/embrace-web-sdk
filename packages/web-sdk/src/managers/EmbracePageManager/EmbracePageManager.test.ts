import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import sinonChai from 'sinon-chai';
import { UUID_PATTERN } from '../../../tests/utils/constants.ts';
import {
  setupTestStorage,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../../tests/utils/index.ts';
import type { Route } from '../../api-page/index.ts';
import type { NavigationHost, TitleDocument } from '../../common/index.ts';
import { NavigationInstrumentation } from '../../instrumentations/index.ts';
import {
  BrowserLogRecordProcessor,
  BrowserSpanProcessor,
  EmbraceLogRecordProcessor,
  PageLogRecordProcessor,
  PageSpanProcessor,
} from '../../processors/index.ts';
import { OTelPerformanceManager } from '../../utils/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
} from '../EmbraceLimitManager/index.ts';
import type { UserSessionManagerInternal } from '../EmbraceUserSessionManager/index.ts';
import { EmbraceUserSessionManager } from '../EmbraceUserSessionManager/index.ts';
import { EmbracePageManager } from './EmbracePageManager.ts';

chai.use(sinonChai);
const { expect } = chai;

class FakeNavigation extends EventTarget {
  // `null` mirrors Firefox, which can fire with no outgoing entry:
  // https://bugzilla.mozilla.org/show_bug.cgi?id=1999668
  public fire(from: string | null, timeStamp = performance.now()): void {
    const event = Object.assign(new Event('currententrychange'), {
      from: from === null ? null : { url: from },
    }) as NavigationCurrentEntryChangeEvent;
    Object.defineProperty(event, 'timeStamp', {
      value: timeStamp,
      configurable: true,
    });
    this.dispatchEvent(event);
  }
}

describe('EmbracePageManager', () => {
  let pageManager: EmbracePageManager;
  let mockDocument: TitleDocument;

  beforeEach(() => {
    mockDocument = { title: '' };
    pageManager = new EmbracePageManager({ titleDocument: mockDocument });
  });

  it('should initialize with the current location as the initial route', () => {
    const route = pageManager.getCurrentRoute();
    const pageId = pageManager.getCurrentPageId();

    expect(route).to.deep.equal({
      url: window.location.pathname,
    });
    expect(pageId).to.match(UUID_PATTERN);
  });

  it('should set and get current route', () => {
    const mockRoute: Route = {
      path: '/products/:id',
      url: '/products/123',
    };

    pageManager.setCurrentRoute(mockRoute);

    const route = pageManager.getCurrentRoute();
    const pageId = pageManager.getCurrentPageId();

    expect(route).to.equal(mockRoute);
    expect(pageId).to.match(UUID_PATTERN);
  });

  it('should generate new page ID when route URL changes', () => {
    const initialRoute: Route = {
      path: '/products/:id',
      url: '/products/123',
    };

    const newRoute: Route = {
      path: '/products/:id',
      url: '/products/456',
    };

    pageManager.setCurrentRoute(initialRoute);
    const initialPageId = pageManager.getCurrentPageId();
    expect(initialPageId).to.match(UUID_PATTERN);

    pageManager.setCurrentRoute(newRoute);
    const newPageId = pageManager.getCurrentPageId();
    expect(newPageId).to.match(UUID_PATTERN);
    expect(newPageId).to.not.equal(initialPageId);
  });

  it('should not generate new page ID when setting same route URL', () => {
    const route: Route = {
      path: '/products/:id',
      url: '/products/123',
    };

    pageManager.setCurrentRoute(route);
    const initialPageId = pageManager.getCurrentPageId();

    pageManager.setCurrentRoute(route);
    const secondPageId = pageManager.getCurrentPageId();

    expect(initialPageId).to.equal(secondPageId);
  });

  it('should set and get custom route label', () => {
    pageManager.setPageLabel('my-custom-label');
    expect(pageManager.getPageLabel()).to.equal('my-custom-label');
  });

  it('should fallback to document.title when custom label is not set', () => {
    mockDocument.title = 'My Page Title';
    expect(pageManager.getPageLabel()).to.equal('My Page Title');
  });

  it('should not fallback to document.title when fallback is disabled', () => {
    const customPageManager = new EmbracePageManager({
      useDocumentTitleAsPageLabel: false,
      titleDocument: mockDocument,
    });
    mockDocument.title = 'My Page Title';
    void expect(customPageManager.getPageLabel()).to.be.null;
  });

  it('should prefer custom label over document.title fallback', () => {
    mockDocument.title = 'My Page Title';
    pageManager.setPageLabel('custom-label');
    expect(pageManager.getPageLabel()).to.equal('custom-label');
  });

  it('should set route label from route.label when setting route', () => {
    const routeWithLabel: Route = {
      path: '/products/:id',
      url: '/products/123',
      label: 'Products Page',
    };
    pageManager.setCurrentRoute(routeWithLabel);
    expect(pageManager.getPageLabel()).to.equal('Products Page');
  });

  it('should clear custom label on routing', () => {
    mockDocument.title = 'My Page Title';
    pageManager.setPageLabel('custom-label');
    pageManager.clearCurrentRoute();
    expect(pageManager.getPageLabel()).to.equal('My Page Title');
  });

  it('should notify route changed listeners on every setCurrentRoute call', () => {
    const listener = sinon.spy();
    pageManager.addRouteChangedListener(listener);

    const route: Route = { path: '/products/:id', url: '/products/123' };
    pageManager.setCurrentRoute(route);

    void expect(listener.calledOnceWith(route)).to.be.true;

    pageManager.setCurrentRoute(route);
    void expect(listener.calledTwice).to.be.true;
  });

  it('should stop notifying a route changed listener after unsubscribing', () => {
    const listener = sinon.spy();
    const unsubscribe = pageManager.addRouteChangedListener(listener);

    unsubscribe();
    pageManager.setCurrentRoute({
      path: '/products/:id',
      url: '/products/123',
    });

    void expect(listener.notCalled).to.be.true;
  });

  it('should isolate a throwing route changed listener from other listeners', () => {
    const throwingListener = sinon.stub().throws(new Error('boom'));
    const otherListener = sinon.spy();
    pageManager.addRouteChangedListener(throwingListener);
    pageManager.addRouteChangedListener(otherListener);

    expect(() =>
      pageManager.setCurrentRoute({
        path: '/products/:id',
        url: '/products/123',
      }),
    ).to.not.throw();

    void expect(otherListener.calledOnce).to.be.true;
  });

  describe('getCurrentUrl', () => {
    let location: { href: string; pathname: string };

    const navigate = (href: string) => {
      location.href = href;
      location.pathname = new URL(href).pathname;
    };

    beforeEach(() => {
      location = {
        href: 'https://example.com/home?ref=ad#top',
        pathname: '/home',
      };
    });

    describe('with the Navigation API', () => {
      let navigation: FakeNavigation;
      let rolloverStub: sinon.SinonStub;
      let manager: EmbracePageManager;

      beforeEach(() => {
        navigation = new FakeNavigation();
        rolloverStub = sinon.stub();
        manager = new EmbracePageManager({
          navigationHost: {
            navigation: navigation as unknown as Navigation,
            location,
          },
          userSessionManager: {
            rolloverSessionPartInternal: rolloverStub,
          } as unknown as UserSessionManagerInternal,
        });
      });

      it('returns the full URL of the initial route', () => {
        expect(manager.getCurrentUrl()).to.equal(
          'https://example.com/home?ref=ad#top',
        );
      });

      it('returns the outgoing URL during the soft-navigation rollover and the next URL after it', () => {
        let urlDuringRollover: string | null = null;
        rolloverStub.callsFake(() => {
          urlDuringRollover = manager.getCurrentUrl();
        });

        navigate('https://example.com/product?id=1#reviews');
        navigation.fire('https://example.com/home?ref=ad#top');

        expect(urlDuringRollover).to.equal(
          'https://example.com/home?ref=ad#top',
        );
        expect(manager.getCurrentUrl()).to.equal(
          'https://example.com/product?id=1#reviews',
        );
      });

      it('returns the URL before a query/hash-only change during the rollover and the URL after it once done', () => {
        const urlsDuringRollover: Array<string | null> = [];
        rolloverStub.callsFake(() => {
          urlsDuringRollover.push(manager.getCurrentUrl());
        });

        navigate('https://example.com/home?ref=email#top');
        navigation.fire('https://example.com/home?ref=ad#top');
        expect(manager.getCurrentUrl()).to.equal(
          'https://example.com/home?ref=email#top',
        );

        navigate('https://example.com/home?ref=email#pricing');
        navigation.fire('https://example.com/home?ref=email#top');

        expect(urlsDuringRollover).to.deep.equal([
          'https://example.com/home?ref=ad#top',
          'https://example.com/home?ref=email#top',
        ]);
        expect(manager.getCurrentUrl()).to.equal(
          'https://example.com/home?ref=email#pricing',
        );
      });

      it('returns null once the route is cleared', () => {
        manager.clearCurrentRoute();

        void expect(manager.getCurrentUrl()).to.be.null;
      });
    });

    describe('without the Navigation API', () => {
      let manager: EmbracePageManager;

      beforeEach(() => {
        manager = new EmbracePageManager({ navigationHost: { location } });
      });

      it('returns null, so callers use document.URL', () => {
        void expect(manager.getCurrentUrl()).to.be.null;

        navigate('https://example.com/product?id=1');
        manager.setCurrentRoute({ path: '/product', url: '/product' });

        void expect(manager.getCurrentUrl()).to.be.null;
      });
    });
  });

  describe('soft navigation (currententrychange)', () => {
    let navigation: FakeNavigation;
    let userSessionManager: UserSessionManagerInternal;
    let rolloverStub: sinon.SinonStub;
    let navigationHost: NavigationHost;

    const createPageManager = (
      overrides: { userSessionManager?: UserSessionManagerInternal } = {},
    ) =>
      new EmbracePageManager({
        navigationHost,
        userSessionManager: overrides.userSessionManager ?? userSessionManager,
      });

    beforeEach(() => {
      navigation = new FakeNavigation();
      rolloverStub = sinon.stub();
      userSessionManager = {
        rolloverSessionPartInternal: rolloverStub,
      } as unknown as UserSessionManagerInternal;
      navigationHost = {
        navigation: navigation as unknown as Navigation,
        location: {
          href: 'http://current.example.com/products/123',
          pathname: '/products/123',
        },
      };
    });

    it('sets the initial route url from the current location on construction, with no path guess', () => {
      const manager = new EmbracePageManager({
        navigationHost: {
          location: { href: 'http://current.example.com/', pathname: '/' },
        },
      });

      expect(manager.getCurrentRoute()).to.deep.equal({ url: '/' });
    });

    it('sets the url (not a guessed path) on soft navigation', () => {
      const manager = createPageManager();

      navigation.fire('http://previous.example.com/');

      expect(manager.getCurrentRoute()).to.deep.equal({
        url: '/products/123',
      });
    });

    it('advances the page id immediately on soft navigation, ahead of any router correction', () => {
      const manager = createPageManager();
      const routeFromRouter: Route = {
        path: '/products/:id',
        url: '/products/123',
      };
      manager.setCurrentRoute(routeFromRouter);
      const pageIdBeforeNavigation = manager.getCurrentPageId();

      // Simulates navigating to a new page before any router integration has
      // had a chance to resolve its template.
      navigationHost.location.pathname = '/settings';
      navigation.fire('http://previous.example.com/');

      expect(manager.getCurrentRoute()).to.deep.equal({ url: '/settings' });
      expect(manager.getCurrentPageId()).to.not.equal(pageIdBeforeNavigation);
    });

    it('keeps the current path on a query-only change (pathname unchanged)', () => {
      const manager = createPageManager();
      const routeFromRouter: Route = {
        path: '/products/:id',
        url: '/products/123',
      };
      manager.setCurrentRoute(routeFromRouter);

      // navigationHost.location.pathname stays '/products/123'; only the
      // query string would differ on a real navigation like this.
      navigation.fire('http://previous.example.com/');

      expect(manager.getCurrentRoute()).to.deep.equal({
        path: '/products/:id',
        url: '/products/123',
      });
    });

    it('keeps the current label on a query-only change (pathname unchanged)', () => {
      const manager = createPageManager();
      const routeFromRouter: Route = {
        path: '/products/:id',
        url: '/products/123',
        label: 'Products Page',
      };
      manager.setCurrentRoute(routeFromRouter);

      navigation.fire('http://previous.example.com/');

      expect(manager.getPageLabel()).to.equal('Products Page');
    });

    it('rolls over the session part with web_soft_navigation reasons', () => {
      createPageManager();

      navigation.fire('http://previous.example.com/');

      void expect(rolloverStub.calledOnce).to.be.true;
      expect(rolloverStub.firstCall.args[0]).to.deep.equal({
        endReason: 'web_soft_navigation',
        startReason: 'web_soft_navigation',
      });
    });

    it('advances the SDK zero time on soft navigation, like a bfcache restore does', () => {
      createPageManager();
      const perf = new OTelPerformanceManager();
      const zeroTimeBefore = perf.getZeroTime();

      navigation.fire('http://previous.example.com/', performance.now() + 1000);

      expect(perf.getZeroTime()).to.be.greaterThan(zeroTimeBefore);
    });

    it('does not advance the SDK zero time on a same-URL replacement (e.g. hydration)', () => {
      createPageManager();
      const perf = new OTelPerformanceManager();
      const zeroTimeBefore = perf.getZeroTime();

      navigation.fire('http://current.example.com/products/123');

      expect(perf.getZeroTime()).to.equal(zeroTimeBefore);
    });

    it('rolls over the session part before setting the new route', () => {
      const calls: string[] = [];
      const manager = createPageManager();
      manager.addRouteChangedListener(() => calls.push('routeChanged'));
      rolloverStub.callsFake(() => calls.push('rollover'));

      navigation.fire('http://previous.example.com/');

      // NavigationInstrumentation ends its route span from the
      // session-part-ended listener, which fires before the outgoing
      // session-part span itself ends. Rolling over first ends the outgoing
      // route span while it's still the correct one — setting the new route
      // first would end it too late for that listener to still be pointing
      // at it.
      expect(calls).to.deep.equal(['rollover', 'routeChanged']);
    });

    it('is a no-op when navigating to the same URL', () => {
      const manager = createPageManager();
      const routeAtConstruction = manager.getCurrentRoute();

      navigation.fire('http://current.example.com/products/123');

      // The same-url replacement keeps the route and does not roll over.
      expect(manager.getCurrentRoute()).to.equal(routeAtConstruction);
      void expect(rolloverStub.notCalled).to.be.true;
    });

    it('treats a null `from` as a soft navigation', () => {
      const manager = createPageManager();

      navigationHost.location.pathname = '/settings';
      navigation.fire(null);

      void expect(rolloverStub.calledOnce).to.be.true;
      expect(manager.getCurrentRoute()).to.deep.equal({ url: '/settings' });
    });

    it('still updates the route when no userSessionManager is provided', () => {
      const manager = new EmbracePageManager({ navigationHost });

      expect(() => {
        navigation.fire('http://previous.example.com/');
      }).to.not.throw();

      expect(manager.getCurrentRoute()).to.deep.equal({
        url: '/products/123',
      });
    });

    it('does not throw when constructed without a Navigation API (old browser)', () => {
      expect(() => {
        new EmbracePageManager({
          navigationHost: { location: navigationHost.location },
          userSessionManager,
        });
      }).to.not.throw();
    });
  });

  describe('browser.url.full on signals completed during a soft navigation', () => {
    let location: { href: string; pathname: string };
    let navigation: FakeNavigation;
    let spanExporter: InMemorySpanExporter;
    let logExporter: InMemoryLogRecordExporter;
    let userSessionManager: EmbraceUserSessionManager;
    let manager: EmbracePageManager;
    let navigationInstrumentation: NavigationInstrumentation;

    const urlDocument = {
      get URL() {
        return location.href;
      },
    };

    const navigate = (href: string) => {
      location.href = href;
      location.pathname = new URL(href).pathname;
    };

    // Mirrors initSDK: Browser* processors run before Page* processors, and
    // session-part-end listeners (LoAF, max scroll depth, rage clicks) emit
    // logs while the part ends.
    const setup = ({ withNavigationApi }: { withNavigationApi: boolean }) => {
      userSessionManager = new EmbraceUserSessionManager({
        dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
        limitManager: new EmbraceLimitManager(DEFAULT_LIMITS),
        perf: new OTelPerformanceManager(),
        storage: setupTestStorage(),
        visibilityDoc: window.document,
      });
      manager = new EmbracePageManager({
        navigationHost: withNavigationApi
          ? { navigation: navigation as unknown as Navigation, location }
          : { location },
        userSessionManager,
        useDocumentTitleAsPageLabel: false,
      });

      spanExporter = new InMemorySpanExporter();
      const tracerProvider = new TracerProvider({
        spanProcessors: [
          new BrowserSpanProcessor({ urlDocument, pageManager: manager }),
          new PageSpanProcessor({ pageManager: manager }),
          new SimpleSpanProcessor({ exporter: spanExporter }),
        ],
      });
      logExporter = new InMemoryLogRecordExporter();
      const logger = new LoggerProvider({
        processors: [
          new BrowserLogRecordProcessor({ urlDocument, pageManager: manager }),
          new EmbraceLogRecordProcessor({ urlDocument, pageManager: manager }),
          new PageLogRecordProcessor({ pageManager: manager }),
          new SimpleLogRecordProcessor({ exporter: logExporter }),
        ],
      }).getLogger('test-logger');

      userSessionManager.setTracerProvider(tracerProvider);
      userSessionManager.addSessionPartEndedListener(() => {
        logger.emit({ body: 'session part ended' });
      });

      navigationInstrumentation = new NavigationInstrumentation({
        pageManager: manager,
      });
      navigationInstrumentation.setUserSessionManager(userSessionManager);
      navigationInstrumentation.setTracerProvider(tracerProvider);
      navigationInstrumentation.enable();

      userSessionManager.startSessionPartInternal({ reason: 'init' });
    };

    const spanSummaries = (type: string) =>
      spanExporter
        .getFinishedSpans()
        .filter((span) => span.attributes['emb.type'] === type)
        .map((span) => ({
          url: span.attributes['browser.url.full'],
          pageId: span.attributes['app.surface.id'],
        }));

    // Both URL attributes of a log must agree.
    const logSummaries = () =>
      logExporter.getFinishedLogRecords().map((log) => {
        expect(log.attributes['url.full']).to.equal(
          log.attributes['browser.url.full'],
        );
        return {
          url: log.attributes['browser.url.full'],
          pageId: log.attributes['app.surface.id'],
        };
      });

    beforeEach(() => {
      location = {
        href: 'https://example.com/home?ref=ad#top',
        pathname: '/home',
      };
      navigation = new FakeNavigation();
    });

    afterEach(() => {
      navigationInstrumentation.disable();
    });

    it("keeps the outgoing page's URL on the session part span, route span and part-end logs of a soft navigation", () => {
      setup({ withNavigationApi: true });
      const homePageId = manager.getCurrentPageId();

      navigate('https://example.com/product?id=1#reviews');
      navigation.fire('https://example.com/home?ref=ad#top');
      const productPageId = manager.getCurrentPageId();
      userSessionManager.endSessionPartInternal({ reason: 'background' });

      const home = {
        url: 'https://example.com/home?ref=ad#top',
        pageId: homePageId,
      };
      const product = {
        url: 'https://example.com/product?id=1#reviews',
        pageId: productPageId,
      };
      expect(spanSummaries('ux.session_part')).to.deep.equal([home, product]);
      expect(spanSummaries('ux.surface')).to.deep.equal([home, product]);
      expect(logSummaries()).to.deep.equal([home, product]);
    });

    it('keeps the URL before a query/hash-only soft navigation on the outgoing part', () => {
      setup({ withNavigationApi: true });

      navigate('https://example.com/home?ref=email#pricing');
      navigation.fire('https://example.com/home?ref=ad#top');
      userSessionManager.endSessionPartInternal({ reason: 'background' });

      expect(
        spanSummaries('ux.session_part').map((span) => span.url),
      ).to.deep.equal([
        'https://example.com/home?ref=ad#top',
        'https://example.com/home?ref=email#pricing',
      ]);
      expect(logSummaries().map((log) => log.url)).to.deep.equal([
        'https://example.com/home?ref=ad#top',
        'https://example.com/home?ref=email#pricing',
      ]);
    });

    it('reports the page a span completed on when it was in flight across a soft navigation', () => {
      setup({ withNavigationApi: true });
      const tracer = new TracerProvider({
        spanProcessors: [
          new BrowserSpanProcessor({ urlDocument, pageManager: manager }),
          new SimpleSpanProcessor({ exporter: spanExporter }),
        ],
      }).getTracer('test-tracer');
      const span = tracer.startSpan('in-flight');

      navigate('https://example.com/product?id=1');
      navigation.fire('https://example.com/home?ref=ad#top');
      span.end();

      const inFlight = spanExporter
        .getFinishedSpans()
        .find((finished) => finished.name === 'in-flight');
      expect(inFlight?.attributes['browser.url.full']).to.equal(
        'https://example.com/product?id=1',
      );
    });

    it('carries the current URL on parts started on foreground, web_activity and user_session_rollover', () => {
      setup({ withNavigationApi: true });
      navigate('https://example.com/product?id=1');
      navigation.fire('https://example.com/home?ref=ad#top');
      userSessionManager.endSessionPartInternal({ reason: 'background' });

      userSessionManager.startSessionPartInternal({ reason: 'foreground' });
      userSessionManager.endSessionPartInternal({ reason: 'background' });
      userSessionManager.startSessionPartInternal({ reason: 'web_activity' });
      userSessionManager.endUserSession();
      userSessionManager.endSessionPartInternal({ reason: 'background' });

      const partUrls = spanExporter
        .getFinishedSpans()
        .filter((span) => span.attributes['emb.type'] === 'ux.session_part')
        .map((span) => [
          span.attributes['emb.session_part_start_reason'],
          span.attributes['browser.url.full'],
        ]);
      expect(partUrls).to.deep.equal([
        ['init', 'https://example.com/home?ref=ad#top'],
        ['web_soft_navigation', 'https://example.com/product?id=1'],
        ['foreground', 'https://example.com/product?id=1'],
        ['web_activity', 'https://example.com/product?id=1'],
        ['user_session_rollover', 'https://example.com/product?id=1'],
      ]);
    });

    it('still sets the next route when the rollover throws', () => {
      setup({ withNavigationApi: true });
      sinon
        .stub(userSessionManager, 'rolloverSessionPartInternal')
        .throws(new Error('boom'));

      navigate('https://example.com/product?id=1');
      navigation.fire('https://example.com/home?ref=ad#top');

      expect(manager.getCurrentRoute()).to.deep.equal({ url: '/product' });
      expect(manager.getCurrentUrl()).to.equal(
        'https://example.com/product?id=1',
      );
    });

    it('falls back to document.URL when the URL changes with no Navigation API and no route reported', () => {
      setup({ withNavigationApi: false });

      navigate('https://example.com/product?id=1');
      userSessionManager.endSessionPartInternal({ reason: 'background' });

      expect(logSummaries().map((log) => log.url)).to.deep.equal([
        'https://example.com/product?id=1',
      ]);
      expect(spanSummaries('ux.surface').map((span) => span.url)).to.deep.equal(
        ['https://example.com/product?id=1'],
      );
      expect(
        spanSummaries('ux.session_part').map((span) => span.url),
      ).to.deep.equal(['https://example.com/product?id=1']);
    });
  });
});
