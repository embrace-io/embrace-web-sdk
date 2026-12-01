import type { DiagLogger } from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';
import type { PageManager, Route } from '../../api-page/index.ts';
import type { NavigationHost, TitleDocument } from '../../common/index.ts';
import type { PerformanceManager } from '../../utils/index.ts';
import { generateUUID, OTelPerformanceManager } from '../../utils/index.ts';
import type { UserSessionManagerInternal } from '../EmbraceUserSessionManager/index.ts';
import type { EmbracePageManagerArgs } from './types.ts';

export class EmbracePageManager implements PageManager {
  private _currentRoute: Route | null = null;
  private _currentPageId: string | null = null;
  private _currentUrl: string | null = null;
  private _pageLabel: string | null = null;
  private readonly _titleDocument: TitleDocument | undefined;
  private readonly _useDocumentTitleAsPageLabel: boolean;
  private readonly _routeChangedListeners: Array<(route: Route) => void> = [];
  private readonly _diag: DiagLogger;
  private readonly _navigationHost: NavigationHost;
  private readonly _userSessionManager: UserSessionManagerInternal | undefined;
  private readonly _perf: PerformanceManager;

  public constructor({
    useDocumentTitleAsPageLabel = true,
    titleDocument = window.document,
    diag: diagParam,
    navigationHost = window as NavigationHost,
    userSessionManager,
    perf = new OTelPerformanceManager(),
  }: EmbracePageManagerArgs = {}) {
    this._useDocumentTitleAsPageLabel = useDocumentTitleAsPageLabel;
    this._titleDocument = titleDocument;
    this._diag =
      diagParam ??
      diag.createComponentLogger({ namespace: 'EmbracePageManager' });
    this._navigationHost = navigationHost;
    this._userSessionManager = userSessionManager;
    this._perf = perf;

    this._navigationHost.navigation?.addEventListener(
      'currententrychange',
      this._onSoftNavigation,
    );

    this._setInitialRouteFromCurrentLocation();
  }

  public getCurrentPageId = (): string | null => this._currentPageId;

  public getCurrentRoute = () => this._currentRoute;

  // With the Navigation API every URL change sets a route, so the stored URL
  // is the current page's, except during a soft navigation's rollover, which
  // runs before the next route is set: there it is still the outgoing URL
  // while location.href is already the next one. Without the API nothing
  // rolls over on a URL change, so callers use document.URL.
  public getCurrentUrl = (): string | null =>
    this._navigationHost.navigation ? this._currentUrl : null;

  public setPageLabel = (label: string): void => {
    this._pageLabel = label;
  };

  public getPageLabel = (): string | null => {
    return (
      this._pageLabel ||
      (!this._useDocumentTitleAsPageLabel || !this._titleDocument
        ? null
        : this._titleDocument.title)
    );
  };

  public setCurrentRoute = (route: Route) => {
    if (!this._currentRoute || this._currentRoute.url !== route.url) {
      this._currentPageId = generateUUID();
    }

    this._currentRoute = route;
    this._currentUrl = this._navigationHost.location.href;

    if (route.label) {
      this._pageLabel = route.label;
    } else {
      this._pageLabel = null;
    }

    for (const listener of this._routeChangedListeners) {
      try {
        listener(route);
      } catch (error) {
        this._diag.warn('Error while executing route changed listener', error);
      }
    }
  };

  public clearCurrentRoute = () => {
    this._currentRoute = null;
    this._currentPageId = null;
    this._currentUrl = null;
    this._pageLabel = null;
  };

  public addRouteChangedListener = (
    listener: (route: Route) => void,
  ): (() => void) => {
    this._routeChangedListeners.push(listener);

    return () => {
      const index = this._routeChangedListeners.indexOf(listener);
      if (index !== -1) {
        this._routeChangedListeners.splice(index, 1);
      }
    };
  };

  private readonly _onSoftNavigation = (
    event: NavigationCurrentEntryChangeEvent,
  ): void => {
    // Skip same-URL replacements (e.g. framework hydration via history.replaceState).
    // Firefox can fire with a null `from`, unlike the spec:
    // https://bugzilla.mozilla.org/show_bug.cgi?id=1999668
    // eslint-disable-next-line baseline-js/use-baseline
    if (event.from?.url === this._navigationHost.location.href) {
      return;
    }

    this._perf.setZeroTimeOffset(event.timeStamp);

    // Order matters: rolling over first ends the outgoing route span (via the
    // session-part-ended listener) while it's still open, so it's
    // attributed to the outgoing part, and what the rollover ends still gets
    // the outgoing route's page id and URL.
    try {
      this._userSessionManager?.rolloverSessionPartInternal({
        endReason: 'web_soft_navigation',
        startReason: 'web_soft_navigation',
      });
    } catch (error) {
      // The next route must still be set, or the outgoing URL would stay
      // current until the next navigation.
      this._diag.warn('Error while rolling over the session part', error);
    }

    this._setInitialRouteFromCurrentLocation();
  };

  private readonly _setInitialRouteFromCurrentLocation = (): void => {
    const pathname = this._navigationHost.location.pathname;

    // Same pathname as the current route (e.g. only the query string
    // changed) isn't a new route — re-set it as-is (path, label, and all)
    // rather than rebuilding a partial one that drops those fields.
    if (this._currentRoute?.url === pathname && this._currentRoute.path) {
      this.setCurrentRoute(this._currentRoute);
      return;
    }

    this.setCurrentRoute({ url: pathname });
  };
}
