import type { Context, Tracer } from '@opentelemetry/api';
import { context, trace } from '@opentelemetry/api';
import type {
  ExtendedSpan,
  ExtendedSpanOptions,
  TraceManager,
  TraceManagerArgs,
} from '../../api-traces/index.ts';
import { EMB_TYPES, KEY_EMB_TYPE } from '../../constants/index.ts';
import { EmbraceExtendedSpan } from './EmbraceExtendedSpan.ts';

export class EmbraceTraceManager implements TraceManager {
  private readonly _tracer: Tracer;

  public constructor({
    tracerProvider: globalTraceProviderOverride,
  }: TraceManagerArgs = {}) {
    const tracerProvider = globalTraceProviderOverride ?? trace;

    this._tracer = tracerProvider.getTracer('embrace-web-sdk-traces');
  }

  public startSpan(
    name: string,
    options: ExtendedSpanOptions = {},
    ctx?: Context,
  ): ExtendedSpan {
    const spanOptions: ExtendedSpanOptions = {
      ...options,
      attributes: { ...options.attributes, [KEY_EMB_TYPE]: EMB_TYPES.Perf },
    };

    const activeContext = options.parentSpan
      ? trace.setSpan(context.active(), options.parentSpan)
      : ctx;

    return EmbraceExtendedSpan.from(
      this._tracer.startSpan(name, spanOptions, activeContext),
    );
  }

  public setSpan: TraceManager['setSpan'] = trace.setSpan;

  public getSpan(context: Context): ExtendedSpan | undefined {
    const span = trace.getSpan(context);

    if (span) {
      return EmbraceExtendedSpan.from(span);
    }

    return undefined;
  }
}
