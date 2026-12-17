import type {
  IAnyValue,
  IEvent,
  IExportLogsServiceRequest,
  IExportTraceServiceRequest,
  IKeyValue,
  ILink,
  ILogRecord,
  IResource,
  ISpan,
} from '../types.ts';

// Golden comparison reduces both sides to this shape and deep-compares it, so
// every field the canonical form keeps is compared and nothing else is.
// OTLP/JSON encoders may omit a field that holds its proto3 default, so an
// absent field reads as that default and an absent body as an empty one.
type Canonical =
  | string
  | number
  | boolean
  | null
  | Canonical[]
  | { [key: string]: Canonical };

// The value changes on every run; only its key and AnyValue type are compared.
const IGNORED_VALUE_KEYS = new Set([
  'emb.sdk_startup_duration',
  'emb.sdk_load_origin_offset',
  'emb.sdk_init_origin_offset',
  'emb.user_session_start_ts',
  // Date.now() minus the performance clock, rounded to ms; jitters between -1 and 1 across runs.
  'emb.perf_clock_lag_ms',
  'emb.perf_clock_lag_delta_ms',
  // CI runs on Linux, devs might use different OS, thus different user agent
  'user_agent.original',
  // navigator.deviceMemory reports the host's RAM, which differs between CI runners and dev machines
  'device_memory',
  'emb.js_file_bundle_ids',
  'emb.web_vital.attribution.elementRenderDelay',
  // FCP is reported when the browser delivers the PerformanceObserver entry,
  // which can fire before or after document.readyState reaches 'complete'
  // depending on render timing. The value oscillates between 'dom-interactive'
  // and 'complete' across CI runs.
  'emb.web_vital.attribution.loadState',
  'emb.web_vital.attribution.timeToFirstByte',
  'emb.web_vital.attribution.redirect',
  'emb.web_vital.attribution.domainLookup',
  'emb.web_vital.attribution.tcpConnection',
  'emb.web_vital.attribution.tlsNegotiation',
  'emb.web_vital.attribution.serverResponse',
  'emb.web_vital.attribution.unattributed',
  'emb.web_vital.attribution.waitingDuration',
  'emb.web_vital.attribution.cacheDuration',
  'emb.web_vital.attribution.dnsDuration',
  'emb.web_vital.attribution.connectionDuration',
  'emb.web_vital.attribution.requestDuration',
  'emb.web_vital.attribution.firstByteToFCP',
  'emb.web_vital.attribution.resourceLoadDelay',
  'emb.web_vital.attribution.resourceLoadDuration',
  'emb.web_vital.delta',
  'emb.web_vital.id',
  'emb.web_vital.value',
  'browser.web_vital.delta',
  'browser.web_vital.id',
  'browser.web_vital.navigation_id',
  'browser.web_vital.value',
  'tap.coords',
  'first_interaction.x',
  'first_interaction.y',
  'first_interaction.time',
  'dom_state.images_above_fold.timestamp',
  'dom_state.images_above_fold.capture_time',
  // Sums and counts over every long animation frame of the part, which
  // include load-time frames that pass the 50ms threshold on some runs only.
  'emb.tbd.loaf_total_duration',
  'emb.tbd.loaf_work_duration',
  'emb.tbd.loaf_style_and_layout_duration',
  'emb.tbd.loaf_count',
  'emb.tbd.loaf_longest_duration',
  'emb.tbd.loaf_longest_duration_excluding_first',
  // Paint and decode times of the element, as offsets from zero time.
  'emb.element_timing.render_time',
  'emb.element_timing.load_time',
  'emb.element_timing.start_time',
  // navigation_id is the browser's own ID for the navigation, and
  // interaction_id is an Event Timing interactionId, which the spec starts at
  // a random offset.
  'emb.soft_navigation.navigation_id',
  'emb.soft_navigation.interaction_id',
  'browser.web_vital.interaction_id',
  // Timings of the navigation and its paint.
  'emb.soft_navigation.start_time',
  'emb.soft_navigation.duration',
  'emb.soft_navigation.paint_time',
  'emb.soft_navigation.presentation_time',
  // The IDs of the spans and logs that started within the navigation's
  // window, a few milliseconds wide, so both which signals fall inside it and
  // their random IDs change between runs.
  'emb.soft_navigation.span_ids',
  'emb.soft_navigation.log_ids',
  'emb.soft_navigation.span_id_types',
  'emb.soft_navigation.log_id_types',
]);

