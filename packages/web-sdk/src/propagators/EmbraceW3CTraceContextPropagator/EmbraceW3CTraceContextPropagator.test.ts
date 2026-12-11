import {
  context,
  defaultTextMapSetter,
  TraceFlags,
  trace,
} from '@opentelemetry/api';
import { TraceState } from '@opentelemetry/core';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { StackContextManager } from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import * as sinon from 'sinon';
import { setupTestTraceExporter } from '../../../tests/utils/index.ts';
import { EmbraceW3CTraceContextPropagator } from './EmbraceW3CTraceContextPropagator.ts';

const { expect } = chai;

// EmbraceExtendedSpan sets emb.perf_clock_lag_delta_ms on end, from two clocks, so its value varies by a millisecond.
describe('EmbraceW3CTraceContextPropagator', () => {
  let memoryExporter: InMemorySpanExporter;

  before(() => {
    memoryExporter = setupTestTraceExporter();

    const contextManager = new StackContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  });

  beforeEach(() => {
    memoryExporter.reset();
  });

  after(() => {
    context.disable();
  });

  it('should set a traceparent attribute on the span when injecting the traceparent header', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const headers: Record<string, string> = {};
    const span = trace.getTracer('test').startSpan('span');

    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), headers, defaultTextMapSetter);
    });

    const expectedTraceparent = `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;
    expect(headers['traceparent']).to.equal(expectedTraceparent);

    span.end();
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    const injectedSpan = finishedSpans[0];
    expect(injectedSpan.attributes).to.deep.equal({
      'emb.w3c_traceparent': expectedTraceparent,
      'emb.perf_clock_lag_delta_ms':
        injectedSpan.attributes['emb.perf_clock_lag_delta_ms'],
    });
  });

  it('should set the traceparent attribute from the setter when the carrier cannot be read back', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const setRequestHeader = sinon.spy();
    const carrier = { setRequestHeader };
    const span = trace.getTracer('test').startSpan('span');

    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), carrier, {
        set: (xhr, key, value) => xhr.setRequestHeader(key, value),
      });
    });

    const expectedTraceparent = `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;
    void expect(
      setRequestHeader.calledOnceWithExactly(
        'traceparent',
        expectedTraceparent,
      ),
    ).to.be.true;

    span.end();
    expect(memoryExporter.getFinishedSpans()[0].attributes).to.deep.equal({
      'emb.w3c_traceparent': expectedTraceparent,
    });
  });

  it('should record only the traceparent when a tracestate is injected too', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const headers: Record<string, string> = {};
    const parent = trace.setSpanContext(context.active(), {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      traceFlags: TraceFlags.SAMPLED,
      traceState: new TraceState('vendor=value'),
    });
    const span = trace.getTracer('test').startSpan('span', {}, parent);

    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), headers, defaultTextMapSetter);
    });

    const expectedTraceparent = `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;
    expect(headers).to.deep.equal({
      traceparent: expectedTraceparent,
      tracestate: 'vendor=value',
    });

    span.end();
    expect(memoryExporter.getFinishedSpans()[0].attributes).to.deep.equal({
      'emb.w3c_traceparent': expectedTraceparent,
    });
  });

  it('should set no attribute when a no-cors Request drops the header', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const headers = new Request('https://example.com/ping', { mode: 'no-cors' })
      .headers;
    const span = trace.getTracer('test').startSpan('span');

    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), headers, {
        set: (carrier: Headers, key, value) => {
          carrier.set(key, value);
        },
      });
    });

    expect(headers.get('traceparent')).to.equal(null);
    span.end();
    expect(memoryExporter.getFinishedSpans()[0].attributes).to.deep.equal({});
  });

  it('should set the traceparent attribute from a Headers carrier that keeps the header', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const headers = new Headers();
    const span = trace.getTracer('test').startSpan('span');

    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), headers, {
        set: (carrier: Headers, key, value) => {
          carrier.set(key, value);
        },
      });
    });

    const expectedTraceparent = `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`;
    expect(headers.get('traceparent')).to.equal(expectedTraceparent);
    span.end();
    expect(memoryExporter.getFinishedSpans()[0].attributes).to.deep.equal({
      'emb.w3c_traceparent': expectedTraceparent,
    });
  });

  it('should inject nothing without a span in the context', () => {
    const propagator = new EmbraceW3CTraceContextPropagator();
    const headers: Record<string, string> = {};

    propagator.inject(context.active(), headers, defaultTextMapSetter);

    expect(headers).to.deep.equal({});
  });
});
