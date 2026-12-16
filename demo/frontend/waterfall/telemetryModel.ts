import type { Attributes, AttributeValue } from '@opentelemetry/api';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import type { CapturedLog, CapturedSpan } from './telemetryCapture.ts';

// Shared helpers for the waterfall page: colors, filtering, the span tree and
// value formatting, so the timeline, tables and details panel agree.

export const UNTYPED = 'untyped';

export type Selection =
  | { kind: 'span'; id: string }
  | { kind: 'log'; id: string };

export const spanKey = (span: CapturedSpan): string =>
  `${span.traceId}-${span.spanId}-${span.sequence}`;

export const logKey = (log: CapturedLog): string =>
  `${log.uid || 'log'}-${log.sequence}`;

export const embTypeOf = (span: CapturedSpan): string => {
  const embType = span.attributes['emb.type'];
  return typeof embType === 'string' ? embType : UNTYPED;
};

const SEVERITY_COLOR: Record<string, string> = {
  error: '#f87171',
  fatal: '#f87171',
  warning: '#fbbf24',
  warn: '#fbbf24',
  info: '#60a5fa',
  debug: '#a78bfa',
  trace: '#a1a1aa',
};

export const logColor = (severityText: string): string =>
  SEVERITY_COLOR[severityText.toLowerCase()] ?? '#a1a1aa';

// Brand green (the Embrace accent). Other span types get hues rotated from it
// by the golden angle so each type is distinct but stays in the same family.
const SEED_HEX = '#eeff04';
const SEED_HUE = 64; // HSL hue of #eeff04
const GOLDEN_ANGLE = 137.508;

const hslToHex = (h: number, s: number, l: number): string => {
  const sN = s / 100;
  const lN = l / 100;
  const a = sN * Math.min(lN, 1 - lN);
  const channel = (n: number): string => {
    const k = (n + h / 30) % 12;
    const value = lN - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

const hashString = (value: string): number => {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
};

// Color by span type (emb.type) so all spans of a kind share a color. Session
// part spans get the brand green. Untyped spans (e.g. soft nav) fall back to
// their name so they still get a stable color.
export const typeColor = (typeKey: string): string => {
  if (typeKey === 'ux.session_part') {
    return SEED_HEX;
  }
  const hue = (SEED_HUE + (hashString(typeKey) + 1) * GOLDEN_ANGLE) % 360;
  return hslToHex(hue, 70, 62);
};

export const spanColor = (span: CapturedSpan): string => {
  const embType = embTypeOf(span);
  return typeColor(embType === UNTYPED ? span.name : embType);
};

const linearChannel = (hex: string): number => {
  const value = Number.parseInt(hex, 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

// WCAG relative luminance. Dark text reaches 4.5:1 on any fill with luminance
// above 0.18, and every generated fill (HSL lightness 62) is above that; the
// light text only serves fills darker than those.
export const textOn = (hex: string): string => {
  const luminance =
    0.2126 * linearChannel(hex.slice(1, 3)) +
    0.7152 * linearChannel(hex.slice(3, 5)) +
    0.0722 * linearChannel(hex.slice(5, 7));
  return luminance > 0.18 ? '#09090b' : '#e4e4e7';
};

// document-load emits these on the initial hard load only (one resourceFetch per
// subresource). The "Hide network spans" toggle drops them when the soft-nav
// picture needs to be readable.
const NETWORK_SPAN_NAMES = new Set([
  'resourcefetch',
  'documentfetch',
  'documentload',
]);

export const isNetworkSpan = (span: CapturedSpan): boolean => {
  const lower = span.name.toLowerCase();
  return (
    lower.startsWith('http ') ||
    NETWORK_SPAN_NAMES.has(lower) ||
    embTypeOf(span) === 'perf.network_request'
  );
};

export const formatAttributeValue = (
  value: AttributeValue | undefined,
): string => {
  if (value === undefined) {
    return '';
  }
  if (Array.isArray(value)) {
    return JSON.stringify(value);
  }
  return String(value);
};

export const sortedAttributeEntries = (
  attributes: Attributes,
): [string, AttributeValue | undefined][] =>
  Object.entries(attributes).sort(([a], [b]) => a.localeCompare(b));

const attributesMatch = (attributes: Attributes, needle: string): boolean =>
  Object.entries(attributes).some(
    ([key, value]) =>
      key.toLowerCase().includes(needle) ||
      formatAttributeValue(value).toLowerCase().includes(needle),
  );

export const spanMatches = (span: CapturedSpan, query: string): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    span.name.toLowerCase().includes(needle) ||
    span.spanId.includes(needle) ||
    span.traceId.includes(needle) ||
    attributesMatch(span.attributes, needle) ||
    span.events.some(
      (event) =>
        event.name.toLowerCase().includes(needle) ||
        attributesMatch(event.attributes, needle),
    )
  );
};

export const logMatches = (log: CapturedLog, query: string): boolean => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    log.body.toLowerCase().includes(needle) ||
    (log.eventName ?? '').toLowerCase().includes(needle) ||
    log.severityText.toLowerCase().includes(needle) ||
    (log.spanId ?? '').includes(needle) ||
    attributesMatch(log.attributes, needle)
  );
};