// Random per run, but which records share a value is part of the contract
// (every record of a part carries that part's ID), so each distinct value is
// replaced by its first-seen ordinal instead of being ignored.
const ID_KEYS = new Set([
  'log.record.uid',
  'emb.app_instance_id',
  'emb.session_part_id',
  'emb.user_session_id',
  'emb.user_session_previous_id',
  'app.surface.id',
]);
const ID_FORMAT = /^[0-9A-F]{32}$/;

// Frame URLs carry line and column offsets into the minified bundle, which
// move with every build, and Playwright's own frames appear in stacks of code
// it evaluates. Only whether a stack was captured is compared.
const STACK_KEYS = new Set(['emb.stacktrace.js', 'exception.stacktrace']);
const STACK = '<stack>';

// Vite fingerprints each bundle with a content hash, so the bundle's URL and
// byte sizes change with every SDK change.
const HASHED_ASSET = /(\/assets\/[\w.-]+?)-[\w-]{8}\.(js|css)\b/g;
const ASSET_SIZE_KEYS = new Set([
  'browser.resource_timing.transfer_size',
  'browser.resource_timing.encoded_body_size',
  'browser.resource_timing.decoded_body_size',
  'http.response_content_length',
  'http.response_content_length_uncompressed',
]);
const URL_KEYS = ['url.full', 'http.url'];

// Favicons are fetched asynchronously by the browser and may or may not
// complete before the SDK captures PerformanceResourceTiming entries. The
// SDK's own uploads are instrumented like any other fetch, so whether one has
// resolved by the time the part flushes depends on how fast the test got there.
const EXCLUDED_SPAN_URLS = [
  /\/favicon\.ico$/,
  /^http:\/\/localhost:3001\/v2\/(logs|spans|config)\b/,
];

// The web-vitals attribution object carries raw timings, so only its shape
// and non-numeric values are compared.
const BODY_SHAPE_ONLY_KEY = 'browser.web_vital.name';

// JSON summaries of long animation frame scripts, keyed by script URL.
const LOAF_SCRIPTS_KEY = 'emb.web_vital.attribution.loaf_scripts';
const LOAF_SCRIPTS_EVENT_NAME = 'emb-loaf-scripts';

// documentLoad gets a paint event only when the paint entry exists by the
// time the load event ends, which differs from run to run. Firefox
// occasionally reports a non-zero unload time for the initial about:blank,
// which adds the unload events.
const PAINT_EVENTS = new Set(['firstPaint', 'firstContentfulPaint']);
const RACY_SPAN_EVENTS = new Set([
  ...PAINT_EVENTS,
  'unloadEventStart',
  'unloadEventEnd',
]);

// The events web-common adds to a fetch or XHR span from the request's
// PerformanceResourceTiming entry.
const RESOURCE_TIMING_EVENTS = new Set([
  'fetchStart',
  'domainLookupStart',
  'domainLookupEnd',
  'connectStart',
  'secureConnectionStart',
  'connectEnd',
  'requestStart',
  'responseStart',
  'responseEnd',
]);

const ROOT = '<root>';
const EXTERNAL = '<external>';
const NO_SPAN = '<none>';
const ID_MARKER = '__id';

const stringAttribute = (
  attributes: IKeyValue[],
  key: string,
): string | undefined =>
  attributes.find((attribute) => attribute.key === key)?.value.stringValue;

