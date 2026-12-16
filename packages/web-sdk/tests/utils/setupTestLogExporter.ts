import { logs } from '@opentelemetry/api';
import type { LogRecordProcessor } from '@opentelemetry/sdk-logs';
import {
  InMemoryLogRecordExporter,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { EmbraceLoggerProvider } from '../../src/managers/EmbraceLogManager/index.ts';
import { OTelPerformanceManager } from '../../src/utils/PerformanceManager/index.ts';

/**
 * Sets up an in-memory log exporter for tests.
 * It returns an instance of InMemoryLogRecordExporter, hooked into a SimpleLogRecordProcessor, and the
 * SDK's EmbraceLoggerProvider, so logs are stamped on the SDK clock as in production.
 * */
export const setupTestLogExporter = (
  logProcessors: LogRecordProcessor[] = [],
) => {
  const memoryExporter = new InMemoryLogRecordExporter();
  const logProvider = new EmbraceLoggerProvider({
    perf: new OTelPerformanceManager(),
    processors: [
      ...logProcessors,
      new SimpleLogRecordProcessor({ exporter: memoryExporter }),
    ],
  });
  logs.setGlobalLoggerProvider(logProvider);
  return memoryExporter;
};
