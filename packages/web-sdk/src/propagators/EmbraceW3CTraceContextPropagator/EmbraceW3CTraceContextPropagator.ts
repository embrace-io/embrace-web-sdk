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
    // The traceparent is taken from the setter instead of read back from the
    // carrier because XhrInstrumentation passes the XMLHttpRequest, which
    // exposes no request headers, until
    // https://github.com/open-telemetry/opentelemetry-browser/pull/609 ships.
    // The "xhr carrier" test in setupDefaultInstrumentations.test.ts fails on
    // the release that includes it: bump the dependency and read the carrier.
    let injected: string | undefined;
    super.inject(context, carrier, {
      set: (target, key, value) => {
        setter.set(target, key, value);
        if (key === 'traceparent') {
          injected = value;
        }
      },
    });
    // A Request built with mode no-cors drops traceparent from its Headers
    // silently, so a Headers carrier is read back and only a header the Request
    // kept is recorded. For fetch(url, init) the stock FetchInstrumentation
    // injects into a fresh Headers before the browser builds the no-cors
    // Request, so that case still records a header the browser drops.
    const traceparent =
      carrier instanceof Headers ? carrier.get('traceparent') : injected;
    if (traceparent) {
      trace
        .getSpan(context)
        ?.setAttribute(KEY_EMB_W3C_TRACEPARENT, traceparent);
    }
  }
}