const urlOf = (attributes: IKeyValue[]): string | undefined => {
  for (const key of URL_KEYS) {
    const value = stringAttribute(attributes, key);

    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
};

const isHashedAsset = (url: string | undefined): boolean =>
  url !== undefined && new RegExp(HASHED_ASSET.source).test(url);

const canonicalString = (value: string): string =>
  value.replace(HASHED_ASSET, '$1-<hash>.$2');

const canonicalAnyValue = (value: IAnyValue | undefined): Canonical => {
  if (!value) {
    return { empty: true };
  }

  if (value.stringValue !== undefined) {
    return { string: canonicalString(value.stringValue) };
  }

  if (value.boolValue !== undefined) {
    return { bool: value.boolValue };
  }

  // OTLP/JSON may encode a 64-bit integer as a string or a number.
  if (value.intValue !== undefined) {
    return { int: Number(value.intValue) };
  }

  if (value.doubleValue !== undefined) {
    return { double: value.doubleValue };
  }

  if (value.arrayValue !== undefined) {
    return { array: value.arrayValue.values.map(canonicalAnyValue) };
  }

  if (value.kvlistValue !== undefined) {
    return { kvlist: canonicalAttributes(value.kvlistValue.values) };
  }

  if (value.bytesValue !== undefined) {
    return { bytes: value.bytesValue };
  }

  return { empty: true };
};

const maskedValue = (value: IAnyValue): Canonical => {
  const canonical = canonicalAnyValue(value) as Record<string, Canonical>;
  const [type] = Object.keys(canonical);

  // A JS number is exported as intValue only when it happens to be whole.
  return {
    [type === 'int' || type === 'double' ? 'number' : type]: '<ignored>',
  };
};

const canonicalAttributes = (
  attributes: IKeyValue[],
  { maskAssetSizes = false } = {},
): Canonical => {
  const result: Record<string, Canonical> = {};

  for (const { key, value } of [...attributes].sort((a, b) =>
    a.key.localeCompare(b.key),
  )) {
    // Keep a repeated key visible instead of letting the second overwrite the first.
    const slot = key in result ? `${key} (duplicate)` : key;

    if (ID_KEYS.has(key) && value.stringValue !== undefined) {
      result[slot] = ID_FORMAT.test(value.stringValue)
        ? { string: { [ID_MARKER]: value.stringValue } }
        : { string: value.stringValue };
    } else if (STACK_KEYS.has(key) && value.stringValue !== undefined) {
      result[slot] = { string: value.stringValue === '' ? '' : STACK };
    } else if (key === LOAF_SCRIPTS_KEY && value.stringValue !== undefined) {
      result[slot] = canonicalLoafScripts(value.stringValue);
    } else if (
      IGNORED_VALUE_KEYS.has(key) ||
      (maskAssetSizes && ASSET_SIZE_KEYS.has(key))
    ) {
      result[slot] = maskedValue(value);
    } else {
      result[slot] = canonicalAnyValue(value);
    }
  }

  return result;
};

// The body repeats the attribution fields that are also flattened into
// emb.web_vital.attribution.* attributes, so it ignores the same ones.
const IGNORED_ATTRIBUTION_PREFIX = 'emb.web_vital.attribution.';

const numbersMasked = (value: unknown): Canonical => {
  if (typeof value === 'number') {
    return '<number>';
  }

  if (Array.isArray(value)) {
    return value.map(numbersMasked);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [
          key,
          IGNORED_VALUE_KEYS.has(`${IGNORED_ATTRIBUTION_PREFIX}${key}`)
            ? '<ignored>'
            : numbersMasked(entry),
        ]),
    );
  }

  return value as Canonical;
};

// Every value is a duration or a count. A load-time frame attributes work to
// the hashed bundle on some runs only, so its key is dropped, and the keys
// left pin which scripts were attributed, including the URL truncation.
const canonicalLoafScripts = (json: string): Canonical => {
  let scripts: unknown;

  try {
    scripts = JSON.parse(json);
  } catch {
    return { string: '<unparseable JSON>' };
  }

  if (
    scripts === null ||
    typeof scripts !== 'object' ||
    Array.isArray(scripts)
  ) {
    return { string: '<not a script summary>' };
  }

  return {
    json: Object.fromEntries(
      Object.entries(scripts)
        .filter(([url]) => !isHashedAsset(url))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([url, summary]) => [url, numbersMasked(summary)]),
    ),
  };
};

