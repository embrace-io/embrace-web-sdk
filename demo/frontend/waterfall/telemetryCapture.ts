import type { Attributes, SpanKind, SpanStatus } from '@opentelemetry/api';
import type { ExportResult } from '@opentelemetry/core';
import { ExportResultCode, hrTimeToMilliseconds } from '@opentelemetry/core';
import type {
  LogRecordExporter,
  ReadableLogRecord,
} from '@opentelemetry/sdk-logs';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

// Demo-only visualization aid: taps the SDK's exporter chain so the waterfall
// page can draw a live waterfall of spans and logs. Not shipped in the SDK.

export interface CapturedEvent {
  id: number;
  name: string;
  timeMs: number;
  attributes: Attributes;
}

export interface CapturedLink {
  traceId: string;
  spanId: string;
  attributes: Attributes;
}

export interface CapturedSpan {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  ended: boolean;
  status: SpanStatus;
  attributes: Attributes;
  events: CapturedEvent[];
  links: CapturedLink[];
  resourceAttributes: Attributes;
  scopeName: string;
  scopeVersion: string | null;
  droppedAttributesCount: number;
  droppedEventsCount: number;
  droppedLinksCount: number;
  // Order of arrival at the exporter, as a tiebreak when start times match.
  sequence: number;
}

export interface CapturedLog {
  uid: string;
  timeMs: number;
  observedTimeMs: number;
  eventName: string | null;
  embType: string | null;
  severityText: string;
  severityNumber: number | null;
  body: string;
  spanId: string | null;
  traceId: string | null;
  attributes: Attributes;
  resourceAttributes: Attributes;
  scopeName: string;
  scopeVersion: string | null;
  droppedAttributesCount: number;
  sequence: number;
}

const capturedSpans: CapturedSpan[] = [];
const capturedLogs: CapturedLog[] = [];
const listeners = new Set<() => void>();
let sequence = 0;

const notify = () => {
  for (const listener of listeners) {
    listener();
  }
};

export const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getCapturedSpans = (): readonly CapturedSpan[] => capturedSpans;
export const getCapturedLogs = (): readonly CapturedLog[] => capturedLogs;

export const clearCapture = (): void => {
  capturedSpans.length = 0;
  capturedLogs.length = 0;
  notify();
};

const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

export class CapturingSpanExporter implements SpanExporter {
  public export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    for (const span of spans) {
      capturedSpans.push({
        spanId: span.spanContext().spanId,
        traceId: span.spanContext().traceId,
        parentSpanId: span.parentSpanContext?.spanId ?? null,
        name: span.name,
        kind: span.kind,
        startMs: hrTimeToMilliseconds(span.startTime),
        endMs: hrTimeToMilliseconds(span.endTime),
        ended: span.ended,
        status: span.status,
        attributes: { ...span.attributes },
        events: span.events.map((event) => ({
          id: sequence++,
          name: event.name,
          timeMs: hrTimeToMilliseconds(event.time),
          attributes: { ...event.attributes },
        })),
        links: span.links.map((link) => ({
          traceId: link.context.traceId,
          spanId: link.context.spanId,
          attributes: { ...link.attributes },
        })),
        resourceAttributes: { ...span.resource.attributes },
        scopeName: span.instrumentationScope.name,
        scopeVersion: span.instrumentationScope.version ?? null,
        droppedAttributesCount: span.droppedAttributesCount,
        droppedEventsCount: span.droppedEventsCount,
        droppedLinksCount: span.droppedLinksCount,
        sequence: sequence++,
      });
    }
    // Capture already succeeded; report success before notifying subscribers so
    // a throwing listener can't leave the export promise unsettled.
    resultCallback({ code: ExportResultCode.SUCCESS });
    notify();
  }

  public shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export class CapturingLogExporter implements LogRecordExporter {
  public forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  public export(
    logs: ReadableLogRecord[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    for (const record of logs) {
      capturedLogs.push({
        uid: stringOrNull(record.attributes['log.record.uid']) ?? '',
        timeMs: hrTimeToMilliseconds(record.hrTime),
        observedTimeMs: hrTimeToMilliseconds(record.hrTimeObserved),
        eventName: record.eventName ?? null,
        embType: stringOrNull(record.attributes['emb.type']),
        severityText: record.severityText ?? 'unspecified',
        severityNumber: record.severityNumber ?? null,
        body: record.body == null ? '' : String(record.body),
        spanId: record.spanContext?.spanId ?? null,
        traceId: record.spanContext?.traceId ?? null,
        attributes: { ...record.attributes },
        resourceAttributes: { ...record.resource.attributes },
        scopeName: record.instrumentationScope.name,
        scopeVersion: record.instrumentationScope.version ?? null,
        droppedAttributesCount: record.droppedAttributesCount,
        sequence: sequence++,
      });
    }
    resultCallback({ code: ExportResultCode.SUCCESS });
    notify();
  }

  public shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
