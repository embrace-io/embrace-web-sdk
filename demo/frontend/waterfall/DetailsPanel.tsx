import type { Attributes } from '@opentelemetry/api';
import { SpanStatusCode } from '@opentelemetry/api';
import type { ReactNode } from 'react';
import { Fragment, useState } from 'react';
import type { CapturedLog, CapturedSpan } from './telemetryCapture.ts';
import type { Domain, Relations, Selection } from './telemetryModel.ts';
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

const SpanLink = ({
  span,
  onSelect,
}: {
  span: CapturedSpan;
  onSelect: (selection: Selection) => void;
}) => (
  <li>
    <span className="wf-dot" style={{ background: spanColor(span) }} />
    <button
      type="button"
      className="wf-link"
      onClick={() => onSelect({ kind: 'span', id: spanKey(span) })}
    >
      {span.name}
    </button>{' '}
    <span className="wf-muted">{formatMs(span.endMs - span.startMs)}</span>
  </li>
);

const LogLink = ({
  log,
  onSelect,
}: {
  log: CapturedLog;
  onSelect: (selection: Selection) => void;
}) => (
  <li>
    <span
      className="wf-dot"
      style={{ background: logColor(log.severityText) }}
    />
    <button
      type="button"
      className="wf-link"
      onClick={() => onSelect({ kind: 'log', id: logKey(log) })}
    >
      {log.eventName ?? (log.body || log.severityText)}
    </button>
  </li>
);

const RelationGroup = ({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) => (
  <div className="wf-relation-group">
    <div className="wf-relation-title">
      {title} <span className="wf-muted">{hint}</span>
    </div>
    <ul className="wf-related">{children}</ul>
  </div>
);

// Context relations first (parent chain, span context on logs, trace, the
// soft-navigation ID lists), then membership by attribute, labelled as such.
const RelatedSection = ({
  relations,
  onSelect,
}: {
  relations: Relations;
  onSelect: (selection: Selection) => void;
}) => {
  const {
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
  } = relations;
  const contextCount =
    ancestors.length +
    descendants.length +
    contextLogs.length +
    (contextSpan ? 1 : 0) +
    sameTrace.length +
    softNavigations.length +
    windowSpans.length +
    windowLogs.length;
  const membershipCount = (sessionPart ? 1 : 0) + (surface ? 1 : 0);
  return (
    <Section title="Related" count={contextCount + membershipCount}>
      {contextCount === 0 && membershipCount === 0 ? (
        <p className="wf-muted">Nothing captured refers to this item.</p>
      ) : null}
      {contextSpan ? (
        <RelationGroup title="Span context" hint="log emitted inside this span">
          <SpanLink span={contextSpan} onSelect={onSelect} />
        </RelationGroup>
      ) : null}
      {ancestors.length > 0 ? (
        <RelationGroup title="Ancestors" hint="parent chain, nearest first">
          {ancestors.map((span) => (
            <SpanLink key={spanKey(span)} span={span} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {descendants.length > 0 ? (
        <RelationGroup title="Descendants" hint="children and their children">
          {descendants.map((span) => (
            <SpanLink key={spanKey(span)} span={span} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {contextLogs.length > 0 ? (
        <RelationGroup title="Logs in this span" hint="log span context">
          {contextLogs.map((log) => (
            <LogLink key={logKey(log)} log={log} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {sameTrace.length > 0 ? (
        <RelationGroup title="Same trace" hint="outside the parent chain">
          {sameTrace.map((span) => (
            <SpanLink key={spanKey(span)} span={span} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {softNavigations.length > 0 ? (
        <RelationGroup
          title="Listed by soft navigation"
          hint="emb.soft_navigation.*_ids"
        >
          {softNavigations.map((span) => (
            <SpanLink key={spanKey(span)} span={span} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {windowSpans.length > 0 || windowLogs.length > 0 ? (
        <RelationGroup
          title="In this soft navigation"
          hint="emb.soft_navigation.*_ids"
        >
          {windowSpans.map((span) => (
            <SpanLink key={spanKey(span)} span={span} onSelect={onSelect} />
          ))}
          {windowLogs.map((log) => (
            <LogLink key={logKey(log)} log={log} onSelect={onSelect} />
          ))}
        </RelationGroup>
      ) : null}
      {membershipCount > 0 ? (
        <RelationGroup title="Membership" hint="by attribute, not context">
          {sessionPart ? (
            <SpanLink span={sessionPart} onSelect={onSelect} />
          ) : null}
          {surface ? <SpanLink span={surface} onSelect={onSelect} /> : null}
        </RelationGroup>
      ) : null}
    </Section>
  );
};

interface SpanDetailsProps {
  span: CapturedSpan;
  domain: Domain;
  relations: Relations;
  onSelect: (selection: Selection) => void;
  onZoom: (span: CapturedSpan) => void;
}

const SpanDetails = ({
  span,
  domain,
  relations,
  onSelect,
  onZoom,
}: SpanDetailsProps) => {
  const parent = relations.ancestors[0] ?? null;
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

      <RelatedSection relations={relations} onSelect={onSelect} />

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
  relations: Relations;
  onSelect: (selection: Selection) => void;
}

const LogDetails = ({ log, domain, relations, onSelect }: LogDetailsProps) => {
  const parentSpan = relations.contextSpan;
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
      <RelatedSection relations={relations} onSelect={onSelect} />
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
