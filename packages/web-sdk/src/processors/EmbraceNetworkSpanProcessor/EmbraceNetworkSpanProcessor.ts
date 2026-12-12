import type { AttributeValue } from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';
import { millisToHrTime } from '@opentelemetry/core';
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import { ATTR_URL_FULL } from '@opentelemetry/semantic-conventions';
import {
  EMB_TYPES,
  KEY_EMB_IS_EMBRACE_EXPORT,
  KEY_EMB_TYPE,
} from '../../constants/index.ts';
import type { AbsoluteTime, PerformanceManager } from '../../utils/index.ts';
import {
  createPerformanceObserver,
  DRIFT_THRESHOLD_MS,
  getResourceTimingMarks,
  isNetworkSpan,
} from '../../utils/index.ts';
import type { EmbraceNetworkSpanProcessorArgs } from './types.ts';

const INITIATOR_TYPE_BY_SCOPE: ReadonlyMap<string, string> = new Map([
  ['@opentelemetry/browser-instrumentation/fetch', 'fetch'],
  ['@opentelemetry/browser-instrumentation/xhr', 'xmlhttprequest'],
]);
const MAX_OBSERVED_ENTRIES = 100;
const MAX_PENDING_REQUESTS = 50;
// An entry that reaches the observer after its span ended arrives within
// milliseconds; a request that records none must not wait forever.
const LATE_ENTRY_MS = 1000;
// Timing APIs coarsen timestamps, so an entry can read up to a millisecond
// earlier than the span's start.
const COARSENING_MS = 1;
// The instrumentations send the request right after starting its span, with
// only requestHook and header injection in between, so a later entry belongs
// to another request.
const MAX_REQUEST_DELAY_MS = 100;

interface NetworkRequestStart {
  url: string;
  // The URL without a fragment, which WebKit leaves out of an entry's name.
  name: string;
  initiatorType: string;
  startOffset: number;
  // Time origin as the wall clock saw it when the span started.
  wallOrigin: AbsoluteTime;
}

interface PendingNetworkRequest extends NetworkRequestStart {
  span: Span;
  endOffset: number;
}

/**
 * Sets emb.type on network spans, flags requests to the given exporter
 * endpoints with emb.is_embrace_export, and adds the request's resource timing
 * marks as events to fetch and XHR spans.
 */
export class EmbraceNetworkSpanProcessor implements SpanProcessor {
  private readonly _embraceExporterEndpoints: ReadonlySet<string>;
  private readonly _perf: PerformanceManager;
  private readonly _requests = new WeakMap<Span, NetworkRequestStart>();
  private readonly _usedEntries = new WeakSet<PerformanceEntry>();
  private readonly _observer: PerformanceObserver | null;
  private _observedEntries: PerformanceResourceTiming[] = [];
  private _pendingRequests: PendingNetworkRequest[] = [];

  public constructor({
    embraceExporterEndpoints = [],
    perf,
  }: EmbraceNetworkSpanProcessorArgs) {
    // The fetch/XHR instrumentations record url.full as an href resolved against document.baseURI.
    this._embraceExporterEndpoints = new Set(
      embraceExporterEndpoints.map(normalizeUrl),
    );
    this._perf = perf;
    // The performance buffer stops recording at its size limit, 250 entries by
    // default, while an observer still receives every entry.
    this._observer = createPerformanceObserver<PerformanceResourceTiming>(
      'resource',
      (entry) => {
        this._observe(entry);
      },
      { buffered: false, diag },
    );
  }

  public forceFlush(): Promise<void> {
    return Promise.resolve(undefined);
  }

  public onStart(span: Span): void {
    const url = span.attributes[ATTR_URL_FULL];
    const initiatorType = INITIATOR_TYPE_BY_SCOPE.get(
      span.instrumentationScope.name,
    );
    if (initiatorType && typeof url === 'string') {
      const startOffset = this._perf.getOffsetFromOrigin();
      // Read at start: a hook can change url.full before onEnding, and the
      // entry's name is the requested URL.
      this._requests.set(span, {
        url,
        name: withoutFragment(url),
        initiatorType,
        startOffset,
        wallOrigin: Date.now() - startOffset,
      });
    }
  }

  // In onEnding so the span's own hooks, such as applyCustomAttributesOnSpan, have run.
  public onEnding(span: Span): void {
    if (isNetworkSpan(span)) {
      span.attributes[KEY_EMB_TYPE] = EMB_TYPES.Network;
      if (this._isExportRequest(span.attributes[ATTR_URL_FULL])) {
        span.attributes[KEY_EMB_IS_EMBRACE_EXPORT] = true;
      }
    }
    const request = this._requests.get(span);
    if (!request) {
      return;
    }
    this._requests.delete(span);
    try {
      const entry = this._takeEntry(request);
      if (entry) {
        for (const { name, time } of this._events(request, entry)) {
          span.addEvent(name, time);
        }
      } else {
        this._pendingRequests.push({
          ...request,
          span,
          endOffset: this._perf.getOffsetFromOrigin(),
        });
        if (this._pendingRequests.length > MAX_PENDING_REQUESTS) {
          this._pendingRequests.shift();
        }
      }
    } catch (e) {
      diag.error('failed to add resource timing events to a network span', e);
    }
  }

