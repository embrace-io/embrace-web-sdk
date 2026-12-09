import type { Attributes } from '@opentelemetry/api';
import { SpanStatusCode } from '@opentelemetry/api';
import type { ReactNode } from 'react';
import { Fragment, useState } from 'react';
import type { CapturedLog, CapturedSpan } from './telemetryCapture.ts';
import type { Domain, Selection } from './telemetryModel.ts';
import {
  embTypeOf,
  formatAttributeValue,
  formatClock,
  formatMs,
  formatOffset,
  logColor,
  logKey,
  sortedAttributeEntries,
  spanColor,
  spanKey,
  spanKindName,
  spanStatusName,
  textOn,
  UNTYPED,
} from './telemetryModel.ts';

// Attribute keys break only after a dot or underscore, never mid-word.
const KeyText = ({ text }: { text: string }) => {
  // Each part is keyed by the prefix up to and including it, which is unique.
  let prefix = '';
  const parts = text.split(/(?<=[._])/).map((part) => {
    prefix += part;
    return { part, prefix };
  });
  return (
    <>
      {parts.map(({ part, prefix }, index) => (
        <Fragment key={prefix}>
          {index > 0 ? <wbr /> : null}
          {part}
        </Fragment>
      ))}
    </>
  );
};

// Values with line breaks (stack traces, multi-line bodies) keep their layout.
const Value = ({ value }: { value: string }) =>
  value.includes('\n') ? (
    <pre className="wf-pre">{value}</pre>
  ) : (
    <span className="wf-value">{value || '—'}</span>
  );