export interface SpanRow {
  span: CapturedSpan;
  depth: number;
  childCount: number;
}

// Orders spans depth-first by parent, so a child follows its parent and is
// indented under it. A span whose parent was not captured (or is filtered
// out) is a root. Siblings sort by start time, then arrival order.
export const buildSpanRows = (spans: readonly CapturedSpan[]): SpanRow[] => {
  const byId = new Map<string, CapturedSpan>();
  for (const span of spans) {
    byId.set(span.spanId, span);
  }
  const children = new Map<string, CapturedSpan[]>();
  const roots: CapturedSpan[] = [];
  for (const span of spans) {
    const parentId = span.parentSpanId;
    if (parentId !== null && byId.has(parentId) && parentId !== span.spanId) {
      const siblings = children.get(parentId) ?? [];
      siblings.push(span);
      children.set(parentId, siblings);
    } else {
      roots.push(span);
    }
  }
  const byStart = (a: CapturedSpan, b: CapturedSpan) =>
    a.startMs - b.startMs || a.sequence - b.sequence;
  const rows: SpanRow[] = [];
  const visited = new Set<string>();
  const visit = (span: CapturedSpan, depth: number) => {
    if (visited.has(span.spanId)) return;
    visited.add(span.spanId);
    const kids = (children.get(span.spanId) ?? []).sort(byStart);
    rows.push({ span, depth, childCount: kids.length });
    for (const kid of kids) {
      visit(kid, depth + 1);
    }
  };
  for (const root of roots.sort(byStart)) {
    visit(root, 0);
  }
  return rows;
};

export const spanKindName = (kind: SpanKind): string =>
  SpanKind[kind] ?? String(kind);

export const spanStatusName = (code: SpanStatusCode): string =>
  SpanStatusCode[code] ?? String(code);

export const formatMs = (ms: number): string =>
  Math.abs(ms) >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;

export const formatOffset = (ms: number): string =>
  `${ms >= 0 ? '+' : ''}${formatMs(ms).replace(' ', ' ')}`;

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hour12: false,
});

export const formatClock = (epochMs: number): string =>
  clockFormat.format(new Date(epochMs));

export interface Domain {
  minMs: number;
  rangeMs: number;
}

// Positions everything against a shared [minMs, maxMs] domain so spans and logs
// line up in time. Returns null when there is nothing to draw. Folds min/max in
// a loop rather than spreading into Math.min/max, which throws on large inputs
// (the capture arrays grow unbounded until Clear).
export const computeDomain = (
  spans: readonly CapturedSpan[],
  logs: readonly CapturedLog[],
): Domain | null => {
  if (spans.length === 0 && logs.length === 0) {
    return null;
  }
  let minMs = Number.POSITIVE_INFINITY;
  let maxMs = Number.NEGATIVE_INFINITY;
  const track = (value: number) => {
    if (value < minMs) minMs = value;
    if (value > maxMs) maxMs = value;
  };
  for (const span of spans) {
    track(span.startMs);
    track(span.endMs);
  }
  for (const log of logs) {
    track(log.timeMs);
  }
  return { minMs, rangeMs: Math.max(maxMs - minMs, 1) };
};

export interface Relations {
  // Spans reachable through parentSpanId: real OTel context.
  ancestors: CapturedSpan[];
  descendants: CapturedSpan[];
  // Logs whose span context is the span itself; for a log, the span it names.
  contextLogs: CapturedLog[];
  contextSpan: CapturedSpan | null;
  // Other spans sharing the trace ID that are not already in the chain.
  sameTrace: CapturedSpan[];
  // Soft-navigation spans that list this span or log in their ID attributes.
  softNavigations: CapturedSpan[];
  // IDs the soft-navigation span itself lists, when the target is one.
  windowSpans: CapturedSpan[];
  windowLogs: CapturedLog[];
  // Membership by attribute, not context.
  sessionPart: CapturedSpan | null;
  surface: CapturedSpan | null;
}

const SOFT_NAVIGATION_SPAN_IDS = 'emb.soft_navigation.span_ids';
const SOFT_NAVIGATION_LOG_IDS = 'emb.soft_navigation.log_ids';
const SESSION_PART_ID = 'emb.session_part_id';
const SURFACE_ID = 'app.surface.id';

const stringList = (value: AttributeValue | undefined): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

const stringAttribute = (
  attributes: Attributes,
  key: string,
): string | null => {
  const value = attributes[key];
  return typeof value === 'string' ? value : null;
};