  public onEnd(this: void): void {
    // do nothing.
  }

  public shutdown(): Promise<void> {
    this._observer?.disconnect();
    this._observedEntries = [];
    this._pendingRequests = [];
    return Promise.resolve(undefined);
  }

  private _isExportRequest(url: AttributeValue | undefined): boolean {
    return typeof url === 'string' && this._embraceExporterEndpoints.has(url);
  }

  // Like an offset passed to EmbraceExtendedSpan: anchored to the span's
  // Date.now() start, unless a sleep separates them.
  private _events(
    { wallOrigin }: NetworkRequestStart,
    entry: PerformanceResourceTiming,
  ): Array<{ name: string; time: AbsoluteTime }> {
    return getResourceTimingMarks(entry).map(({ name, offset }) => {
      const anchoredTime = wallOrigin + offset;
      const correctedTime = this._perf.offsetToAbsoluteTime(
        offset,
        entry.startTime,
      );
      return {
        name,
        time:
          Math.abs(correctedTime - anchoredTime) > DRIFT_THRESHOLD_MS
            ? correctedTime
            : anchoredTime,
      };
    });
  }

  private _observe(entry: PerformanceResourceTiming): void {
    if (
      !isNetworkEntry(entry) ||
      this._usedEntries.has(entry) ||
      this._completePendingRequest(entry)
    ) {
      return;
    }
    this._observedEntries.push(entry);
    if (this._observedEntries.length > MAX_OBSERVED_ENTRIES) {
      this._observedEntries.shift();
    }
  }

  // A fetch with a body, and an XHR, have their entry in the performance
  // buffer when the instrumentation ends the span, while the buffer has room.
  // Chromium records an empty-body fetch's entry later, and observers can
  // deliver an entry later, so the span then waits for it.
  private _takeEntry(
    request: NetworkRequestStart,
  ): PerformanceResourceTiming | undefined {
    for (const entry of this._observer?.takeRecords() ?? []) {
      if (entry instanceof PerformanceResourceTiming) {
        this._observe(entry);
      }
    }
    const buffered = performance.getEntriesByName(request.url, 'resource');
    if (request.name !== request.url) {
      buffered.push(...performance.getEntriesByName(request.name, 'resource'));
    }
    let closest: PerformanceResourceTiming | undefined;
    for (const entry of [...buffered, ...this._observedEntries]) {
      if (
        entry instanceof PerformanceResourceTiming &&
        !this._usedEntries.has(entry) &&
        belongsTo(entry, request) &&
        (!closest || startGap(entry, request) < startGap(closest, request))
      ) {
        closest = entry;
      }
    }
    if (closest) {
      const matched = closest;
      this._usedEntries.add(matched);
      this._observedEntries = this._observedEntries.filter(
        (entry) => entry !== matched,
      );
    }
    return closest;
  }

  private _completePendingRequest(entry: PerformanceResourceTiming): boolean {
    const now = this._perf.getOffsetFromOrigin();
    this._pendingRequests = this._pendingRequests.filter(
      ({ endOffset }) => now - endOffset <= LATE_ENTRY_MS,
    );
    // A request also ends before its span.
    let closest: PendingNetworkRequest | undefined;
    for (const pending of this._pendingRequests) {
      if (
        belongsTo(entry, pending) &&
        entry.responseEnd <= pending.endOffset + COARSENING_MS &&
        (!closest || startGap(entry, pending) < startGap(entry, closest))
      ) {
        closest = pending;
      }
    }
    if (!closest) {
      return false;
    }
    const completed = closest;
    this._pendingRequests = this._pendingRequests.filter(
      (pending) => pending !== completed,
    );
    this._usedEntries.add(entry);
    // The span has ended, so addEvent drops events. The SDK exports the span
    // when its session part ends, normally after the entry arrived.
    for (const { name, time } of this._events(completed, entry)) {
      completed.span.events.push({
        name,
        time: millisToHrTime(time),
        attributes: {},
        droppedAttributesCount: 0,
      });
    }
    return true;
  }
}

const isNetworkEntry = (entry: PerformanceResourceTiming): boolean =>
  entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest';

// A request starts its entry after its span starts, by at most MAX_REQUEST_DELAY_MS.
const belongsTo = (
  entry: PerformanceResourceTiming,
  request: NetworkRequestStart,
): boolean =>
  entry.initiatorType === request.initiatorType &&
  withoutFragment(entry.name) === request.name &&
  entry.startTime >= request.startOffset - COARSENING_MS &&
  entry.startTime <= request.startOffset + MAX_REQUEST_DELAY_MS;

// Of several entries and spans that fit, a request's entry starts closest to
// its own span.
const startGap = (
  entry: PerformanceResourceTiming,
  request: NetworkRequestStart,
): number => Math.abs(entry.startTime - request.startOffset);

const withoutFragment = (url: string): string => {
  const hash = url.indexOf('#');
  return hash === -1 ? url : url.slice(0, hash);
};

const normalizeUrl = (url: string): string => {
  try {
    return new URL(url, document.baseURI).href;
  } catch {
    // fetch rejects the same URL at export; keep it rather than throw from init.
    return url;
  }
};