const AttributeTable = ({
  attributes,
  emptyText,
}: {
  attributes: Attributes;
  emptyText: string;
}) => {
  const entries = sortedAttributeEntries(attributes);
  if (entries.length === 0) {
    return <p className="wf-muted">{emptyText}</p>;
  }
  return (
    <table className="wf-attrs">
      <tbody>
        {entries.map(([key, value]) => (
          <tr key={key}>
            <th scope="row">
              <KeyText text={key} />
            </th>
            <td>
              <Value value={formatAttributeValue(value)} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

const Section = ({
  title,
  count,
  open = true,
  children,
}: {
  title: string;
  count?: number;
  open?: boolean;
  children: ReactNode;
}) => (
  <details className="wf-section" open={open}>
    <summary>
      {title}
      {count !== undefined ? <span className="wf-count">{count}</span> : null}
    </summary>
    {children}
  </details>
);

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
);

const CopyButton = ({ data }: { data: unknown }) => {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard
      .writeText(JSON.stringify(data, null, 2))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => setCopied(false));
  };
  return (
    <button type="button" onClick={copy}>
      {copied ? 'Copied' : 'Copy JSON'}
    </button>
  );
};

const IdButton = ({
  id,
  onClick,
  title,
}: {
  id: string;
  onClick?: () => void;
  title?: string;
}) =>
  onClick ? (
    <button type="button" className="wf-link" onClick={onClick} title={title}>
      {id}
    </button>
  ) : (
    <code className="wf-id">{id}</code>
  );

interface SpanDetailsProps {
  span: CapturedSpan;
  domain: Domain;
  parent: CapturedSpan | null;
  childSpans: CapturedSpan[];
  relatedLogs: CapturedLog[];
  onSelect: (selection: Selection) => void;
  onZoom: (span: CapturedSpan) => void;
}

const SpanDetails = ({
  span,
  domain,
  parent,
  childSpans,
  relatedLogs,
  onSelect,
  onZoom,
}: SpanDetailsProps) => {
  const color = spanColor(span);
  const embType = embTypeOf(span);
  const typeLabel = embType === UNTYPED ? 'span' : embType;
  const statusClass =
    span.status.code === SpanStatusCode.ERROR
      ? 'wf-status-error'
      : span.status.code === SpanStatusCode.OK
        ? 'wf-status-ok'
        : 'wf-status-unset';
  return (
    <>
      <div className="wf-details-header">
        <span
          className="wf-type-chip"
          style={{ background: color, color: textOn(color) }}
        >
          {typeLabel}
        </span>
        <h3 className="wf-details-title">{span.name}</h3>
        <div className="wf-details-actions">
          <button type="button" onClick={() => onZoom(span)}>
            Zoom to span
          </button>
          <CopyButton data={span} />
        </div>
      </div>
      <dl className="wf-fields">
        <Field label="Duration">{formatMs(span.endMs - span.startMs)}</Field>
        <Field label="Start">
          {formatClock(span.startMs)}{' '}
          <span className="wf-muted">
            ({formatOffset(span.startMs - domain.minMs)})
          </span>
        </Field>
        <Field label="End">
          {formatClock(span.endMs)}{' '}
          <span className="wf-muted">
            ({formatOffset(span.endMs - domain.minMs)})
          </span>
        </Field>
        <Field label="Kind">{spanKindName(span.kind)}</Field>
        <Field label="Status">
          <span className={statusClass}>
            {spanStatusName(span.status.code)}
          </span>
          {span.status.message ? ` ${span.status.message}` : ''}
        </Field>
        <Field label="Ended">{span.ended ? 'yes' : 'no'}</Field>
        <Field label="Trace ID">
          <IdButton id={span.traceId} />
        </Field>
        <Field label="Span ID">
          <IdButton id={span.spanId} />
        </Field>
        <Field label="Parent span">
          {span.parentSpanId === null ? (
            <span className="wf-muted">none (root)</span>
          ) : parent ? (
            <IdButton
              id={`${parent.name} (${parent.spanId})`}
              title="Select parent span"
              onClick={() =>
                onSelect({
                  kind: 'span',
                  id: spanKey(parent),
                })
              }
            />
          ) : (
            <>
              <IdButton id={span.parentSpanId} />{' '}
              <span className="wf-muted">(not captured)</span>
            </>
          )}
        </Field>
        <Field label="Scope">
          {span.scopeName}
          {span.scopeVersion ? ` @ ${span.scopeVersion}` : ''}
        </Field>
        {span.droppedAttributesCount ||
        span.droppedEventsCount ||
        span.droppedLinksCount ? (
          <Field label="Dropped">
            {span.droppedAttributesCount} attributes, {span.droppedEventsCount}{' '}
            events, {span.droppedLinksCount} links
          </Field>
        ) : null}
      </dl>

      <Section title="Attributes" count={Object.keys(span.attributes).length}>
        <AttributeTable
          attributes={span.attributes}
          emptyText="No attributes."
        />
      </Section>

      <Section title="Events" count={span.events.length}>
        {span.events.length === 0 ? (
          <p className="wf-muted">No events.</p>
        ) : (
          <ol className="wf-events">
            {span.events.map((event) => (
              <li key={event.id}>
                <div className="wf-event-head">
                  <span className="wf-event-name">{event.name}</span>
                  <span className="wf-muted">
                    {formatOffset(event.timeMs - span.startMs)} into span ·{' '}
                    {formatClock(event.timeMs)}
                  </span>
                </div>
                {Object.keys(event.attributes).length > 0 ? (
                  <AttributeTable attributes={event.attributes} emptyText="" />
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </Section>

      {span.links.length > 0 ? (
        <Section title="Links" count={span.links.length}>
          <ol className="wf-events">
            {span.links.map((link) => (
              <li key={`${link.traceId}-${link.spanId}`}>
                <div className="wf-event-head">
                  <code className="wf-id">
                    {link.traceId} / {link.spanId}
                  </code>
                </div>
                {Object.keys(link.attributes).length > 0 ? (
                  <AttributeTable attributes={link.attributes} emptyText="" />
                ) : null}
              </li>
            ))}
          </ol>
        </Section>
      ) : null}

      <Section title="Child spans" count={childSpans.length} open={false}>
        {childSpans.length === 0 ? (
          <p className="wf-muted">No captured children.</p>
        ) : (
          <ul className="wf-related">
            {childSpans.map((child) => (
              <li key={`${child.spanId}-${child.sequence}`}>
                <button
                  type="button"
                  className="wf-link"
                  onClick={() =>
                    onSelect({
                      kind: 'span',
                      id: spanKey(child),
                    })
                  }
                >
                  {child.name}
                </button>{' '}
                <span className="wf-muted">
                  {formatMs(child.endMs - child.startMs)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Logs in this span"
        count={relatedLogs.length}
        open={false}
      >
        {relatedLogs.length === 0 ? (
          <p className="wf-muted">No logs carry this span's context.</p>
        ) : (
          <ul className="wf-related">
            {relatedLogs.map((log) => (
              <li key={`${log.uid}-${log.sequence}`}>
                <span
                  className="wf-dot"
                  style={{ background: logColor(log.severityText) }}
                />
                <button
                  type="button"
                  className="wf-link"
                  onClick={() =>
                    onSelect({
                      kind: 'log',
                      id: logKey(log),
                    })
                  }
                >
                  {log.eventName ?? (log.body || log.severityText)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Resource"
        count={Object.keys(span.resourceAttributes).length}
        open={false}
      >
        <AttributeTable
          attributes={span.resourceAttributes}
          emptyText="No resource attributes."
        />
      </Section>
    </>
  );
};

interface LogDetailsProps {
  log: CapturedLog;
  domain: Domain;
  parentSpan: CapturedSpan | null;
  onSelect: (selection: Selection) => void;
}

const LogDetails = ({ log, domain, parentSpan, onSelect }: LogDetailsProps) => {
  const color = logColor(log.severityText);
  return (
    <>
      <div className="wf-details-header">
        <span
          className="wf-type-chip"
          style={{ background: color, color: textOn(color) }}
        >
          {log.severityText}
        </span>
        <h3 className="wf-details-title">
          {log.eventName ?? log.embType ?? 'log'}
        </h3>
        <div className="wf-details-actions">
          <CopyButton data={log} />
        </div>
      </div>
      {log.body ? <pre className="wf-pre wf-body">{log.body}</pre> : null}
      <dl className="wf-fields">
        <Field label="Time">
          {formatClock(log.timeMs)}{' '}
          <span className="wf-muted">
            ({formatOffset(log.timeMs - domain.minMs)})
          </span>
        </Field>
        <Field label="Observed">{formatClock(log.observedTimeMs)}</Field>
        <Field label="Severity">
          {log.severityText}
          {log.severityNumber !== null ? ` (${log.severityNumber})` : ''}
        </Field>
        <Field label="Event name">
          {log.eventName ?? <span className="wf-muted">none</span>}
        </Field>
        <Field label="emb.type">
          {log.embType ?? <span className="wf-muted">none</span>}
        </Field>
        <Field label="Trace ID">
          {log.traceId ? (
            <IdButton id={log.traceId} />
          ) : (
            <span className="wf-muted">none</span>
          )}
        </Field>
        <Field label="Span">
          {log.spanId === null ? (
            <span className="wf-muted">none</span>
          ) : parentSpan ? (
            <IdButton
              id={`${parentSpan.name} (${parentSpan.spanId})`}
              title="Select span"
              onClick={() =>
                onSelect({
                  kind: 'span',
                  id: spanKey(parentSpan),
                })
              }
            />
          ) : (
            <>
              <IdButton id={log.spanId} />{' '}
              <span className="wf-muted">(not captured)</span>
            </>
          )}
        </Field>
        <Field label="Scope">
          {log.scopeName}
          {log.scopeVersion ? ` @ ${log.scopeVersion}` : ''}
        </Field>
        {log.droppedAttributesCount ? (
          <Field label="Dropped">{log.droppedAttributesCount} attributes</Field>
        ) : null}
      </dl>
      <Section title="Attributes" count={Object.keys(log.attributes).length}>
        <AttributeTable
          attributes={log.attributes}
          emptyText="No attributes."
        />
      </Section>
      <Section
        title="Resource"
        count={Object.keys(log.resourceAttributes).length}
        open={false}
      >
        <AttributeTable
          attributes={log.resourceAttributes}
          emptyText="No resource attributes."
        />
      </Section>
    </>
  );
};

export { LogDetails, SpanDetails };
