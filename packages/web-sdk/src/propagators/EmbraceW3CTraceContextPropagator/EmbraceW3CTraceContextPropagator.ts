import type { Context, TextMapSetter } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { KEY_EMB_W3C_TRACEPARENT } from '../../constants/index.ts';

const TRACEPARENT_HEADER = 'traceparent';

/**
 * Records the injected traceparent header on the span in the context as
 * emb.w3c_traceparent.
 */
export class EmbraceW3CTraceContextPropagator extends W3CTraceContextPropagator {
  public override inject(
    context: Context,
    carrier: unknown,
    setter: TextMapSetter,
  ) {
    // Taken from the setter rather than read back: a carrier such as an
    // XMLHttpRequest has no getter for the headers set on it.
    let traceparent: string | undefined;
    super.inject(context, carrier, {
      set: (injectCarrier, key, value) => {
        setter.set(injectCarrier, key, value);
        if (key === TRACEPARENT_HEADER) {
          traceparent = value;
        }
      },
    });
    // Headers.set() silently drops the header under the request-no-cors guard,
    // so the attribute reflects what the request carries.
    if (traceparent !== undefined && carrier instanceof Headers) {
      traceparent = carrier.get(TRACEPARENT_HEADER) ?? undefined;
    }

    const span = trace.getSpan(context);
    if (span && traceparent) {
      span.setAttribute(KEY_EMB_W3C_TRACEPARENT, traceparent);
    }
  }
}
