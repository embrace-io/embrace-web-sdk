import type {
  ConversionAttributes,
  LogExceptionOptions,
  LogManager,
  LogMessageOptions,
  LogSeverity,
} from '../index.ts';

export class NoOpLogManager implements LogManager {
  public logException(_error: unknown, _options?: LogExceptionOptions) {
    // no op
  }

  public logConversion(_type: string, _attributes?: ConversionAttributes) {
    // no op
  }

  public message(
    _message: string,
    _level: LogSeverity,
    _options?: LogMessageOptions,
  ) {
    // no op
  }
}