export type RelationTarget =
  | { kind: 'span'; span: CapturedSpan }
  | { kind: 'log'; log: CapturedLog };

export const relationsOf = (
  target: RelationTarget,
  allSpans: readonly CapturedSpan[],
  allLogs: readonly CapturedLog[],
): Relations => {
  const byId = new Map<string, CapturedSpan>();
  const childrenOf = new Map<string, CapturedSpan[]>();
  for (const span of allSpans) {
    byId.set(span.spanId, span);
    if (span.parentSpanId !== null) {
      const siblings = childrenOf.get(span.parentSpanId) ?? [];
      siblings.push(span);
      childrenOf.set(span.parentSpanId, siblings);
    }
  }

  const self = target.kind === 'span' ? target.span : null;
  const selfId = target.kind === 'span' ? target.span.spanId : null;
  const selfUid = target.kind === 'log' ? target.log.uid : null;
  const attributes =
    target.kind === 'span' ? target.span.attributes : target.log.attributes;

  const ancestors: CapturedSpan[] = [];
  const seen = new Set<string>();
  let cursor = self?.parentSpanId ?? null;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    ancestors.push(parent);
    cursor = parent.parentSpanId;
  }

  const descendants: CapturedSpan[] = [];
  const queue = selfId === null ? [] : [...(childrenOf.get(selfId) ?? [])];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next || visited.has(next.spanId)) continue;
    visited.add(next.spanId);
    descendants.push(next);
    queue.push(...(childrenOf.get(next.spanId) ?? []));
  }

  const contextLogs =
    selfId === null ? [] : allLogs.filter((log) => log.spanId === selfId);
  const contextSpan =
    target.kind === 'log' && target.log.spanId !== null
      ? (byId.get(target.log.spanId) ?? null)
      : null;

  const traceId =
    target.kind === 'span' ? target.span.traceId : target.log.traceId;
  const inChain = new Set([
    ...ancestors.map((span) => span.spanId),
    ...descendants.map((span) => span.spanId),
    ...(selfId === null ? [] : [selfId]),
  ]);
  const sameTrace =
    traceId === null
      ? []
      : allSpans.filter(
          (span) => span.traceId === traceId && !inChain.has(span.spanId),
        );

  const softNavigations = allSpans.filter((span) =>
    selfId !== null
      ? stringList(span.attributes[SOFT_NAVIGATION_SPAN_IDS]).includes(selfId)
      : selfUid !== null &&
        selfUid !== '' &&
        stringList(span.attributes[SOFT_NAVIGATION_LOG_IDS]).includes(selfUid),
  );

  const windowSpanIds = new Set(
    stringList(attributes[SOFT_NAVIGATION_SPAN_IDS]),
  );
  const windowLogIds = new Set(stringList(attributes[SOFT_NAVIGATION_LOG_IDS]));
  const windowSpans = allSpans.filter((span) => windowSpanIds.has(span.spanId));
  const windowLogs = allLogs.filter((log) => windowLogIds.has(log.uid));

  const sessionPartId = stringAttribute(attributes, SESSION_PART_ID);
  const sessionPart =
    sessionPartId === null
      ? null
      : (allSpans.find(
          (span) =>
            span.spanId !== selfId &&
            embTypeOf(span) === 'ux.session_part' &&
            stringAttribute(span.attributes, SESSION_PART_ID) === sessionPartId,
        ) ?? null);
  const surfaceId = stringAttribute(attributes, SURFACE_ID);
  const surface =
    surfaceId === null
      ? null
      : (allSpans.find(
          (span) =>
            span.spanId !== selfId &&
            embTypeOf(span) === 'ux.surface' &&
            stringAttribute(span.attributes, SURFACE_ID) === surfaceId,
        ) ?? null);

  return {
    ancestors,
    descendants,
    contextLogs,
    contextSpan,
    sameTrace,
    softNavigations,
    windowSpans,
    windowLogs,
    sessionPart,
    surface,
  };
};

// Keys lit while hovering: everything joined by context or by an explicit ID
// list. Membership (session part, surface) is left out on purpose.
export const linkedKeys = (
  target: RelationTarget,
  relations: Relations,
): Set<string> => {
  const keys = new Set<string>();
  keys.add(target.kind === 'span' ? spanKey(target.span) : logKey(target.log));
  for (const span of [
    ...relations.ancestors,
    ...relations.descendants,
    ...relations.sameTrace,
    ...relations.softNavigations,
    ...relations.windowSpans,
  ]) {
    keys.add(spanKey(span));
  }
  if (relations.contextSpan) keys.add(spanKey(relations.contextSpan));
  for (const log of [...relations.contextLogs, ...relations.windowLogs]) {
    keys.add(logKey(log));
  }
  return keys;
};