const canonicalBody = (record: ILogRecord): Canonical => {
  const body = record.body;

  if (
    record.eventName === LOAF_SCRIPTS_EVENT_NAME &&
    body?.stringValue !== undefined
  ) {
    return canonicalLoafScripts(body.stringValue);
  }

  const shapeOnly = record.attributes.some(
    (attribute) => attribute.key === BODY_SHAPE_ONLY_KEY,
  );

  if (shapeOnly && body?.stringValue !== undefined) {
    try {
      return { json: numbersMasked(JSON.parse(body.stringValue)) };
    } catch {
      return { string: '<unparseable JSON>' };
    }
  }

  return canonicalAnyValue(body);
};

const canonicalEvent = (event: IEvent, maskAssetSizes: boolean): Canonical => ({
  name: event.name,
  attributes: canonicalAttributes(event.attributes, { maskAssetSizes }),
  droppedAttributesCount: event.droppedAttributesCount ?? 0,
});

const sortedByContent = (entities: Canonical[]): Canonical[] =>
  entities
    .map((entity) => ({ entity, sortKey: sortKeyOf(entity) }))
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map(({ entity }) => entity);

// IDs are masked in the sort key so emission order, not random IDs, cannot
// change which entity is compared against which.
const sortKeyOf = (entity: Canonical): string =>
  JSON.stringify(entity, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && ID_MARKER in value
      ? '<id>'
      : value,
  );

const spanNameResolver = (spans: ISpan[]) => {
  const names = new Map(spans.map((span) => [span.spanId, span.name]));

  return (spanId: string | undefined): string => {
    if (!spanId) {
      return ROOT;
    }

    return names.get(spanId) ?? EXTERNAL;
  };
};

const canonicalLink = (
  link: ILink,
  resolveName: (spanId: string | undefined) => string,
): Canonical => ({
  target: resolveName(link.spanId),
  attributes: canonicalAttributes(link.attributes),
  droppedAttributesCount: link.droppedAttributesCount ?? 0,
  traceState: link.traceState ?? '',
  flags: link.flags ?? 0,
});

type CanonicalOptions = {
  // For a test that holds the load event until both paint entries exist, so
  // the documentLoad paint events no longer race the load event.
  keepPaintEvents?: boolean;
  // For fetch and XHR spans in a browser that attaches their resource timing
  // events on some runs only.
  ignoreResourceTimingEvents?: boolean;
};

const TRACEPARENT_KEY = 'emb.w3c_traceparent';
const TRACEPARENT_FORMAT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

// The traceparent a network span records carries random IDs, so it is
// compared by whether it names the span's own context, which is the contract.
const canonicalTraceparent = (span: ISpan, value: string): string => {
  const match = TRACEPARENT_FORMAT.exec(value);

  if (!match) {
    return value;
  }

  const [, traceId, spanId, flags] = match;
  const context =
    traceId === span.traceId && spanId === span.spanId
      ? '<own span context>'
      : '<another span context>';

  return `00-${context}-${flags}`;
};

const withCanonicalTraceparent = (span: ISpan): IKeyValue[] =>
  span.attributes.map((attribute) =>
    attribute.key === TRACEPARENT_KEY &&
    attribute.value.stringValue !== undefined
      ? {
          key: attribute.key,
          value: {
            stringValue: canonicalTraceparent(
              span,
              attribute.value.stringValue,
            ),
          },
        }
      : attribute,
  );

