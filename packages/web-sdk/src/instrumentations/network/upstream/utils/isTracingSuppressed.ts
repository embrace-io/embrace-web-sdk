/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Copied from OpenTelemetry Browser
 * https://github.com/open-telemetry/opentelemetry-browser/blob/60fbd296ea3db6261c823abfd4a6673c971c3c2e/packages/instrumentation/src/utils/isTracingSuppressed.ts
 */

import type { Context } from '@opentelemetry/api';
import { createContextKey } from '@opentelemetry/api';

// Same key as `suppressTracing()` in `@opentelemetry/core`. `createContextKey`
// returns `Symbol.for(description)`, so this matches any copy of core without
// depending on it.
const SUPPRESS_TRACING_KEY = createContextKey(
  'OpenTelemetry SDK Context Key SUPPRESS_TRACING',
);

/** Whether `ctx` was marked by `suppressTracing()` from `@opentelemetry/core`. */
export function isTracingSuppressed(ctx: Context): boolean {
  return ctx.getValue(SUPPRESS_TRACING_KEY) === true;
}
