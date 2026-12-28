import type { AttributeValue } from '@opentelemetry/api';

export type LogMessageOptions = {
  attributes?: Record<string, AttributeValue | undefined>;
  includeStacktrace?: boolean;
  stacktrace?: string;
};

export type LogExceptionOptions = {
  handled?: boolean;
  attributes?: Record<string, AttributeValue | undefined>;
  timestamp?: number;
  handler?: ExceptionHandlerType;
};

export type ConversionAttributes = Record<string, string | number | boolean>;

export interface LogManager {
  message: (
    message: string,
    level: LogSeverity,
    options?: LogMessageOptions,
  ) => void;

  logException: (error: unknown, options?: LogExceptionOptions) => void;

  /**
   * Records a conversion, such as a completed checkout. This API is in beta and
   * may change in a minor release.
   *
   * Every call is a separate conversion, repeated calls with the same type
   * included. A session part records at most 100, and later calls are dropped.
   *
   * @param type - The application's name for the kind of conversion, case
   * sensitive. A call with an empty type is dropped, and a type longer than 128
   * characters is truncated.
   * @param attributes - Details of the conversion, such as an order total,
   * recorded as strings. The first 100 are kept, with keys truncated to 128
   * characters and values to 1024.
   */
  logConversion: (type: string, attributes?: ConversionAttributes) => void;
}

export type LogSeverity = 'info' | 'warning' | 'error';

export type ExceptionHandlerType =
  | 'global_exception'
  | 'promise_rejection'
  | 'manual';
