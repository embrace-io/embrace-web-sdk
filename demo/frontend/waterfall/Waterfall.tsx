import { SpanStatusCode } from '@opentelemetry/api';
import { useEffect, useRef, useState } from 'react';
import { LogDetails, SpanDetails } from './DetailsPanel.tsx';
import { LogTable, SpanTable } from './TelemetryTables.tsx';
import type { CapturedLog, CapturedSpan } from './telemetryCapture.ts';
import {
  clearCapture,
  getCapturedLogs,
  getCapturedSpans,
  subscribe,
} from './telemetryCapture.ts';
import type { RelationTarget, Selection } from './telemetryModel.ts';
import {
  buildSpanRows,
  computeDomain,
  embTypeOf,
  formatMs,
  formatOffset,
  isNetworkSpan,
  linkedKeys,
  logColor,
  logKey,
  logMatches,
  relationsOf,
  spanColor,
  spanKey,
  spanMatches,
  textOn,
  typeColor,
  UNTYPED,
} from './telemetryModel.ts';

const ROW_HEIGHT = 26;
const DEPTH_INDENT_PX = 14;
const LOG_LANE_HEIGHT = 28;
// When zoomed, the viewport shows this many milliseconds; the rest of the
// timeline overflows horizontally and is reached by scrolling.
const ZOOM_WINDOW_MS = 1500;

const pct = (value: number): string => `${value * 100}%`;

type ListTab = 'spans' | 'logs';

interface Tip {
  // Key of the bar or dot the tip belongs to; the tip is dropped once that
  // element leaves the render, since an unmounted element fires no mouseleave.
  itemKey: string;
  title: string;
  lines: string[];
  x: number;
  y: number;
}

