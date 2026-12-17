import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import type { ReactNode } from 'react';
import { Component } from 'react';
import {
  MemoryRouter,
  Outlet,
  Route,
  Routes,
  useNavigate,
} from 'react-router-domv6plus';
import * as sinon from 'sinon';
import { UUID_PATTERN } from '../../../../../../tests/utils/constants.ts';
import {
  setupTestStorage,
  setupTestTraceExporter,
  TEST_DYNAMIC_CONFIG_MANAGER,
} from '../../../../../../tests/utils/index.ts';
import { render } from '../../../../../../tests/utils/react/reactTestUtils.ts';
import { runReactRouterTest } from '../../../../../../tests/utils/react/sharedTests.ts';
import {
  About,
  Home,
  Product,
  ProductDetails,
} from '../../../../../../tests/utils/react/testComponents.tsx';
import { page } from '../../../../../api-page/index.ts';
import { session } from '../../../../../api-sessions/index.ts';
import type { UserSessionManagerInternal } from '../../../../../managers/index.ts';
import {
  DEFAULT_LIMITS,
  EmbraceLimitManager,
  EmbracePageManager,
  EmbraceUserSessionManager,
} from '../../../../../managers/index.ts';
import { PageSpanProcessor } from '../../../../../processors/index.ts';
import { OTelPerformanceManager } from '../../../../../utils/index.ts';
import { NavigationInstrumentation } from '../../index.ts';
import { withEmbraceRouting } from './withEmbraceRouting.ts';

const { expect } = chai;

const EmbraceRoutes = withEmbraceRouting(Routes);

const renderReactApp = () => {
  const Switcher = () => {
    const navigate = useNavigate();
    const handleNavigation = (path: string) => {
      navigate(path);
    };

    return (
      <EmbraceRoutes>
        <Route path="/" element={<Home onNavigate={handleNavigation} />} />
        <Route
          path="/about"
          element={<About onNavigate={handleNavigation} />}
        />
        <Route
          path="/product/:id"
          element={
            <>
              <Product onNavigate={handleNavigation} />
              <Outlet />
            </>
          }
        >
          <Route
            path="/product/:id/details"
            element={<ProductDetails onNavigate={handleNavigation} />}
          />
          <Route
            path="more-details"
            element={<div>Product Details Relative</div>}
          />
        </Route>
      </EmbraceRoutes>
    );
  };

  return render(
    <MemoryRouter>
      <Switcher />
    </MemoryRouter>,
  );
};

describe('ReactRouterV6Declarative', () => {
  let pageManager: EmbracePageManager;
  let memoryExporter: InMemorySpanExporter;
  let userSessionManager: UserSessionManagerInternal;

  before(() => {
    userSessionManager = new EmbraceUserSessionManager({
      dynamicConfigManager: TEST_DYNAMIC_CONFIG_MANAGER,
      limitManager: new EmbraceLimitManager(DEFAULT_LIMITS),
      perf: new OTelPerformanceManager(),
      storage: setupTestStorage(),
      visibilityDoc: window.document,
    });

    session.setGlobalUserSessionManager(userSessionManager);

    pageManager = new EmbracePageManager();
    page.setGlobalPageManager(pageManager);

    memoryExporter = setupTestTraceExporter([
      new PageSpanProcessor({
        pageManager,
      }),
    ]);

    // Enabled after the tracer provider is registered, as in initSDK: enabling
    // first would open the already-current route's span on the API's no-op tracer.
    new NavigationInstrumentation().enable({ pageManager });
  });

  it('create route spans', async () => {
    userSessionManager.startSessionPartInternal({ reason: 'init' });

    expect(pageManager.getCurrentPageId()).to.match(UUID_PATTERN);
    expect(pageManager.getCurrentRoute()).to.deep.equal({
      url: window.location.pathname,
    });

    const { tearDown, container } = renderReactApp();

    await runReactRouterTest({
      pageManager,
      rootElement: container,
    });

    // Ends the last navigated route's still-open span too, since a route
    // span must not outlive the session part it started in.
    userSessionManager.endSessionPartInternal({
      reason: 'user_session_ended',
      userSessionEndReason: 'manual',
    });
    tearDown();

    const routeSpans = memoryExporter
      .getFinishedSpans()
      .filter((span) => span.name !== 'emb-session-part');
    expect(routeSpans.length).to.equal(4);
    expect(routeSpans[0].name).to.equal('/');
    expect(routeSpans[1].name).to.equal('/product/:id');
    expect(routeSpans[2].name).to.equal('/product/:id/details');
    expect(routeSpans[3].name).to.equal('/product/:id/more-details');
  });
});

// Records a render error so the test can assert on it instead of React
// reporting it as uncaught.
class RecordErrors extends Component<
  { children: ReactNode; errors: unknown[] },
  { failed: boolean }
> {
  public override state: { failed: boolean } = { failed: false };

  public static getDerivedStateFromError() {
    return { failed: true };
  }

  public override componentDidCatch(error: unknown) {
    this.props.errors.push(error);
  }

  public override render() {
    return this.state.failed ? null : this.props.children;
  }
}

describe('withEmbraceRouting with real route trees', () => {
  let setCurrentRouteSpy: sinon.SinonSpy;

  const renderAt = (location: string, routes: ReactNode) => {
    const errors: unknown[] = [];
    const { container, tearDown } = render(
      <RecordErrors errors={errors}>
        <MemoryRouter initialEntries={[location]}>
          <EmbraceRoutes>{routes}</EmbraceRoutes>
        </MemoryRouter>
      </RecordErrors>,
    );
    const text = container.textContent;
    tearDown();
    return { errors, text };
  };

  beforeEach(() => {
    setCurrentRouteSpy = sinon.spy(page, 'setCurrentRoute');
  });

  afterEach(() => {
    setCurrentRouteSpy.restore();
  });

  it('renders nothing and reports no route when no route matches', () => {
    const result = renderAt(
      '/missing',
      <Route path="/about" element={<div>About</div>} />,
    );

    expect(result).to.deep.equal({ errors: [], text: '' });
    void expect(setCurrentRouteSpy.notCalled).to.be.true;
  });

  it('reports the layout path for an index route under a layout route', () => {
    const result = renderAt(
      '/',
      <Route
        path="/"
        element={
          <>
            <span>Layout </span>
            <Outlet />
          </>
        }
      >
        <Route index element={<span>Home</span>} />
      </Route>,
    );

    expect(result).to.deep.equal({ errors: [], text: 'Layout Home' });
    expect(setCurrentRouteSpy.lastCall.args[0]).to.deep.equal({
      path: '/',
      url: '/',
    });
  });
});
