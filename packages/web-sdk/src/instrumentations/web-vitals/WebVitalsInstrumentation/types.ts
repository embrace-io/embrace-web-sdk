import type { LogRecord } from '@opentelemetry/api';
import type {
  Metric,
  MetricWithAttribution,
  ReportOpts,
} from 'web-vitals/attribution';

export type WebVitalOnReport = (metric: MetricWithAttribution) => void;

export type WebVitalListeners = Record<
  Metric['name'],
  ((onReport: WebVitalOnReport, opts?: ReportOpts) => void) | undefined
>;

/** Options of the default web vitals instrumentation. */
export interface WebVitalsInstrumentationArgs {
  /**
   * @experimental
   * When true, sets the log record body to the JSON-stringified
   * `web-vitals` attribution object for the metric.
   *
   * `applyCustomLogRecordData` runs after the body is set.
   * If the hook assigns a new `body`, it will overwrite the attribution data.
   */
  includeRawAttribution?: boolean;
  applyCustomLogRecordData?: (logRecord: LogRecord) => void;
  /**
   * When true, reports web vitals for each soft navigation in single-page apps
   * (SPAs), in addition to the initial hard navigation. Does not have any effect
   * in browsers that do not support the Soft Navigations API.
   *
   * Defaults to `true`.
   */
  reportSoftNavs?: boolean;
  urlAttribution?: boolean;
}
