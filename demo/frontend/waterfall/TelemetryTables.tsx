import { SpanStatusCode } from '@opentelemetry/api';
import type { CapturedLog, CapturedSpan } from './telemetryCapture.ts';
import type { Domain, Selection, SpanRow } from './telemetryModel.ts';
import {
  embTypeOf,
  formatClock,
  formatMs,
  formatOffset,
  logColor,
  logKey,
  spanColor,
  spanKey,
  spanStatusName,
  UNTYPED,
} from './telemetryModel.ts';

interface SpanTableProps {
  rows: SpanRow[];
  domain: Domain;
  selected: Selection | null;
  onSelect: (selection: Selection) => void;
}

const SpanTable = ({ rows, domain, selected, onSelect }: SpanTableProps) => {
  if (rows.length === 0) {
    return <p className="wf-muted">No spans match.</p>;
  }
  return (
    <div className="wf-table-scroll">
      <table className="session-table wf-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Start</th>
            <th>Duration</th>
            <th>Status</th>
            <th title="Attributes">Attrs</th>
            <th>Events</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ span, depth, childCount }) => {
            const key = spanKey(span);
            const isSelected = selected?.kind === 'span' && selected.id === key;
            const embType = embTypeOf(span);
            const typeLabel = embType === UNTYPED ? null : embType;
            const color = spanColor(span);
            const isError = span.status.code === SpanStatusCode.ERROR;
            return (
              <tr key={key} className={isSelected ? 'wf-row-selected' : ''}>
                <td style={{ paddingLeft: `${0.75 + depth * 1}rem` }}>
                  <span className="wf-dot" style={{ background: color }} />
                  <button
                    type="button"
                    className="wf-link"
                    aria-pressed={isSelected}
                    onClick={() => onSelect({ kind: 'span', id: key })}
                  >
                    {span.name}
                  </button>
                  {childCount > 0 ? (
                    <span className="wf-muted"> ({childCount})</span>
                  ) : null}
                </td>
                <td>{typeLabel}</td>
                <td title={formatClock(span.startMs)}>
                  {formatOffset(span.startMs - domain.minMs)}
                </td>
                <td>{formatMs(span.endMs - span.startMs)}</td>
                <td className={isError ? 'wf-status-error' : ''}>
                  {span.status.code === SpanStatusCode.UNSET
                    ? ''
                    : spanStatusName(span.status.code)}
                </td>
                <td>{Object.keys(span.attributes).length}</td>
                <td>{span.events.length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

interface LogTableProps {
  logs: CapturedLog[];
  domain: Domain;
  selected: Selection | null;
  onSelect: (selection: Selection) => void;
  spanById: Map<string, CapturedSpan>;
}

const LogTable = ({
  logs,
  domain,
  selected,
  onSelect,
  spanById,
}: LogTableProps) => {
  if (logs.length === 0) {
    return <p className="wf-muted">No logs match.</p>;
  }
  return (
    <div className="wf-table-scroll">
      <table className="session-table wf-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Severity</th>
            <th>Event name</th>
            <th>Body</th>
            <th>Span</th>
            <th title="Attributes">Attrs</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => {
            const key = logKey(log);
            const isSelected = selected?.kind === 'log' && selected.id === key;
            const parentSpan = log.spanId ? spanById.get(log.spanId) : null;
            return (
              <tr key={key} className={isSelected ? 'wf-row-selected' : ''}>
                <td title={formatClock(log.timeMs)}>
                  {formatOffset(log.timeMs - domain.minMs)}
                </td>
                <td>
                  <span
                    className="wf-dot"
                    style={{ background: logColor(log.severityText) }}
                  />
                  {log.severityText}
                </td>
                <td>
                  <button
                    type="button"
                    className="wf-link"
                    aria-pressed={isSelected}
                    onClick={() => onSelect({ kind: 'log', id: key })}
                  >
                    {log.eventName ?? log.embType ?? '(log)'}
                  </button>
                </td>
                <td className="wf-cell-body">{log.body}</td>
                <td>
                  {parentSpan ? (
                    <button
                      type="button"
                      className="wf-link"
                      onClick={() =>
                        onSelect({ kind: 'span', id: spanKey(parentSpan) })
                      }
                    >
                      {parentSpan.name}
                    </button>
                  ) : (
                    <span className="wf-muted">{log.spanId ?? ''}</span>
                  )}
                </td>
                <td>{Object.keys(log.attributes).length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export { LogTable, SpanTable };
