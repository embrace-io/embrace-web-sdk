# Local debugging collector

This is a simple collector for local debugging and testing purposes. It listens on port 3001 for OTLP HTTP requests and logs the received data to the console. It accepts connections on loopback only (`127.0.0.1` and `::1`), so other machines cannot reach it.
It runs automatically when you run `npm run dev` in the root of the repository.

## Usage

To start the server, run:

```bash
npm run dev
```

And update your .env file to point to the local collector:

```
# demo/frontend/.env

VITE_DATA_URL=http://localhost:3001
```

### Capturing payloads

The console shows a summary of each payload. To keep the payloads themselves, set `EMB_CAPTURE_FILE` to a file path:

```bash
EMB_CAPTURE_FILE=/tmp/embrace-payloads.ndjson npm run dev
```

The collector appends each accepted ingest request, on both route families, to that file as one JSON line: `receivedAt`, `path`, `appId` and `deviceId` (the `X-EM-AID` and `X-EM-DID` headers, or `null`), and `request`, the decoded OTLP/JSON body. It skips requests it drops or rejects, and the file grows until you delete it.

The file includes the keepalive `fetch` requests the SDK sends while the page unloads, which Playwright request listeners do not see.

## Endpoints

The collector serves two ingest route families: Embrace ingest (`embrace-ingest.ts`) and OTLP ingest (`otlp-ingest.ts`).

### Embrace ingest

The Embrace ingest routes, `/v2/spans` and `/v2/logs` (prefix matches), mirror production (`data.emb-api.com`). Production answers every ingest request with `200` and `0` before it validates anything, so bad payloads never get an error response. This collector replies the same way (except for the `415` below), and still applies production's checks: a valid `X-EM-AID` and `X-EM-DID`, a body within the 3 MiB limit, gzipped JSON, and exactly one resource. Where production silently discards a request, the collector logs a warning naming the reason, what was wrong, and the request's headers and size. If the collector itself fails while recording a payload, it still replies `200` and `0` but logs an error with the stack trace. Preflights on these routes get production's `200` with a 20-day `Access-Control-Max-Age`. `/` answers `200` with `0`, and unknown paths get `404` with `1`.

### OTLP ingest

The collector also accepts standard OTLP/HTTP, so stock OpenTelemetry exporters can send to it without Embrace-specific configuration:

| Path          | Signal  |
| ------------- | ------- |
| `/v1/traces`  | traces  |
| `/v1/logs`    | logs    |
| `/v1/metrics` | metrics |

These routes accept OTLP/JSON (`application/json`), with or without `Content-Encoding: gzip`, and respond as the [OTLP specification](https://opentelemetry.io/docs/specs/otlp/#otlphttp) describes. Bodies over 20 MiB get `413`. Protobuf (`application/x-protobuf`) is rejected with `415`, so point the JSON exporters (for example `@opentelemetry/exporter-trace-otlp-http`) at the collector, not the `-proto` ones.

### SDK contract check

Requests carrying the Embrace SDK's `X-EM-AID` or `X-EM-DID` header must declare `Content-Type: application/json` and `Content-Encoding: gzip` on both Embrace and OTLP ingest routes, as the SDK always does. Any other headers get `415` and are logged as a broken SDK contract.

### Revalidated resources

`/revalidation/script.js`, `/revalidation/style.css` and `/revalidation/image.gif` are served with an `ETag` and `Cache-Control: no-cache`, and answer a matching `If-None-Match` with `304`. `public/cdn/revalidation.html` loads them, so a second load of that page revalidates all three.

## Integration tests

This server is also used in the integration tests to verify that logs and traces are being sent correctly. `GET /redirect?to=<target>` answers `302` to one of a fixed set of URLs on `http://127.0.0.1:3001`, the same server under another host name, since Playwright cannot fulfill a route with a redirect status. The request only picks a target (`fetch` or `xhr`), so it cannot redirect anywhere else. `GET /delay?ms=<n>` answers `204` after `n` milliseconds (at most 10000), since WebKit fires no `XMLHttpRequest` timeout for a request Playwright holds. `GET /received-payloads?userSessionId=<id>` returns every spans and logs payload that carries the user session ID, in arrival order (the server keeps the latest 10000), so a test can read what a page sent while it unloaded. `DELETE /received-payloads` clears them.
