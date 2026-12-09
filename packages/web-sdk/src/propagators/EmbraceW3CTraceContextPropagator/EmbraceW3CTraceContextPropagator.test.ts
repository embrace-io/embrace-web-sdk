import type { TextMapSetter } from '@opentelemetry/api';
import { context, defaultTextMapSetter, trace } from '@opentelemetry/api';
import type { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { StackContextManager } from '@opentelemetry/sdk-trace';
import * as chai from 'chai';
import { setupTestTraceExporter } from '../../../tests/utils/index.ts';
import { EmbraceW3CTraceContextPropagator } from './EmbraceW3CTraceContextPropagator.ts';

const { expect } = chai;

const headersSetter: TextMapSetter<Headers> = {
  set: (headers, key, value) => {
    headers.set(key, value);
  },
};

const xhrSetter: TextMapSetter<XMLHttpRequest> = {
  set: (xhr, key, value) => {
    xhr.setRequestHeader(key, value);
  },
};

describe('EmbraceW3CTraceContextPropagator', () => {
  let memoryExporter: InMemorySpanExporter;
  const propagator = new EmbraceW3CTraceContextPropagator();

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

  const injectWithActiveSpan = <Carrier>(
    carrier: Carrier,
    setter: TextMapSetter<Carrier>,
  ) => {
    const span = trace.getTracer('test').startSpan('span');
    context.with(trace.setSpan(context.active(), span), () => {
      propagator.inject(context.active(), carrier, setter);
    });
    span.end();
    const finishedSpans = memoryExporter.getFinishedSpans();
    expect(finishedSpans).to.have.lengthOf(1);
    return {
      attributes: finishedSpans[0].attributes,
      traceparent: `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`,
    };
  };

  it('sets emb.w3c_traceparent to the header injected into a plain object', () => {
    const headers: Record<string, string> = {};

    const { attributes, traceparent } = injectWithActiveSpan(
      headers,
      defaultTextMapSetter,
    );

    expect(headers).to.deep.equal({ traceparent });
    expect(attributes).to.deep.equal({ 'emb.w3c_traceparent': traceparent });
  });

  it('sets emb.w3c_traceparent to the header injected into a Headers instance', () => {
    const headers = new Headers();

    const { attributes, traceparent } = injectWithActiveSpan(
      headers,
      headersSetter,
    );

    expect(headers.get('traceparent')).to.equal(traceparent);
    expect(attributes).to.deep.equal({ 'emb.w3c_traceparent': traceparent });
  });

  it('sets emb.w3c_traceparent to the header injected through setRequestHeader', () => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/');
    const requestHeaders: Array<[string, string]> = [];
    xhr.setRequestHeader = (key, value) => {
      requestHeaders.push([key, value]);
    };

    const { attributes, traceparent } = injectWithActiveSpan(xhr, xhrSetter);

    expect(requestHeaders).to.deep.equal([['traceparent', traceparent]]);
    expect(attributes).to.deep.equal({ 'emb.w3c_traceparent': traceparent });
  });

  it('does not set emb.w3c_traceparent when a no-cors request drops the header', () => {
    const { headers } = new Request('https://example.com/', {
      mode: 'no-cors',
    });

    const { attributes } = injectWithActiveSpan(headers, headersSetter);

    void expect(headers.get('traceparent')).to.be.null;
    expect(attributes).to.deep.equal({});
  });

  it('does not set emb.w3c_traceparent without a span in the context', () => {
    const headers: Record<string, string> = {};
    const span = trace.getTracer('test').startSpan('span');

    propagator.inject(context.active(), headers, defaultTextMapSetter);
    span.end();

    expect(headers).to.deep.equal({});
    expect(memoryExporter.getFinishedSpans()[0].attributes).to.deep.equal({});
  });
});