const Waterfall = () => {
  const [, forceRender] = useState(0);
  const [hideNetwork, setHideNetwork] = useState(false);
  const [query, setQuery] = useState('');
  const [hiddenTypes, setHiddenTypes] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [selected, setSelected] = useState<Selection | null>(null);
  const [hovered, setHovered] = useState<Selection | null>(null);
  const [listTab, setListTab] = useState<ListTab>('spans');
  const [tip, setTip] = useState<Tip | null>(null);
  // When zoomed, the timeline is rendered wider than the viewport at a fixed
  // scale (ZOOM_WINDOW_MS across the viewport) and scrolls horizontally.
  const [zoomed, setZoomed] = useState(false);
  // Counts zoom requests so a request while already zoomed still renders and
  // runs the scroll effect.
  const [zoomRequest, setZoomRequest] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollToMsRef = useRef<number | null>(null);

  useEffect(() => subscribe(() => forceRender((n) => n + 1)), []);

  const allSpans = getCapturedSpans();
  const allLogs = getCapturedLogs();

  // Type counts come from every captured span so a chip keeps its count
  // while its type is hidden.
  const typeCountMap = new Map<string, number>();
  for (const span of allSpans) {
    const type = embTypeOf(span);
    typeCountMap.set(type, (typeCountMap.get(type) ?? 0) + 1);
  }
  const typeCounts = [...typeCountMap.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const spans = allSpans.filter(
    (span) =>
      !(hideNetwork && isNetworkSpan(span)) &&
      !hiddenTypes.has(embTypeOf(span)) &&
      spanMatches(span, query),
  );
  const logs = allLogs.filter((log) => logMatches(log, query));
  const hiddenSpanCount = allSpans.length - spans.length;
  const hiddenLogCount = allLogs.length - logs.length;
  const rows = buildSpanRows(spans);
  const spanById = new Map<string, CapturedSpan>();
  for (const span of allSpans) {
    spanById.set(span.spanId, span);
  }

  // Positions are always computed against the full extent; zoom only stretches
  // the inner content width and lets it scroll.
  const domain = computeDomain(spans, logs);
  const innerWidthPct =
    zoomed && domain
      ? Math.max((domain.rangeMs / ZOOM_WINDOW_MS) * 100, 100)
      : 100;

  const ticks: number[] = [];
  if (domain) {
    // Aim for ~5 ticks across the zoomed viewport; coarser when showing it all.
    // Floor the step so a long timeline can't produce thousands of labels.
    const baseStep = zoomed
      ? ZOOM_WINDOW_MS / 5
      : Math.max(Math.round(domain.rangeMs / 6), 1);
    const tickStepMs = Math.max(baseStep, domain.rangeMs / 150);
    for (let t = 0; t <= domain.rangeMs; t += tickStepMs) {
      ticks.push(t);
    }
  }

  // After a zoom-to-span, scroll so the requested time is centered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: zoomRequest only forces the effect to run after a repeat zoom
  useEffect(() => {
    const target = scrollToMsRef.current;
    scrollToMsRef.current = null;
    const el = scrollRef.current;
    if (el == null) {
      return;
    }
    // Leaving zoom shrinks the content to fit, but the browser keeps the old
    // scroll offset and clips the left edge until it is reset.
    if (!zoomed) {
      el.scrollLeft = 0;
      return;
    }
    if (target == null || domain == null) {
      return;
    }
    const fraction = (target - domain.minMs) / domain.rangeMs;
    el.scrollLeft = fraction * el.scrollWidth - el.clientWidth / 2;
  }, [zoomRequest, zoomed, domain]);

  const selectedSpan =
    selected?.kind === 'span'
      ? (allSpans.find((span) => spanKey(span) === selected.id) ?? null)
      : null;
  const selectedLog =
    selected?.kind === 'log'
      ? (allLogs.find((log) => logKey(log) === selected.id) ?? null)
      : null;

  const targetOf = (which: Selection | null): RelationTarget | null => {
    if (which === null) return null;
    if (which.kind === 'span') {
      const span = allSpans.find(
        (candidate) => spanKey(candidate) === which.id,
      );
      return span ? { kind: 'span', span } : null;
    }
    const log = allLogs.find((candidate) => logKey(candidate) === which.id);
    return log ? { kind: 'log', log } : null;
  };
  const selectedTarget = targetOf(selected);
  const selectedRelations = selectedTarget
    ? relationsOf(selectedTarget, allSpans, allLogs)
    : null;
  // While hovering, bars and dots outside the hovered item's context dim.
  const hoveredTarget = targetOf(hovered);
  const litKeys = hoveredTarget
    ? linkedKeys(hoveredTarget, relationsOf(hoveredTarget, allSpans, allLogs))
    : null;
  const dimmed = (key: string): boolean =>
    litKeys !== null && !litKeys.has(key);

  const select = (next: Selection) => {
    setSelected(next);
    setTip(null);
  };

  const clearTip = () => {
    setTip(null);
    setHovered(null);
  };
  // A short span (a soft nav can be ~30 ms) is a hairline at full scale.
  // Zooming turns on the fixed ZOOM_WINDOW_MS scale and centers the view on it.
  const zoomToSpan = (span: CapturedSpan) => {
    scrollToMsRef.current = (span.startMs + span.endMs) / 2;
    setZoomed(true);
    setZoomRequest((count) => count + 1);
  };
  const resetZoom = () => setZoomed(false);
  const handleClear = () => {
    setZoomed(false);
    setSelected(null);
    setTip(null);
    clearCapture();
  };
  const toggleType = (type: string) => {
    setHiddenTypes((previous) => {
      const next = new Set(previous);
      if (next.has(type)) {
        next.delete(type);
      } else {
        next.add(type);
      }
      return next;
    });
  };

  const showSpanTip = (
    span: CapturedSpan,
    e: { clientX: number; clientY: number },
  ) => {
    const embType = embTypeOf(span);
    setHovered({ kind: 'span', id: spanKey(span) });
    setTip({
      itemKey: spanKey(span),
      title: span.name,
      lines: [
        embType === UNTYPED ? '' : embType,
        formatMs(span.endMs - span.startMs),
        domain
          ? `${formatOffset(span.startMs - domain.minMs)} → ${formatOffset(span.endMs - domain.minMs)}`
          : '',
        span.status.code === SpanStatusCode.ERROR
          ? `status ERROR ${span.status.message ?? ''}`.trim()
          : '',
        `${Object.keys(span.attributes).length} attributes · ${span.events.length} events`,
        'click for details, double-click to zoom',
      ].filter(Boolean),
      x: e.clientX,
      y: e.clientY,
    });
  };
  const showLogTip = (
    log: CapturedLog,
    e: { clientX: number; clientY: number },
  ) => {
    setHovered({ kind: 'log', id: logKey(log) });
    setTip({
      itemKey: logKey(log),
      title: log.eventName ?? log.embType ?? log.severityText,
      lines: [
        log.body || '(empty body)',
        `severity ${log.severityText}`,
        domain ? formatOffset(log.timeMs - domain.minMs) : '',
        `${Object.keys(log.attributes).length} attributes`,
        'click for details',
      ].filter(Boolean),
      x: e.clientX,
      y: e.clientY,
    });
  };

  // Keyboard focus has no cursor, so the tooltip anchors to the element's center.
  const centerOf = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
  };

  // Near the right/bottom third of the viewport, open the tooltip toward the
  // opposite side of the cursor so it doesn't run off the edge.
  const visibleTip =
    tip !== null &&
    (rows.some(({ span }) => spanKey(span) === tip.itemKey) ||
      logs.some((log) => logKey(log) === tip.itemKey))
      ? tip
      : null;
  const tipOpensLeft =
    visibleTip !== null && visibleTip.x > window.innerWidth * (2 / 3);
  const tipOpensUp =
    visibleTip !== null && visibleTip.y > window.innerHeight * (2 / 3);

  const errorSpanCount = spans.filter(
    (span) => span.status.code === SpanStatusCode.ERROR,
  ).length;

  return (
    <fieldset style={{ gridColumn: '1 / -1' }}>
      <legend>Waterfall</legend>
      <div className="wf-toolbar">
        <button type="button" onClick={handleClear}>
          Clear
        </button>
        {zoomed ? (
          <button type="button" onClick={resetZoom}>
            Reset zoom
          </button>
        ) : null}
        <input
          type="search"
          className="wf-search"
          aria-label="Filter spans and logs"
          placeholder="Filter by name, attribute key or value, body, ID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="wf-muted wf-check">
          <input
            type="checkbox"
            checked={hideNetwork}
            onChange={(e) => setHideNetwork(e.target.checked)}
          />{' '}
          Hide network spans
        </label>
        <span className="wf-muted wf-summary">
          {spans.length} spans
          {hiddenSpanCount > 0 ? ` (+${hiddenSpanCount} hidden)` : ''} ·{' '}
          {logs.length} logs
          {hiddenLogCount > 0 ? ` (+${hiddenLogCount} filtered out)` : ''}
          {errorSpanCount > 0 ? (
            <span className="wf-status-error"> · {errorSpanCount} errored</span>
          ) : null}
        </span>
      </div>

      {typeCounts.length > 0 ? (
        <fieldset className="wf-legend">
          <legend className="wf-visually-hidden">Span types</legend>
          {typeCounts.map(([type, count]) => {
            const color = typeColor(type === UNTYPED ? '' : type);
            const hidden = hiddenTypes.has(type);
            return (
              <button
                key={type}
                type="button"
                className={`wf-chip${hidden ? ' wf-chip-off' : ''}`}
                aria-pressed={!hidden}
                title={hidden ? 'Show this type' : 'Hide this type'}
                onClick={() => toggleType(type)}
              >
                <span
                  className="wf-dot"
                  style={{ background: type === UNTYPED ? '#71717a' : color }}
                />
                {type}
                <span className="wf-count">{count}</span>
              </button>
            );
          })}
        </fieldset>
      ) : null}

      {domain === null ? (
        <p className="wf-muted">
          {allSpans.length === 0 && allLogs.length === 0
            ? 'Nothing captured yet. Navigate between pages and emit logs; spans flush when a session part ends (on each soft navigation).'
            : 'Nothing matches the current filters.'}
        </p>
      ) : (
        <div
          ref={scrollRef}
          className="wf-timeline"
          style={{ overflowX: zoomed ? 'auto' : 'hidden' }}
        >
          <div style={{ position: 'relative', width: `${innerWidthPct}%` }}>
            {zoomed ? (
              <div className="wf-muted" style={{ fontSize: '0.72rem' }}>
                {ZOOM_WINDOW_MS / 1000}s window, scroll horizontally to pan
              </div>
            ) : null}

            {/* Span rows */}
            <div
              style={{ position: 'relative', height: rows.length * ROW_HEIGHT }}
            >
              {/* Vertical guide line per log, spanning the span rows */}
              {logs.map((log) => (
                <div
                  key={`guide-${logKey(log)}`}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    pointerEvents: 'none',
                    top: 0,
                    bottom: 0,
                    left: pct((log.timeMs - domain.minMs) / domain.rangeMs),
                    width: 1,
                    background: logColor(log.severityText),
                    opacity: 0.35,
                  }}
                />
              ))}
              {rows.map(({ span, depth }, i) => {
                const key = spanKey(span);
                const left = (span.startMs - domain.minMs) / domain.rangeMs;
                const width = (span.endMs - span.startMs) / domain.rangeMs;
                const background = spanColor(span);
                const isSelected =
                  selected?.kind === 'span' && selected.id === key;
                const isError = span.status.code === SpanStatusCode.ERROR;
                return (
                  <button
                    type="button"
                    key={key}
                    className={`wf-bar${isSelected ? ' wf-bar-selected' : ''}${dimmed(key) ? ' wf-dimmed' : ''}`}
                    aria-pressed={isSelected}
                    onMouseMove={(e) => showSpanTip(span, e)}
                    onMouseLeave={clearTip}
                    onFocus={(e) =>
                      showSpanTip(span, centerOf(e.currentTarget))
                    }
                    onBlur={clearTip}
                    onClick={() => select({ kind: 'span', id: key })}
                    onDoubleClick={() => zoomToSpan(span)}
                    style={{
                      top: i * ROW_HEIGHT,
                      height: ROW_HEIGHT - 4,
                      left: pct(left),
                      width: pct(width),
                      background,
                      color: textOn(background),
                      lineHeight: `${ROW_HEIGHT - 4}px`,
                      paddingLeft: 4 + depth * DEPTH_INDENT_PX,
                      boxShadow: isError
                        ? 'inset 0 0 0 2px #f87171'
                        : undefined,
                    }}
                  >
                    {depth > 0 ? '↳ ' : ''}
                    {span.name}
                    {span.events.length > 0 ? (
                      <>
                        <span className="wf-visually-hidden">
                          , {span.events.length} events
                        </span>
                        <span className="wf-bar-badge" aria-hidden="true">
                          {span.events.length}
                        </span>
                      </>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Log lane */}
            <div
              style={{
                position: 'relative',
                height: LOG_LANE_HEIGHT,
                borderTop: '1px solid #3f3f46',
                marginTop: 4,
              }}
            >
              {logs.map((log) => {
                const key = logKey(log);
                const isSelected =
                  selected?.kind === 'log' && selected.id === key;
                return (
                  <button
                    type="button"
                    key={`dot-${key}`}
                    className={`wf-log-dot${isSelected ? ' wf-log-dot-selected' : ''}${dimmed(key) ? ' wf-dimmed' : ''}`}
                    aria-label={
                      log.eventName ?? log.embType ?? log.severityText
                    }
                    aria-pressed={isSelected}
                    onMouseMove={(e) => showLogTip(log, e)}
                    onMouseLeave={clearTip}
                    onFocus={(e) => showLogTip(log, centerOf(e.currentTarget))}
                    onBlur={clearTip}
                    onClick={() => select({ kind: 'log', id: key })}
                    style={{
                      top: LOG_LANE_HEIGHT / 2 - 6,
                      left: pct((log.timeMs - domain.minMs) / domain.rangeMs),
                      background: logColor(log.severityText),
                    }}
                  />
                );
              })}
            </div>

            {/* Time axis */}
            <div style={{ position: 'relative', height: 16, marginTop: 4 }}>
              {ticks.map((t) => (
                <span
                  key={t}
                  className="wf-muted"
                  style={{
                    position: 'absolute',
                    left: pct(t / domain.rangeMs),
                    fontSize: '0.72rem',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {t.toFixed(0)} ms
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {domain !== null ? (
        <div className="wf-lower">
          <div className="wf-list">
            <div className="wf-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'spans'}
                className={listTab === 'spans' ? 'wf-tab-active' : ''}
                onClick={() => setListTab('spans')}
              >
                Spans <span className="wf-count">{rows.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={listTab === 'logs'}
                className={listTab === 'logs' ? 'wf-tab-active' : ''}
                onClick={() => setListTab('logs')}
              >
                Logs <span className="wf-count">{logs.length}</span>
              </button>
            </div>
            {listTab === 'spans' ? (
              <SpanTable
                rows={rows}
                domain={domain}
                selected={selected}
                onSelect={select}
              />
            ) : (
              <LogTable
                logs={logs}
                domain={domain}
                selected={selected}
                onSelect={select}
                spanById={spanById}
              />
            )}
          </div>
          <div className="wf-details">
            {selectedSpan && selectedRelations ? (
              <SpanDetails
                span={selectedSpan}
                domain={domain}
                relations={selectedRelations}
                onSelect={select}
                onZoom={zoomToSpan}
              />
            ) : selectedLog && selectedRelations ? (
              <LogDetails
                log={selectedLog}
                domain={domain}
                relations={selectedRelations}
                onSelect={select}
              />
            ) : (
              <p className="wf-muted">
                Select a span or log (in the timeline or the table) to see its
                attributes, events, status and resource.
              </p>
            )}
          </div>
        </div>
      ) : null}

      {visibleTip ? (
        <div
          className="wf-tip"
          style={{
            left: tipOpensLeft ? undefined : visibleTip.x + 14,
            right: tipOpensLeft
              ? window.innerWidth - visibleTip.x + 14
              : undefined,
            top: tipOpensUp ? undefined : visibleTip.y + 14,
            bottom: tipOpensUp
              ? window.innerHeight - visibleTip.y + 14
              : undefined,
          }}
        >
          <div style={{ fontWeight: 600, wordBreak: 'break-word' }}>
            {visibleTip.title}
          </div>
          {visibleTip.lines.map((line) => (
            <div
              key={line}
              className="wf-muted"
              style={{
                wordBreak: 'break-word',
                fontStyle: line.startsWith('click') ? 'italic' : undefined,
              }}
            >
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
};

export { Waterfall };
