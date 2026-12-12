import type { Context, TextMapSetter } from '@opentelemetry/api';
import { defaultTextMapGetter, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { KEY_EMB_W3C_TRACEPARENT } from '../../constants/index.ts';

export class EmbraceW3CTraceContextPropagator extends W3CTraceContextPropagator {
  public override inject(
    context: Context,
    carrier: unknown,
    setter: TextMapSetter,
  ) {
    super.inject(context, carrier, setter);

    // A Request built with mode no-cors drops traceparent from its Headers
    // silently, so the carrier is read back and only a header it kept is
    // recorded. For fetch(url, init) the stock FetchInstrumentation injects
    // into a fresh Headers before the browser builds the no-cors Request, so
    // that case still records a header the browser drops.
    const traceparent =
      carrier instanceof Headers
        ? carrier.get('traceparent')
        : defaultTextMapGetter.get(carrier, 'traceparent');
    if (traceparent) {
      trace
        .getSpan(context)
        ?.setAttribute(KEY_EMB_W3C_TRACEPARENT, traceparent);
    }
  }
}