const canonicalSpan = (
  span: ISpan,
  resolveName: (spanId: string | undefined) => string,
  {
    keepPaintEvents = false,
    ignoreResourceTimingEvents = false,
  }: CanonicalOptions,
): Canonical => {
  const maskAssetSizes = isHashedAsset(urlOf(span.attributes));
  const isRacyEvent = (event: IEvent) =>
    (RACY_SPAN_EVENTS.has(event.name) &&
      !(keepPaintEvents && PAINT_EVENTS.has(event.name))) ||
    (ignoreResourceTimingEvents && RESOURCE_TIMING_EVENTS.has(event.name));

  return {
    name: span.name,
    kind: span.kind,
    parent: resolveName(span.parentSpanId),
    status: {
      code: span.status.code ?? 0,
      message: span.status.message ?? '',
    },
    traceState: span.traceState ?? '',
    flags: span.flags ?? 0,
    attributes: canonicalAttributes(withCanonicalTraceparent(span), {
      maskAssetSizes,
    }),
    droppedAttributesCount: span.droppedAttributesCount ?? 0,
    events: sortedByContent(
      (span.events ?? [])
        .filter((event) => !isRacyEvent(event))
        .map((event) => canonicalEvent(event, maskAssetSizes)),
    ),
    droppedEventsCount: span.droppedEventsCount ?? 0,
    links: sortedByContent(
      (span.links ?? []).map((link) => canonicalLink(link, resolveName)),
    ),
    droppedLinksCount: span.droppedLinksCount ?? 0,
    endsAfterStart:
      BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano),
  };
};

const canonicalLogRecord = (
  record: ILogRecord,
  resolveName: (spanId: string | undefined) => string,
): Canonical => ({
  eventName: record.eventName ?? '',
  severityNumber: record.severityNumber ?? 0,
  severityText: record.severityText ?? '',
  body: canonicalBody(record),
  attributes: canonicalAttributes(record.attributes),
  droppedAttributesCount: record.droppedAttributesCount ?? 0,
  flags: record.flags ?? 0,
  // The span a record belongs to is exported in a different request, so it
  // resolves to a name only when a sequence includes that request.
  span: record.traceId && record.spanId ? resolveName(record.spanId) : NO_SPAN,
});

const canonicalResource = (resource: IResource | undefined): Canonical =>
  resource
    ? {
        attributes: canonicalAttributes(resource.attributes),
        droppedAttributesCount: resource.droppedAttributesCount ?? 0,
      }
    : null;

const isExcludedSpan = (span: ISpan): boolean => {
  const url = urlOf(span.attributes);

  return (
    url !== undefined && EXCLUDED_SPAN_URLS.some((pattern) => pattern.test(url))
  );
};

// Upstream instrumentation versions move with every dependency update, which
// would otherwise force a golden regeneration on each one.
const UPSTREAM_SCOPE_PREFIX = '@opentelemetry/';

const scopeKey = (scope: { name?: string; version?: string } | undefined) => {
  const name = scope?.name ?? '';
  const version = name.startsWith(UPSTREAM_SCOPE_PREFIX)
    ? '<upstream>'
    : (scope?.version ?? '');

  return `${name}@${version}`;
};

// Replaces each distinct ID with its ordinal in document order, so two
// payloads match when their IDs are shared by the same records.
const withIdOrdinals = (value: Canonical): Canonical => {
  const ordinals = new Map<string, number>();

  const visit = (node: Canonical): Canonical => {
    if (Array.isArray(node)) {
      return node.map(visit);
    }

    if (node !== null && typeof node === 'object') {
      const id = node[ID_MARKER];

      if (typeof id === 'string') {
        const ordinal = ordinals.get(id) ?? ordinals.size + 1;
        ordinals.set(id, ordinal);

        return `<id#${ordinal.toString()}>`;
      }

      return Object.fromEntries(
        Object.entries(node).map(([key, entry]) => [key, visit(entry)]),
      );
    }

    return node;
  };

  return visit(value);
};

const spansOfTraceRequest = (request: IExportTraceServiceRequest): ISpan[] =>
  (request.resourceSpans ?? []).flatMap((resourceSpans) =>
    resourceSpans.scopeSpans.flatMap((scopeSpans) => scopeSpans.spans ?? []),
  );

