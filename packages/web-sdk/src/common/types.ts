// Useful for testing so that we can pass in a document-like object and change its visibilityState
export interface VisibilityStateDocument {
  visibilityState: DocumentVisibilityState;
  hasFocus: () => boolean;
  // Optional so test fakes that only need visibilityState/hasFocus stay
  // valid. The real `window.document` always provides these; consumers
  // that depend on document-level events (e.g., the session manager
  // listening for `visibilitychange`) guard with optional chaining.
  readyState?: DocumentReadyState;
  addEventListener?: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener?: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: EventListenerOptions | boolean,
  ) => void;
}

// lib.dom types window.navigation as always present, so this makes it optional for the browsers without the
// Navigation API. Soft navigation reads window through it, and EmbracePageManager takes an instance so tests can
// pass a stand-in.
export interface NavigationHost {
  navigation?: Navigation;
  location: { href: string; pathname: string };
}

// Useful for testing so that we can pass in a document-like object and change its URL
export interface URLDocument {
  URL: string;
}

// Useful for testing so that we can pass in a location-like object and change its pathname
export interface PathnameDocument {
  pathname: string;
}

// Useful for testing so that we can pass in a document-like object and change its title
export interface TitleDocument {
  title: string;
}

export interface AttributeScrubber {
  key: string;
  scrub: (value: string) => string;
}
