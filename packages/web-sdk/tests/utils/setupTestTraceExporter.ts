import { trace } from '@opentelemetry/api';
import type { SpanProcessor } from '@opentelemetry/sdk-trace';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { EmbraceTracerProvider } from '../../src/managers/EmbraceTraceManager/index.ts';
import type { PerformanceManager } from '../../src/utils/PerformanceManager/index.ts';
import { OTelPerformanceManager } from '../../src/utils/PerformanceManager/index.ts';

/**
 * Sets up an in-memory trace exporter for tests.
 * It returns an instance of InMemorySpanExporter, hooked into a SimpleSpanProcessor, and the
 * SDK's EmbraceTracerProvider, so span times are kept on the SDK clock as in production. A test
 * on a fake clock passes the same `perf` it gives the code under test, as initSDK does.
 * */
export const setupTestTraceExporter = (
  spanProcessors: SpanProcessor[] = [],
  perf: PerformanceManager = new OTelPerformanceManager(),
) => {
  const memoryExporter = new InMemorySpanExporter();
  const tracerProvider = new EmbraceTracerProvider({
    perf,
    spanProcessors: [
      ...spanProcessors,
      new SimpleSpanProcessor({ exporter: memoryExporter }),
    ],
  });
  trace.setGlobalTracerProvider(tracerProvider);
  return memoryExporter;
};
