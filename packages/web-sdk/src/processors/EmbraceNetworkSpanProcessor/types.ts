import type { PerformanceManager } from '../../utils/index.ts';

export interface EmbraceNetworkSpanProcessorArgs {
  /** Exact URLs whose network spans get `emb.is_embrace_export` set to true. */
  embraceExporterEndpoints?: readonly string[];
  /** Converts the resource timing marks added to fetch and XHR spans. */
  perf: PerformanceManager;
}