// Returns the form before ID ordinals, so a sequence can number the IDs of
// several requests with one map.
const canonicalTraceRequest = (
  request: IExportTraceServiceRequest,
  resolveName: (spanId: string | undefined) => string,
  options: CanonicalOptions,
): Canonical =>
  (request.resourceSpans ?? []).map((resourceSpans) => ({
    resource: canonicalResource(resourceSpans.resource),
    schemaUrl: resourceSpans.schemaUrl ?? '',
    scopes: resourceSpans.scopeSpans
      .map((scopeSpans) => ({
        scope: scopeKey(scopeSpans.scope),
        schemaUrl: scopeSpans.schemaUrl ?? '',
        spans: sortedByContent(
          (scopeSpans.spans ?? [])
            .filter((span) => !isExcludedSpan(span))
            .map((span) => canonicalSpan(span, resolveName, options)),
        ),
      }))
      .filter((scope) => scope.spans.length > 0)
      .sort((a, b) => a.scope.localeCompare(b.scope)),
  }));

const canonicalLogsRequest = (
  request: IExportLogsServiceRequest,
  resolveName: (spanId: string | undefined) => string,
): Canonical =>
  (request.resourceLogs ?? []).map((resourceLogs) => ({
    resource: canonicalResource(resourceLogs.resource),
    schemaUrl: resourceLogs.schemaUrl ?? '',
    scopes: resourceLogs.scopeLogs
      .map((scopeLogs) => ({
        scope: scopeKey(scopeLogs.scope),
        schemaUrl: scopeLogs.schemaUrl ?? '',
        logRecords: sortedByContent(
          (scopeLogs.logRecords ?? []).map((record) =>
            canonicalLogRecord(record, resolveName),
          ),
        ),
      }))
      .sort((a, b) => a.scope.localeCompare(b.scope)),
  }));

const isTraceRequest = (
  data: Record<string, unknown>,
): data is IExportTraceServiceRequest => 'resourceSpans' in data;

const canonicalPayload = (
  data: Record<string, unknown>,
  resolveName: (spanId: string | undefined) => string,
  options: CanonicalOptions = {},
): Canonical =>
  isTraceRequest(data)
    ? { traces: canonicalTraceRequest(data, resolveName, options) }
    : {
        logs: canonicalLogsRequest(
          data as IExportLogsServiceRequest,
          resolveName,
        ),
      };

const canonicalExportRequest = (
  data: Record<string, unknown>,
  options: CanonicalOptions = {},
): Canonical =>
  withIdOrdinals(
    canonicalPayload(
      data,
      spanNameResolver(isTraceRequest(data) ? spansOfTraceRequest(data) : []),
      options,
    ),
  );

// One ordinal map across every payload, in the order given, so an ID shared
// between requests (a user session continued by the next part, a part ID on a
// later log record) must still be shared. A parent, link target or log
// record's span exported in another payload of the sequence resolves to its
// name, not to <external>.
const canonicalExportSequence = (
  payloads: Record<string, unknown>[],
): Canonical => {
  const resolveName = spanNameResolver(
    payloads.flatMap((data) =>
      isTraceRequest(data) ? spansOfTraceRequest(data) : [],
    ),
  );

  return withIdOrdinals(
    payloads.map((data) => canonicalPayload(data, resolveName)),
  );
};

const noSpans = spanNameResolver([]);

const canonicalStandaloneLogRecord = (record: ILogRecord): Canonical =>
  withIdOrdinals(canonicalLogRecord(record, noSpans));

// Keeps the order the test gives, so the records are compared position by
// position and their IDs are numbered across the whole list.
const canonicalStandaloneLogRecords = (records: ILogRecord[]): Canonical =>
  withIdOrdinals(records.map((record) => canonicalLogRecord(record, noSpans)));

export type { Canonical, CanonicalOptions };
export {
  canonicalExportRequest,
  canonicalExportSequence,
  canonicalStandaloneLogRecord,
  canonicalStandaloneLogRecords,
  RESOURCE_TIMING_EVENTS,
  spansOfTraceRequest,
};
