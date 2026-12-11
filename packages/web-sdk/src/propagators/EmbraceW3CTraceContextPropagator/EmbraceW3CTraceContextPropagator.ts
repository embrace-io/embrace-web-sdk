import type { Context, TextMapSetter } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { KEY_EMB_W3C_TRACEPARENT } from '../../constants/index.ts';

export class EmbraceW3CTraceContextPropagator extends W3CTraceContextPropagator {
  public override inject(
    context: Context,
    carrier: unknown,
    setter: TextMapSetter,
  ) {
    // W3CTraceContextPropagator injects nothing without a span either.
    const span = trace.getSpan(context);
    if (!span) {
      return;
    }
    // The traceparent is taken from the setter instead of read back from the
    // carrier because XhrInstrumentation passes the XMLHttpRequest, which
    // exposes no request headers, until
    // https://github.com/open-telemetry/opentelemetry-browser/pull/609 ships.
    // The "xhr carrier" test in setupDefaultInstrumentations.test.ts fails on
    // the release that includes it: bump the dependency and read the carrier.
    let traceparent: string | undefined;
    super.inject(context, carrier, {
      set: (target, key, value) => {
        setter.set(target, key, value);
        if (key === 'traceparent') {
          traceparent = value;
        }
      },
    });
    // Headers.set() drops the header silently under the request-no-cors guard,
    // so a Headers carrier is read back to record only what the request sends.
    if (carrier instanceof Headers) {
      traceparent = carrier.get('traceparent') ?? undefined;
    }
    if (traceparent) {
      span.setAttribute(KEY_EMB_W3C_TRACEPARENT, traceparent);
    }
  }
}
