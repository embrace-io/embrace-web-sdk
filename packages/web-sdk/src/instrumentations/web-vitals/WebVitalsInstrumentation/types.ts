import type { LogRecord } from '@opentelemetry/api';
import type { MetricWithAttribution } from 'web-vitals/attribution';

/** @deprecated All vitals metrics are tracked */
export type WebVitalOnReport = (metric: MetricWithAttribution) => void;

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
