# transitland-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `transitland_find_operators` | Find operators by name, geography, place, or Onestop ID. Returns places served and published feeds. Use `openstreetmap_search_places` to geocode places for geographic queries. | `search?`, `lat?`+`lon?`+`radius?`, `bbox?`, `onestop_id?`, `adm0_name?`, `adm1_name?`, `adm0_iso?`, `adm1_iso?`, `city_name?`, `limit?`, `after?` | `readOnlyHint: true`, `openWorldHint: true` |
| `transitland_get_operator` | Fetch an operator by Onestop ID, including agencies, places served, feeds, and source tags. | `operator_key` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `transitland_find_feeds` | Find GTFS, GTFS-Realtime, GBFS, and MDS feed metadata, URLs, and license terms by exact feed ID or by operator, spec, fetch state, or search. | `onestop_id?`, `operator_onestop_id?`, `spec?`, `search?`, `fetch_error?`, `limit?`, `after?` | `readOnlyHint: true`, `openWorldHint: true` |
| `transitland_find_routes` | Find routes near a point, within a bounding box, by operator, name, mode, stop served or Onestop ID. Returns route Onestop ID, short and long name, mode (bus, rail, ferry, subway, tram, …), brand color, and the operating agency. Geocode place names to coordinates with `openstreetmap_search_places` before passing `lat`/`lon`. | `lat?`+`lon?`+`radius?`, `bbox?`, `operator_onestop_id?`, `onestop_id?`, `route_type?`, `serves_stop_onestop_id?`, `search?`, `limit?`, `after?` | `readOnlyHint: true`, `openWorldHint: true` |
| `transitland_find_stops` | Find stops/stations by name search, point/radius, bbox, ID, location type or network. Geocode place names for geographic queries. Stop names work directly. Pass a boarding stop ID to route discovery or departures. | `lat?`+`lon?`+`radius?`, `bbox?`, `onestop_id?`, `location_type?`, `served_by_onestop_ids?`, `search?`, `limit?`, `after?` | `readOnlyHint: true`, `openWorldHint: true` |
| `transitland_get_departures` | Get stop or station departures with boarding locations, service dates, predictions when available, and stop and trip alerts. | `stop_key`, `next_seconds?`, `service_date?`, `start_time?`, `use_service_window?`, `limit?` | `readOnlyHint: true`, `openWorldHint: true` |

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `transitland://operator/{onestop_id}` | Operator record by Onestop ID — agencies, places served, published feeds, source tags. Mirrors `transitland_get_operator`. | No |
| `transitland://feed/{onestop_id}` | Feed record by Onestop ID — spec, fetch URL, license, and active and newest version metadata. The catalog entry for one feed. | No |

Both resources are convenience surfaces for clients that support injectable context. Every datum they expose is also reachable through the tool surface (`transitland_get_operator`, `transitland_find_feeds`), so tool-only clients lose nothing. Stops and routes get no resource — they're discovered in bulk by geography, not referenced by a single stable URI an agent would inject.

### Prompts

None. The published guide covers multi-step lookups. Each tool describes the IDs or filters needed for its next step.

---

## Overview

An MCP server wrapping the [Transitland v2 REST API](https://www.transit.land/documentation) — the open registry that aggregates **GTFS**, **GTFS-Realtime**, and **GBFS** feeds from thousands of transit operators worldwide. One key, one base URL (`https://transit.land/api/v2/rest`), a clean resource hierarchy: operators → feeds → routes → stops → departures.

The server answers four questions no other fleet server can at planetary scale:

1. **Which operators serve this place?** (`find_operators` near coordinates or by place name)
2. **Where do I legally get this agency's open transit data, and on what license?** (`find_feeds` — the standout value prop)
3. **What routes and stops are here?** (`find_routes`, `find_stops` by radius/bbox)
4. **When does the next vehicle leave this stop, and is that time live or scheduled?** (`get_departures` with the real-time distinction)

**Relationship to `onebusaway-mcp-server`:** complementary, not overlapping. OneBusAway is real-time-rich but instance-scoped (Puget Sound + other OBA deployments) — deep live arrivals, vehicle positions, schedule deviation. Transitland is global feed coverage (thousands of agencies everywhere) with real-time *only where a feed publishes GTFS-RT*. An agent reaches for Transitland to discover or compare systems anywhere and to find open data feeds; for deep live tracking in a configured region, OneBusAway. The boundary is drawn explicitly in tool descriptions.

**Target users:** transit riders ("what operators run in Berlin?", "when's the next departure here?"), urban and mobility planners, civic-tech and routing developers sourcing GTFS, transportation researchers comparing systems, and agents assembling a "transit profile for a place."

Global coverage. Read-only.

---

## Requirements

- Read-only access to the Transitland registry: operators, feeds, routes, stops, departures.
- **API key required**, passed as the `apikey` **query parameter** (Transitland also accepts an `apikey` header) — **not** an `Authorization: Bearer` header. Config env var: `TRANSITLAND_API_KEY`.
- **Onestop IDs are the public identifiers.** Operator lookups use Onestop IDs (`o-9q9-bart`). Feed, route, and stop exact list filters, the feed resource, and departure lookups also accept internal IDs as strings. Internal IDs are deployment-specific.
- **Place filters and geography.** Match operator records by city, region or country. For a point and radius or a bounding box, resolve the place to coordinates with `openstreetmap_search_places`.
- **Feed registry is the differentiator.** `find_feeds` surfaces fetch URL + license terms + fetch freshness for open feeds — uniquely Transitland.
- **Real-time is conditional.** Departures are scheduled unless the feed carries GTFS-RT. Surface `realtime` (boolean) and `schedule_relationship` per departure, and both the scheduled and (when present) estimated times, so a static timetable is never presented as a live prediction.
- **Rate-limited free tier.** The free key is rate-limited (Pro tier raises quotas). The service surfaces 429 as a retryable `rate_limited` error with a back-off hint.
- **Pagination via cursor.** List endpoints return `meta.after` (an integer cursor) and a `meta.next` URL. The `meta.next` URL **embeds the apikey in plaintext** — the service must never surface `meta.next` verbatim; it returns only the opaque `after` cursor for follow-up.
- **GraphQL escape hatch (not exposed).** REST is internally served by Transitland's GraphQL API. Deep nested joins beyond the REST-shaped tools are a documented out-of-scope escape hatch (the operator can query `https://transit.land/api/v2/query` directly); the MCP surface stays REST-shaped.

---

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `TransitlandService` | Transitland v2 REST API (`https://transit.land/api/v2/rest`) | All six tools and both resources |

Single service, single upstream. A thin HTTP client (native `fetch` via the framework's `fetchWithTimeout` + `withRetry`) that:

- Injects `apikey` as a query parameter on every request from `TRANSITLAND_API_KEY`.
- Exposes typed methods for each lookup: `listOperators`, `getOperator`, `listFeeds`, `listFeedsForOperator`, `getFeed`, `listRoutes`, `listStops`, and `getDepartures`.
- Normalizes the cursor: reads `meta.after`, **discards `meta.next`** (it leaks the key), returns `{ items, after?, notices? }`.
- Classifies upstream failures: 401 → `Unauthorized` (bad key), 404 → `NotFound`, 429 → retryable `RateLimited` (-32003) with `reason: rate_limited` and the declared recovery hint; 5xx/timeouts retain the framework classification.
- Holds no shared state beyond config — no caching primitive needed for v1 (the registry is read-mostly and per-call; add session caching later only if rate limits bite).

No SDK: Transitland publishes no maintained TypeScript client, and the REST surface is a handful of GET endpoints with a flat query-param contract — a direct client is simpler than wrapping a generated one and avoids a dependency. (Decision logged.)

### Resilience

| Concern | Decision |
|:--------|:---------|
| Retry boundary | `withRetry` wraps the full fetch+parse pipeline per service method. |
| Backoff | Rate-limited upstream → 1–2s base delay (matches the free-tier 429 recovery profile). |
| HTTP status | `fetchWithTimeout` classifies non-OK status codes; the service refines 401/404/429 for domain recovery messaging. |
| Parse failure | Non-JSON bodies, malformed cursors and missing or invalid record arrays produce `SerializationError`. Only an explicit empty array establishes an empty collection on HTTP 200. Transitland returns JSON errors on 4xx (verified with `{"error":"not found"}` and `{"error":"Unauthorized"}`). |

### API efficiency

| Concern | Decision |
|:--------|:---------|
| Feed versions | Use the history returned with the feed. Matching `feed_state.feed_version.id` to `feed_versions[].id` recovers active calendar dates without a second request. |
| `meta.next` leak | Never surfaced; only the integer `after` cursor is returned for pagination. |
| Field bloat | Operator/agency `geometry` polygons and route/stop geometry are large coordinate arrays with no agent decision value — omitted from tool output by default (a coarse place summary is surfaced instead). |

---

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `TRANSITLAND_API_KEY` | **Yes** | Transitland v2 API key, sent as the `apikey` query parameter. Free tier is rate-limited; Pro raises quotas. Get one at the Transitland developer portal. |
| `TRANSITLAND_BASE_URL` | No | Override the API base (default `https://transit.land/api/v2/rest`). For pinning to a specific deployment or a self-hosted instance. |

Both live in `src/config/server-config.ts` as a lazy-parsed Zod schema (`parseEnvConfig`), separate from framework config. `TRANSITLAND_API_KEY` is `z.string().min(1)` so a missing key fails at startup with a banner naming the variable — not at the first tool call.

Adding `TRANSITLAND_API_KEY` requires both packaging files: `server.json` (`environmentVariables[]`) and `manifest.json` (`mcp_config.env` + `user_config`) — `lint:packaging` verifies the names match.

---

## Implementation Order

1. **Config and server setup** — `server-config.ts` (`TRANSITLAND_API_KEY`, `TRANSITLAND_BASE_URL`); `createApp()` identity block is `name` + `title` ONLY, both = `transitland-mcp-server` (fleet identity rule — no `description`/`websiteUrl` in `createApp`; description derives from `package.json`).
2. **`TransitlandService`** — HTTP client, `apikey` injection, cursor normalization, error classification, typed per-endpoint methods. Define raw/domain/output types here against the verified response shapes (below).
3. **Discovery tools** — `transitland_find_operators`, `transitland_find_feeds` (the two highest-value entry points).
4. **`transitland_get_operator`** — single-record fetch.
5. **Geography tools** — `transitland_find_routes`, `transitland_find_stops`.
6. **`transitland_get_departures`** — the real-time-aware tool (most complex normalization).
7. **Resources** — `transitland://operator/{onestop_id}`, `transitland://feed/{onestop_id}`.

Each step is independently testable. Tests include at least one **sparse payload** case per tool — Transitland leaves many fields as empty strings or null on free/minimal feeds (license fields especially), and the normalization must preserve "unknown" rather than fabricate a value.

---

## Domain Mapping

| Noun | Operations | API Endpoint(s) |
|:-----|:-----------|:----------------|
| Operator | find (search / radius / bbox / place / onestop), get | `GET /operators`, `GET /operators/{onestop_id}` |
| Feed | find (exact ID / operator / spec / search / fetch-state), get | `GET /feeds`, `GET /feeds/{onestop_id}` |
| Route | find (radius / bbox / operator / onestop / mode / search) | `GET /routes` |
| Stop | find (radius / bbox / onestop / served-by / search) | `GET /stops` |
| Departure | get (for a stop) | `GET /stops/{stop_key}/departures` |

Exact route, stop, and feed selection uses the corresponding list tool’s `onestop_id` filter. Operators also have a detail tool, and operators and feeds have resources.

---

## Verified Response Shapes

All shapes below were confirmed with live requests against the production API (key in the gitignored `.env`).

### Operators (`GET /operators`, `GET /operators/{key}`)

```jsonc
{
  "meta": { "after": 14356265 },          // cursor; meta.next URL discarded (leaks apikey)
  "operators": [{
    "onestop_id": "o-9q9-bart",           // SURFACE this
    "id": 14356265,                        // internal operator ID, used by Transitland
    "name": "Bay Area Rapid Transit",
    "short_name": "BART",                 // often null
    "website": null,                       // often null
    "tags": {                              // free-form; useful keys surfaced selectively
      "wikidata_id": "Q610120",
      "us_ntd_id": "90003",
      "twitter_general": "sfbart"
    },
    "agencies": [{
      "agency_id": "BA",                   // GTFS agency_id (feed-local)
      "agency_name": "Bay Area Rapid Transit",
      "id": 3338907,
      "places": [                          // surface as a compact place summary
        { "adm0_name": "United States of America", "adm1_name": "California", "city_name": "Oakland" }
      ],
      "geometry": { "type": "Polygon", "coordinates": [ /* large — OMIT */ ] }
    }],
    "feeds": [                             // feeds this operator publishes — surface
      { "onestop_id": "f-9q9-bart", "spec": "GTFS", "name": null, "id": 2 },
      { "onestop_id": "f-sf~bay~area~rg~rt", "spec": "GTFS_RT", "name": "…", "id": 4435 }
    ]
  }]
}
```

### Feeds (`GET /feeds`, `GET /feeds/{key}`)

```jsonc
{
  "feeds": [{
    "onestop_id": "f-9q9-bart",            // SURFACE
    "id": 2,
    "spec": "GTFS",                        // GTFS | GTFS_RT | GBFS | MDS
    "name": null,
    "license": {                           // THE value prop — but free feeds leave most blank
      "spdx_identifier": "",               // → normalize "" to null / "unknown"
      "url": "http://www.bart.gov/...",
      "use_without_attribution": "yes",    // "yes" | "no" | "unknown" | ""
      "commercial_use_allowed": "",
      "redistribution_allowed": "",
      "create_derived_product": "unknown",
      "share_alike_optional": "",
      "attribution_text": "",
      "attribution_instructions": ""
    },
    "urls": {
      "static_current": "http://www.bart.gov/dev/schedules/google_transit.zip",  // the fetch URL
      "static_historic": [],
      "static_planned": [],
      "realtime_vehicle_positions": "",    // non-empty ⇒ this feed carries GTFS-RT vehicle data
      "realtime_trip_updates": "",
      "realtime_alerts": "",
      "gbfs_auto_discovery": "",           // GBFS discovery URL
      "mds_provider": ""                   // MDS provider URL
    },
    "feed_state": { "feed_version": null }, // no confirmed active version for this example
    "feed_versions": [{                    // newest fetch first
      "sha1": "c995688a4fd4e9cd780cfda218c02665395dfceb",
      "fetched_at": "2026-06-10T23:22:37.887044Z",   // freshness
      "earliest_calendar_date": "2026-01-31",
      "latest_calendar_date": "2027-01-31",          // service coverage window
      "url": "https://data.trilliumtransit.com/.../caltrain-ca-us.zip"
    }],
    "languages": [],
    "tags": {},
    "authorization": { "type": "", "param_name": "", "info_url": "" }  // non-empty type ⇒ feed needs its own key to fetch
  }]
}
```

### Routes (`GET /routes`)

```jsonc
{
  "meta": { "after": 136833627 },
  "routes": [{
    "onestop_id": "r-9q9p-800",            // SURFACE
    "id": 136833490,
    "route_id": "AC:800",                  // GTFS route_id (feed-local)
    "route_short_name": "800",
    "route_long_name": "Rich - Oak Transbay All Nighter",
    "route_desc": null,
    "route_type": 3,                       // GTFS route_type — map to a label (see API Reference)
    "route_color": "BC8E2D",               // hex without '#'; often null
    "route_text_color": "000000",
    "route_url": "http://www.actransit.org/...",
    "agency": {                            // operating agency — surface its onestop_id
      "onestop_id": "o-9q9-actransit",
      "agency_id": "AC",
      "agency_name": "AC TRANSIT",
      "id": 3338882
    },
    "feed_version": { "feed": { "onestop_id": "f-sf~bay~area~rg", "id": 4057 }, "fetched_at": "…", "sha1": "…" }
  }]
}
```

### Stops (`GET /stops`)

```jsonc
{
  "meta": { "after": 2284157762 },
  "stops": [{
    "onestop_id": "s-9q8yyw3xjw-powell",   // SURFACE
    "id": 2284157467,
    "stop_id": "mtc:powell",               // GTFS stop_id (feed-local)
    "stop_name": "Powell",
    "stop_code": null,
    "stop_desc": null,
    "geometry": { "type": "Point", "coordinates": [-122.40737, 37.78459] },  // [lon, lat] — normalize to {lat, lon}
    "location_type": 1,                    // 0=platform/stop, 1=station, 2=entrance, 3=generic node, 4=boarding area
    "wheelchair_boarding": 0,              // 0=unknown, 1=accessible, 2=not accessible
    "stop_timezone": "America/Los_Angeles",
    "stop_url": null,
    "platform_code": null,
    "zone_id": null,
    "parent": null,                        // may be an object with onestop_id or only an internal id
    "place": { "adm0_iso": "US", "adm0_name": "United States of America", "adm1_iso": "US-CA", "adm1_name": "California" },
    "feed_version": { "feed": { "onestop_id": "f-sf~bay~area~rg" }, "fetched_at": "…", "sha1": "…" }
  }]
}
```

> Routes serving a stop are **not** returned by default. Surface them only if `served_by_route_stops` / an include is requested; v1 keeps the stop record lean and points the agent at `find_routes` near the same coordinates. (Logged.)

### Departures (`GET /stops/{key}/departures`)

```jsonc
{
  "stops": [{
    "onestop_id": "s-dr5ru7tjdb-7av~w44st",
    "stop_name": "7 AV/W 44 ST",
    "stop_timezone": "America/New_York",
    "departures": [{
      "departure": {                       // and an identical "arrival" object
        "scheduled": "16:21:07",           // local wall-clock HH:MM:SS
        "scheduled_local": "2026-06-13T16:21:07-04:00",
        "scheduled_utc": "2026-06-13T20:21:07Z",
        "estimated": "17:01:39",           // PRESENT only with GTFS-RT; null/absent when scheduled-only
        "estimated_local": "2026-06-13T17:01:39-04:00",
        "estimated_utc": "2026-06-13T21:01:39Z",
        "estimated_delay": 2432,           // seconds late (+) / early (−); null when no RT
        "delay": null,
        "uncertainty": null
      },
      "schedule_relationship": "SCHEDULED",// STATIC | SCHEDULED | ADDED | CANCELED | UNSCHEDULED | DUPLICATED
      "service_date": "2026-06-13",
      "stop_sequence": 45,
      "stop_headsign": null,
      "trip": {
        "trip_id": "OF_B6-Saturday-091600_M7_235",
        "trip_headsign": "14 ST via COLUMBUS via 7 AV",
        "direction_id": 1,
        "wheelchair_accessible": null,
        "bikes_allowed": null,
        "route": {
          "onestop_id": "r-dr72h-m7",      // SURFACE
          "route_short_name": "M7",
          "route_long_name": "Harlem - 14th Street",
          "route_type": 3,
          "route_color": "00AEEF",
          "agency": { "onestop_id": "o-dr5r-nyct", "agency_name": "MTA New York City Transit" }
        }
      }
    }]
  }]
}
```

**The real-time test:** `realtime` follows the presence of an estimated departure time. `scheduleRelationship` preserves `schedule_relationship`, including trip states such as `CANCELED` and `ADDED`.

---

## Tool Specifications

> Geographic inputs use bounded latitude and longitude and a shared `bboxSchema` with a JSON Schema pattern. A box is four finite numbers in `minLon,minLat,maxLon,maxLat` order with each minimum ≤ its maximum and the same axis bounds as a point. Decimal and exponent notation are accepted. A blank string leaves the filter unset. Combining a box with a point/radius searches their intersection. Malformed boxes produce `invalid_arguments` before I/O. Capped lists disclose page count, cap, and continuation in `enrichment`.

Tool inputs normalize optional strings before guards, service selection and notices. Blank values count as omitted. Split `served_by_onestop_ids` on commas and trim each entry. Preserve the GTFS portion of a feed-scoped key verbatim. Single-line IDs render as code spans so a copied `~` survives the next call. Multiline IDs use the text formatter because CommonMark folds line breaks inside code spans.

---

### `transitland_find_operators`

Find operators by name, point, box, Onestop ID or registered place. `city_name`, full country and region names, and ISO codes work without geocoding. Use `openstreetmap_search_places` for coordinates. The list includes places served and published feeds. Fetch the operator record for individual agencies.

**Input schema:**

```ts
z.object({
  search: z.string().optional()
    .describe('Full-text search over operator and agency names (e.g. "BART", "Sound Transit"). Upstream-ranked. Combine with a place filter to disambiguate common names.'),
  onestop_id: z.string().optional()
    .describe('Operator Onestop ID (e.g. "o-9q9-bart"). For the complete record, use transitland_get_operator.'),
  lat: z.number().min(-90).max(90).optional()
    .describe('Latitude of the search center (WGS84 decimal degrees). Requires lon. Transitland does not geocode — use openstreetmap_search_places to turn a place name into coordinates first.'),
  lon: z.number().min(-180).max(180).optional()
    .describe('Longitude of the search center (WGS84 decimal degrees). Requires lat.'),
  radius: z.number().min(0).max(100000).default(1000)
    .describe('Search radius in meters around lat/lon (max 100,000). Operators are matched when their service area intersects the radius.'),
  bbox: bboxSchema,
  adm0_name: z.string().optional()
    .describe('Filter to a country by full English name (e.g. "United States of America", "Germany"). Coarse — pair with search or geography to narrow.'),
  adm1_name: z.string().optional()
    .describe('Filter by full state, province or region name.'),
  adm0_iso: z.string().optional().describe('Two-letter country code, e.g. US.'),
  adm1_iso: z.string().optional().describe('Subdivision code including the country prefix, e.g. US-WA or JP-13.'),
  city_name: z.string().optional().describe('Full registry city name.'),
  limit: z.number().int().min(1).default(20)
    .describe('Maximum operators to return. Values above 100 apply the 100-result page cap with a notice. Page further with the after cursor.'),
  after: z.number().int().optional()
    .describe('Pass cursor as after with the same filters. The next page may be empty.'),
})
```

**Output schema:**

```ts
z.object({
  operators: z.array(z.object({
    onestopId: z.string().describe('Stable public Onestop ID (e.g. "o-9q9-bart"). Use for transitland_get_operator and as operator_onestop_id in find_feeds/find_routes.'),
    name: z.string().describe('Operator name.'),
    shortName: z.string().nullable().describe('Short name/abbreviation (e.g. "BART"). Null when the feed omits it.'),
    website: z.string().nullable().describe('Operator website. Null when unknown.'),
    places: z.array(z.object({
      country: z.string().nullable().describe('Country (adm0) name.'),
      region: z.string().nullable().describe('State/province (adm1) name.'),
      city: z.string().nullable().describe('City name. Null when the agency spans no single city.'),
    })).describe('Distinct places this operator serves, summarized from its agencies. Empty when unmapped.'),
    feeds: z.array(z.object({
      onestopId: z.string().describe('Feed Onestop ID. Pass as onestop_id to transitland_find_feeds.'),
      spec: z.string().describe('Feed spec: GTFS, GTFS_RT, GBFS, or MDS.'),
      name: z.string().nullable().describe('Feed name. Often null.'),
    })).describe('Feeds this operator publishes. The bridge to the open-data catalog — a GTFS_RT entry here means real-time departures may be available.'),
    wikidataId: z.string().nullable().describe('Wikidata QID from source tags (e.g. "Q610120"), for cross-referencing wikidata-mcp-server. Null when absent.'),
  })).describe('Matching operators, upstream-ranked.'),
})
```

**Enrichment block:**

```ts
enrichment: {
  totalCount: z.number().describe('Number of operators returned.'),
  cursor: z.number().optional().describe('Pass as after with the same filters. The next page may be empty.'),
  truncated: z.boolean().optional().describe('True when results were capped at the limit.'),
  shown: z.number().optional().describe('Number of operators returned.'),
  cap: z.number().optional().describe('The limit applied.'),
  notice: z.string().optional().describe('Page status, continuation guidance, or service notices.'),
}
```

**Error contract:**

```ts
errors: [
  { reason: 'no_filter', code: JsonRpcErrorCode.ValidationError,
    when: 'No search, coordinates, bbox, onestop_id, or place filter was provided (server-enforced guard — the API accepts unfiltered requests but returns a paginated global dump)',
    recovery: 'Supply search, lat+lon, bbox, onestop_id, city_name, adm0_name, adm1_name, adm0_iso or adm1_iso. For coordinates, geocode with openstreetmap_search_places.' },
  { reason: 'incomplete_point', code: JsonRpcErrorCode.ValidationError,
    when: 'lat without lon or lon without lat',
    recovery: 'Provide both lat and lon together, or use bbox instead for an area.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429 (free-tier rate limit)',
    recovery: 'Wait a few seconds and retry. The free key is rate-limited; a Pro key raises the quota.' },
]
```

The input schema accepts either case for ISO codes and requires one to three letters or digits after the subdivision hyphen. A numeric operator ID gets Onestop ID guidance before I/O. For empty first pages, place filters get exact-name and ISO guidance. Empty continuations report exhaustion.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `transitland_get_operator`

**Description:** Fetch the full operator record by Onestop ID — the agencies it covers, the places served, the feeds it publishes, and source tags (Wikidata QID, US NTD ID, social handles). Use when you already hold an operator ID and want the complete record without a search round-trip.

**Input schema:**

```ts
z.object({
  operator_key: z.string()
    .describe('Operator Onestop ID (e.g. "o-9q9-bart"). Get one from transitland_find_operators or an operator reference in another result.'),
})
```

**Output schema:**

```ts
z.object({
  onestopId: z.string().describe('Stable public Onestop ID.'),
  name: z.string().describe('Operator name.'),
  shortName: z.string().nullable().describe('Short name/abbreviation. Null when omitted.'),
  website: z.string().nullable().describe('Operator website. Null when unknown.'),
  agencies: z.array(z.object({
    agencyId: z.string().describe('GTFS agency_id (feed-local identifier).'),
    agencyName: z.string().describe('Agency name as published in its feed.'),
    places: z.array(z.object({
      country: z.string().nullable(),
      region: z.string().nullable(),
      city: z.string().nullable(),
    })).describe('Places this agency serves.'),
  })).describe('Agencies grouped under this operator. A single operator may bundle several GTFS agencies.'),
  feeds: z.array(z.object({
    onestopId: z.string().describe('Feed Onestop ID. Pass as onestop_id to transitland_find_feeds or use the feed resource.'),
    spec: z.string().describe('Feed spec: GTFS, GTFS_RT, GBFS, or MDS.'),
    name: z.string().nullable().describe('Feed name. Often null.'),
  })).describe('Feeds this operator publishes.'),
  tags: z.object({
    wikidataId: z.string().nullable().describe('Wikidata QID (e.g. "Q610120") for wikidata-mcp-server cross-reference.'),
    usNtdId: z.string().nullable().describe('US National Transit Database ID, where applicable.'),
    twitter: z.string().nullable().describe('General Twitter/X handle, where published.'),
  }).describe('Selected source tags. Fields are null when the registry has no value.'),
})
```

**Error contract:**

```ts
errors: [
  { reason: 'operator_not_found', code: JsonRpcErrorCode.NotFound,
    when: 'The key is numeric or no operator matches the supplied Onestop ID',
    recovery: 'Verify the ID format (e.g. "o-9q9-bart") or search with transitland_find_operators to get a valid Onestop ID.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429',
    recovery: 'Wait a few seconds and retry; the free key is rate-limited.' },
]
```

**Annotations:** `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true`

---

### `transitland_find_feeds`

The standout tool. Surfaces where to legally get open transit data and on what terms.

Find feeds by exact ID, operator, spec, search or fetch state. Return URLs, license terms, active version metadata and a separate newest fetch when applicable.

**Input schema:**

```ts
z.object({
  onestop_id: z.string().optional()
    .describe('Exact feed Onestop ID or positive internal feed ID as a string. Combines with the other filters.'),
  operator_onestop_id: z.string().optional()
    .describe('Restrict to feeds published by this operator (Onestop ID, e.g. "o-9q9-bart"). The reliable way to find a specific agency\'s feeds — get the ID from transitland_find_operators.'),
  spec: optionalTextSchema.transform(value => value?.toLowerCase().replaceAll('_', '-')).pipe(z.enum(['gtfs', 'gtfs-rt', 'gbfs', 'mds']).optional())
    .describe('Filter by feed spec. "gtfs" = static schedule data; "gtfs-rt" = real-time (trip updates, vehicle positions, alerts); "gbfs" = bikeshare/micromobility; "mds" = mobility data spec. Omit to return all specs. Note: the API accepts both lowercase ("gtfs-rt") and uppercase ("GTFS_RT") — the output always returns uppercase (GTFS, GTFS_RT, GBFS, MDS).'),
  search: z.string().optional()
    .describe('Full-text search over feed names and identifiers (e.g. "511 Regional", "MBTA"). Useful when you know a feed by name but not its operator.'),
  fetch_error: z.boolean().optional()
    .describe('When true, return only feeds whose most recent fetch failed (stale/broken sources). When false, only successfully-fetched feeds. Omit for both. Useful for data-quality auditing.'),
  limit: z.number().int().min(1).default(20)
    .describe('Maximum feeds to return. Values above 100 apply the 100-result cap with a notice.'),
  after: z.number().int().optional()
    .describe('Pass cursor as after with the same filters. The next page may be empty. Operator-scoped feeds ignore after and return a notice.'),
})
```

**Output schema:**

```ts
z.object({
  feeds: z.array(z.object({
    onestopId: z.string().describe('Feed Onestop ID (e.g. "f-9q9-bart"). The durable handle for this feed.'),
    spec: z.string().describe('Feed spec: GTFS, GTFS_RT, GBFS, or MDS.'),
    name: z.string().nullable().describe('Feed name. Often null for single-operator feeds.'),
    fetchUrl: z.string().nullable().describe('Download or discovery URL for the feed spec, when recorded.'),
    realtimeUrls: z.object({
      tripUpdates: z.string().nullable().describe('GTFS-RT trip-updates endpoint. Check realtime on each departure for a live prediction.'),
      vehiclePositions: z.string().nullable().describe('GTFS-RT vehicle-positions endpoint.'),
      alerts: z.string().nullable().describe('GTFS-RT service-alerts endpoint.'),
    }).describe('GTFS-Realtime endpoints. All null when the registry lists none.'),
    license: z.object({
      spdxIdentifier: z.string().nullable().describe('SPDX license identifier (e.g. "CC-BY-4.0") when the registry knows it. Null/unknown is common — do not infer a license that is not stated.'),
      url: z.string().nullable().describe('URL of the license or terms-of-use document.'),
      redistributionAllowed: z.enum(['yes', 'no', 'unknown']).describe('Whether redistribution is permitted. "unknown" when the registry has no value — surface honestly, do not assume permissive.'),
      commercialUseAllowed: z.enum(['yes', 'no', 'unknown']).describe('Whether commercial use is permitted.'),
      createDerivedProduct: z.enum(['yes', 'no', 'unknown']).describe('Whether derived products are permitted.'),
      useWithoutAttribution: z.enum(['yes', 'no', 'unknown']).describe('Whether attribution can be omitted. "no"/"unknown" ⇒ attribute the source.'),
      shareAlikeOptional: z.enum(['yes', 'no', 'unknown']).describe('Whether share-alike terms are optional.'),
      attributionText: z.string().nullable().describe('Required attribution text, when specified.'),
      attributionInstructions: z.string().nullable().describe('Attribution instructions, when specified.'),
    }).describe('License/terms as recorded by Transitland. Empty registry fields are normalized to "unknown" or null — never fabricated. Confirm against the license url before redistributing.'),
    latestFetch: fetchSchema.describe('Active version metadata. Unknown fields are null.'),
    newestFetch: fetchSchema.optional().describe('Newest fetch when different or the active version is unknown.'),
    authorizationRequired: z.boolean().describe('True when fetching the feed itself needs a separate API key/registration (the fetchUrl alone is insufficient).'),
  })).describe('Matching feeds with fetch URLs, license terms, and freshness.'),
})
```

**Enrichment block:** same shape as `find_operators` — `totalCount` (required), optional `cursor`, `truncated`, `shown`, `cap`, `notice`.

**Error contract:**

```ts
errors: [
  { reason: 'no_filter', code: JsonRpcErrorCode.ValidationError,
    when: 'No onestop_id, operator_onestop_id, spec, search, or fetch_error filter was provided (server-enforced guard — the upstream API accepts unfiltered requests but returns a global firehose)',
    recovery: 'Provide at least one filter — operator_onestop_id (from transitland_find_operators) is the most reliable.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429',
    recovery: 'Wait a few seconds and retry; the free key is rate-limited.' },
]
```

> Exact lookups verify the returned identity and retain the filters. Zero, unknown, and comma-joined feed IDs return an empty page. Exact results have no cursor. Operator scope uses the operator's feed references for membership. It filters by spec on the references and applies search and fetch state through exact feed list queries. Matching records keep operator feed order and share one limit. Without an exact ID, search, or fetch state, the limit bounds detail requests. A stale reference still consumes a slot. The notice names unresolved references and reports how many remain unchecked. Operator results have no cursor and report any supplied `after` as ignored. A numeric or unknown operator key returns `operator_not_found`.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `transitland_find_routes`

Find scheduled routes by geography, operator, route ID, mode, name or stop served. A radius can match routes passing nearby. To check boarding service, pass a stop or platform Onestop ID in `serves_stop_onestop_id`. A parent station can miss platform routes.

**Input schema:**

```ts
z.object({
  lat: z.number().min(-90).max(90).optional()
    .describe('Latitude of the search center (WGS84). Requires lon. Geocode place names with openstreetmap_search_places first — Transitland does not accept place names.'),
  lon: z.number().min(-180).max(180).optional()
    .describe('Longitude of the search center (WGS84). Requires lat.'),
  radius: z.number().min(0).max(50000).default(1000)
    .describe('Search radius in meters around lat/lon (max 50,000). Routes are matched when they pass within the radius.'),
  bbox: bboxSchema,
  operator_onestop_id: z.string().optional()
    .describe('Restrict to routes operated by this operator (Onestop ID, e.g. "o-9q9-bart"). Combine with search to find a specific line within an operator.'),
  onestop_id: z.string().optional()
    .describe('Fetch one route directly by its Onestop ID (e.g. "r-9q9p-800") or internal integer ID as a string. Combines with other filters.'),
  serves_stop_onestop_id: optionalTextSchema.describe('Boarding stop or platform Onestop ID.'),
  route_type: z.number().int().optional()
    .describe('GTFS route_type filter: 0=tram/streetcar, 1=subway/metro, 2=rail, 3=bus, 4=ferry, 5=cable tram, 6=aerial lift, 7=funicular, 11=trolleybus, 12=monorail. Omit for all modes.'),
  search: z.string().optional()
    .describe('Full-text search over route short and long names (e.g. "Red Line", "44"). Pair with operator_onestop_id or geography to disambiguate.'),
  limit: z.number().int().min(1).default(20)
    .describe('Maximum routes to return. Values above 100 apply the 100-result cap with a notice. Page further with the after cursor.'),
  after: z.number().int().optional()
    .describe('Pass cursor as after with the same filters. The next page may be empty.'),
})
```

**Output schema:**

```ts
z.object({
  routes: z.array(z.object({
    onestopId: z.string().describe('Stable public Onestop ID (e.g. "r-9q9p-800").'),
    shortName: z.string().nullable().describe('Route short name/number as shown to riders (e.g. "44", "Red"). Null when the feed omits it.'),
    longName: z.string().nullable().describe('Full route name (e.g. "Harlem - 14th Street"). Null when omitted.'),
    description: z.string().nullable().describe('Route description (e.g. "via Columbus / 7 Av"). Often null.'),
    routeType: z.number().nullable().describe('GTFS route_type integer. Null when omitted upstream.'),
    mode: z.string().describe('Basic or recognized extended GTFS mode. Urban rail 400–404 uses subway; unknown for missing type, type N for unmapped present codes.'),
    color: z.string().nullable().describe('Brand color as a hex string without "#" (e.g. "00AEEF"). Null when unspecified.'),
    operator: z.object({
      onestopId: z.string().nullable().describe('Operating agency Onestop ID (e.g. "o-dr5r-nyct"). Use with transitland_get_operator.'),
      name: z.string().describe('Operating agency name.'),
    }).describe('The agency that runs this route.'),
    feedOnestopId: z.string().nullable().describe('Onestop ID of the feed this route came from. Pass as onestop_id to transitland_find_feeds for the source data and license.'),
  })).describe('Matching routes, upstream-ranked.'),
})
```

**Enrichment block:** same shape as `find_operators`.

**Error contract:**

```ts
errors: [
  { reason: 'no_filter', code: JsonRpcErrorCode.ValidationError,
    when: 'No point, bbox, operator, route ID, mode, stop or search filter was supplied.',
    recovery: 'Supply lat+lon, bbox, operator_onestop_id, onestop_id, route_type, serves_stop_onestop_id or search. For geographic queries, geocode with openstreetmap_search_places first.' },
  { reason: 'incomplete_point', code: JsonRpcErrorCode.ValidationError,
    when: 'lat without lon or lon without lat',
    recovery: 'Provide both lat and lon together, or use bbox for an area.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429',
    recovery: 'Wait a few seconds and retry; the free key is rate-limited.' },
]
```

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `transitland_find_stops`

Find stops and stations by name, point, box, Onestop ID, network or GTFS location type. Any one filter is sufficient, including `location_type: 0`. Use a station ID for departures across returned platforms and a boarding stop or platform ID for routes serving that stop. A name search needs no geocoding.

**Input schema:**

```ts
z.object({
  lat: z.number().min(-90).max(90).optional()
    .describe('Latitude of the search center (WGS84). Requires lon. Geocode place names with openstreetmap_search_places first.'),
  lon: z.number().min(-180).max(180).optional()
    .describe('Longitude of the search center (WGS84). Requires lat.'),
  radius: z.number().min(0).max(10000).default(500)
    .describe('Search radius in meters around lat/lon (max 10,000). Keep small (≤500m) in dense areas — stations multiply quickly.'),
  bbox: bboxSchema,
  onestop_id: z.string().optional()
    .describe('Fetch one stop directly by its Onestop ID (e.g. "s-9q8yyw3xjw-powell") or internal integer ID as a string. Combines with other filters.'),
  location_type: z.number().int().min(0).max(4).optional().describe('GTFS location type.'),
  served_by_onestop_ids: z.string().optional()
    .describe('Restrict to stops served by these operators or routes — a comma-separated list of operator/route Onestop IDs (e.g. "o-9q9-bart"). Combine with geography to find an operator\'s stops in an area.'),
  search: z.string().optional()
    .describe('Full-text search over stop names (e.g. "Powell", "Union Station"). Pair with geography to disambiguate common names.'),
  limit: z.number().int().min(1).default(20)
    .describe('Maximum stops to return. Values above 100 apply the 100-result cap with a notice. Page further with the after cursor.'),
  after: z.number().int().optional()
    .describe('Pass cursor as after with the same filters. The next page may be empty.'),
})
```

**Output schema:**

```ts
z.object({
  stops: z.array(z.object({
    onestopId: z.string().describe('Stable public Onestop ID (e.g. "s-9q8yyw3xjw-powell"). Pass to transitland_get_departures.'),
    stopId: z.string().nullable().describe('GTFS stop_id in the source feed. Combine feedOnestopId and stopId as <feedOnestopId>:<stopId> for a feed-scoped departure lookup.'),
    name: z.string().nullable().describe('Stop/station name. Null for unnamed generic nodes (location_type 3).'),
    code: z.string().nullable().describe('Public stop code printed on signage, when published. Null otherwise.'),
    platformCode: z.string().nullable().describe('Platform code when published.'),
    description: z.string().nullable().describe('Stop description when published.'),
    lat: z.number().nullable().describe('Latitude (WGS84). Null when upstream coordinates are missing.'),
    lon: z.number().nullable().describe('Longitude (WGS84). Null when upstream coordinates are missing.'),
    locationType: z.number().describe('GTFS location_type: 0=platform/stop, 1=station, 2=entrance/exit, 3=generic node, 4=boarding area.'),
    locationTypeLabel: z.string().describe('Human-readable location type: stop, station, entrance, node, or boarding area.'),
    wheelchairBoarding: z.enum(['accessible', 'not_accessible', 'unknown']).describe('Wheelchair accessibility, mapped from GTFS (1/2/0).'),
    timezone: z.string().nullable().describe('IANA timezone of the stop (e.g. "America/Los_Angeles"). Null when the feed omits it.'),
    parentOnestopId: z.string().nullable().describe('Parent station Onestop ID when known. Null for top-level stops or unresolved parents.'),
    place: z.object({
      country: z.string().nullable(),
      region: z.string().nullable(),
    }).describe('Country/region the stop sits in.'),
    feedOnestopId: z.string().nullable().describe('Onestop ID of the source feed. Pass as onestop_id to transitland_find_feeds for license/fetch URL.'),
  })).describe('Matching stops and stations. Use the parent station ID for station-wide departures.'),
})
```

**Enrichment block:** same shape as `find_operators`.

Parent links come from the embedded Onestop ID or a matching record in the page. The service looks up each remaining internal parent ID once per page with bounded concurrency and a shared deadline. Absent parents remain null. Unavailable or unreadable optional lookups leave the page usable and add an enrichment notice.

**Error contract:**

```ts
errors: [
  { reason: 'no_filter', code: JsonRpcErrorCode.ValidationError,
    when: 'No point, bbox, stop ID, location type, network or search filter was supplied.',
    recovery: 'Supply lat+lon, bbox, onestop_id, location_type, served_by_onestop_ids or search. For geographic queries, geocode place names with openstreetmap_search_places first.' },
  { reason: 'incomplete_point', code: JsonRpcErrorCode.ValidationError,
    when: 'lat without lon or lon without lat',
    recovery: 'Provide both lat and lon together, or use bbox for an area.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429',
    recovery: 'Wait a few seconds and retry; the free key is rate-limited.' },
]
```

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

### `transitland_get_departures`

**Description:** Get departures and service alerts by Onestop ID, internal stop ID, or a feed-scoped `<feedOnestopId>:<stopId>` key. Results merge departures from all returned stop records and their descendants, sort by estimated departure instant when available and scheduled instant otherwise, then apply one global limit. Untimed rows follow timed rows and ties preserve upstream order. Each row carries its source platform, service date, prediction, and schedule relationship.

**Input schema:**

```ts
z.object({
  stop_key: z.string()
    .describe('Stop, station, or platform Onestop ID (e.g. "s-9q8yyw3xjw-powell"), internal integer ID, or feed-scoped key <feedOnestopId>:<stopId>. Find the IDs with transitland_find_stops.'),
  next_seconds: z.number().int().min(60).max(86400).default(3600)
    .describe('Window in seconds from now or from start_time. Ignored when service_date is set without start_time.'),
  service_date: optionalTextSchema.pipe(z.iso.date().optional())
    .describe('GTFS service date. Omit or leave blank for departures from now.'),
  start_time: optionalTextSchema.pipe(z.string().regex(/^\d{2,}:[0-5]\d:[0-5]\d$/).optional())
    .describe('GTFS HH:MM:SS. Requires service_date. Hours can exceed 23.'),
  use_service_window: z.boolean().default(false)
    .describe('Allow Transitland to fall back to a typical service day outside the feed calendar.'),
  limit: z.number().int().min(1).default(20)
    .describe('Maximum departures to return. Values above 100 apply the 100-result cap with a notice, ordered by departure time.'),
})
```

**Output schema:**

Each alert has nullable `header`, `description`, `url`, `effect`, `cause`, and `severity`, plus `activePeriods` with nullable ISO `start` and `end`. Text and URL use the first translation. Stop alerts cover the queried stop and its returned descendants, including entrances. A shared `rt_feed_onestop_id` and `entity_id` identify duplicate stop alerts. Alerts without either identity component are preserved. Trip alerts stay with their own departure.

```ts
z.object({
  stop: z.object({
    onestopId: z.string().describe('The stop\'s Onestop ID, echoed back.'),
    name: z.string().nullable().describe('Stop name.'),
    timezone: z.string().nullable().describe('IANA timezone the departure wall-clock times are in.'),
  }).describe('The stop the departures belong to.'),
  alerts: z.array(alertSchema).describe('Service alerts for the stop and its returned children.'),
  departures: z.array(z.object({
    realtime: z.boolean().describe('TRUE when this time is a live GTFS-Realtime prediction; FALSE when it is a static scheduled time. The single most important field — never present a FALSE time as a live arrival.'),
    scheduleRelationship: z.string().describe('Schedule relationship: STATIC (static-schedule trip, no real-time overlay), SCHEDULED (real-time covered, currently on time), ADDED, CANCELED, UNSCHEDULED, or DUPLICATED. STATIC is the common non-RT value; SCHEDULED indicates RT overlay is active. CANCELED ⇒ trip not running even if it appears in the schedule.'),
    scheduledTime: z.string().describe('Scheduled departure timestamp, or an empty string when absent.'),
    estimatedTime: z.string().nullable().describe('Predicted departure (ISO 8601 with offset) when realtime=true. Null when scheduled-only.'),
    delaySeconds: z.number().nullable().describe('Predicted delay in seconds: positive = late, negative = early. Null when no real-time data backs this departure.'),
    serviceDate: z.string().nullable().describe('GTFS service date supplied by Transitland.'),
    platform: z.object({
      onestopId: z.string().nullable().describe('Onestop ID of the stop or platform supplying this departure.'),
      code: z.string().nullable().describe('Platform code when published.'),
      internalStopId: z.number().int().nullable().describe('Transitland internal ID of the source stop. Pass as a string to look up that specific record.'),
      stopId: z.string().nullable().describe('GTFS stop_id of the source stop or platform.'),
      feedOnestopId: z.string().nullable().describe('Onestop ID of the GTFS feed supplying this departure.'),
    }).describe('Boarding location for this departure.'),
    alerts: z.array(alertSchema).optional().describe('Alerts associated with this trip, when present.'),
    headsign: z.string().nullable().describe('Trip or stop headsign (the destination shown on the vehicle, e.g. "14 ST via 7 AV"). Null when omitted.'),
    route: z.object({
      onestopId: z.string().describe('Route Onestop ID (e.g. "r-dr72h-m7"). Use with transitland_find_routes.'),
      shortName: z.string().nullable().describe('Route short name/number (e.g. "M7").'),
      longName: z.string().nullable().describe('Route long name.'),
      mode: z.string().describe('Basic or recognized extended GTFS mode; unknown for missing route_type, type N for unmapped present codes. Urban rail 400–404 uses subway.'),
      color: z.string().nullable().describe('Route brand color hex without "#".'),
    }).describe('The route this departure serves.'),
    operatorName: z.string().nullable().describe('Operating agency name.'),
    tripId: z.string().nullable().describe('GTFS trip_id (feed-local). Identifies the specific scheduled trip.'),
    directionId: z.number().nullable().describe('GTFS direction_id (0 or 1), distinguishing the two directions of travel. Null when omitted.'),
    wheelchairAccessible: z.enum(['accessible', 'not_accessible', 'unknown']).describe('Trip-level wheelchair accessibility, where the feed states it.'),
  })).describe('Upcoming departures ordered by departure time. A mix of realtime=true and realtime=false entries is normal — only the GTFS-RT-covered trips carry predictions.'),
  realtimeAvailable: z.boolean().describe('True when at least one returned departure carries a real-time prediction.'),
})
```

**Enrichment block:**

```ts
enrichment: {
  totalCount: z.number().describe('Number of departures returned after merging and capping.'),
  truncated: z.boolean().optional().describe('True when departures were capped at the limit.'),
  shown: z.number().optional().describe('Number of departures returned.'),
  cap: z.number().optional().describe('The limit applied.'),
  notice: z.string().optional().describe('Coverage, result limits, or guidance for an empty window.'),
}
```

**Error contract:**

```ts
errors: [
  { reason: 'start_time_requires_service_date', code: JsonRpcErrorCode.ValidationError,
    when: 'start_time is supplied without a service_date',
    recovery: 'Provide a service_date or omit start_time for departures from now.' },
  { reason: 'stop_not_found', code: JsonRpcErrorCode.NotFound,
    when: 'The upstream response is HTTP 200 with an empty stops array for the supplied stop key.',
    recovery: 'Verify the ID (e.g. "s-9q8yyw3xjw-powell") or locate the stop with transitland_find_stops.' },
  { reason: 'rate_limited', code: JsonRpcErrorCode.RateLimited, retryable: true,
    when: 'Transitland returned HTTP 429',
    recovery: 'Wait a few seconds and retry; the free key is rate-limited.' },
]
```

> **IMPLEMENTATION NOTE:** `GET /stops/{key}/departures` returns a populated stop record with an empty `departures` array when the stop exists but has no departures in the window. A completely empty `stops` array means no stop record exists and produces `stop_not_found`. The service distinguishes these response shapes in the single departures request; no pre-flight lookup or additional ID-format guard is needed.

A known stop with no departures returns `departures: []`, `realtimeAvailable: false`, any stop alerts, and guidance for the requested time window. The current-time query uses `next`. An explicit service date omits `next`. When `start_time` is supplied, the request includes `end_time` computed by adding `next_seconds` without wrapping at midnight. For example, `23:00:00` plus 10,800 seconds yields `26:00:00`. Rows carry the upstream service date even after calendar midnight.

The request asks for one more departure than the effective limit so the merged results report truncation only when a row is omitted. A notice warns of possible missing platforms when any returned stop reaches Transitland's 100-child cap, which includes non-platform records.

**Annotations:** `readOnlyHint: true`, `openWorldHint: true`

---

## Workflow Analysis

`get_departures` is a single upstream call, but the server's value is the **chained** workflows agents assemble. Documenting them drives the cross-tool guidance baked into descriptions.

### "When's the next departure near me / in <city>?"

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `openstreetmap_search_places` (OSM server) | "Powell St, San Francisco" → `{lat, lon}` |
| 2 | `transitland_find_stops` | coordinates + small radius → stop Onestop IDs (choose a station for all returned platforms or a platform to scope the search) |
| 3 | `transitland_get_departures` | stop Onestop ID → scheduled + real-time departures |

### "Where do I get <city>'s transit data, and may I use it?"

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `transitland_find_operators` | Match a city with `city_name` and disambiguate by region or country. For a specific area, use coordinates instead. |
| 2 | `transitland_find_feeds` | Use the operator ID to retrieve fetch URLs, license terms and active service dates. |

### "Transit profile for a place" (the moonshot, assembled by the agent from the surface)

| # | Tool | Purpose |
|:--|:-----|:--------|
| 1 | `openstreetmap_search_places` | place → coordinates |
| 2 | `transitland_find_operators` | who runs transit here |
| 3 | `transitland_find_feeds` (per operator) | open-data sources + licenses |
| 4 | `transitland_find_routes` | headline routes near the center |
| 5 | `transitland_find_stops` → `transitland_get_departures` | live departures at the nearest hub |

A consolidated single-call "place profile" workflow tool was considered and **deferred** (logged) — it would fan out 4–5 upstream calls with branchy failure modes, and the chain is already legible from the individual tools. Revisit if agents repeatedly assemble it by hand.

---

## Design Decisions

**Six tools, REST-shaped.** The surface mirrors Transitland's resource hierarchy (operators, feeds, routes, stops, departures) because that hierarchy *is* the user's mental model — "who runs transit here → where's their data → what routes/stops → when's the next one." No multi-source aggregation (single upstream), no mode-consolidation (the five nouns are genuinely distinct operations with different inputs).

**Onestop IDs are the public identifiers.** Stops, routes, and feeds translate numeric exact-list input to the upstream singular `id` filter and verify returned identities. Operator detail and list filtering use the operator Onestop ID. Internal IDs can change across deployments.

**Geocode place names for geographic queries.** `openstreetmap_search_places` resolves place → coordinates before Transitland resolves coordinates → transit. Operator/route/stop name searches accept `search` directly and need no geocoding.

**The feed registry leads.** `find_feeds` is the one capability no other fleet server has — license + fetch URL + freshness for open transit data. Its description and output lean into "where do I legally get this data and on what terms." License fields are normalized to explicit `yes`/`no`/`unknown` (or null) and the schema descriptions forbid inferring a permissive license from a blank registry field — honesty about uncertainty over fabricated confidence.

**Scheduled-vs-real-time is explicit per departure.** `get_departures` sets a `realtime` boolean and surfaces `schedule_relationship` on every entry, plus a top-level `realtimeAvailable`. A static timetable time and a GTFS-RT prediction look identical to an agent unless the server distinguishes them — so it does, structurally, not just in prose. Confirmed against a live GTFS-RT feed (NYC MTA): `estimated`/`estimated_delay` present ⇒ real-time; absent ⇒ scheduled.

**Direct HTTP client, no SDK.** Transitland publishes no maintained TypeScript SDK; the REST surface is a few GET endpoints with a flat query-param contract. A direct client (framework `fetchWithTimeout` + `withRetry`) is simpler than wrapping a generated client and adds no dependency.

**`meta.next` is never surfaced.** The pagination `meta.next` URL embeds the apikey in plaintext (verified). The service returns only the opaque integer `after` cursor; surfacing `next` would leak the key to the agent/client and into logs.

**Feed versions.** `latestFetch` describes the version Transitland marks active. Its `fetchedAt` and `sha1` come from the active pointer or the matching history record. Only a matching version ID establishes `earliestServiceDate` and `latestServiceDate`. Leave unknowns null. If the newest history record differs or the active version is unknown, expose its metadata as `newestFetch`. A newer download may cover a future service period.

**Geometry omitted by default.** Operator/agency coverage polygons and route/stop line geometry are large coordinate arrays with no agent decision value. Output carries a compact `place` summary (country/region/city) instead. A future `include_geometry` opt-in can add it for mapping use cases.

**Routes-serving-a-stop deferred on the stop record.** Transitland doesn't return serving routes on `/stops` by default (requires an include). v1 keeps stops lean and points the agent at `find_routes` near the same coordinates. Add `served_routes` later if the round-trip proves common.

**`find_feeds` requires a filter.** An unfiltered feeds query returns a global firehose. The `no_filter` contract forces at least one filter (`onestop_id`, operator, spec, search, or fetch state) so the agent gets a useful slice.

**No prompts; two data resources and a skill resource.** Operators and feeds get resources (`transitland://operator/{onestop_id}`, `transitland://feed/{onestop_id}`) because they're durable ID-addressable entities. The `transitland-guide` skill is served at `skill://transitland-guide/SKILL.md`; it carries station, service-day, alert, and feed-reuse workflows that span tools.

---

## Known Limitations

- **No geocoding.** Registered place names can filter operators. An address or a landmark still needs coordinates for nearby service.
- **Real-time only where GTFS-RT exists.** The vast majority of feeds are static GTFS. `get_departures` returns scheduled times for those; `realtime` is `false` and `delaySeconds` is null. The presence of a GTFS-RT feed (visible in `find_feeds` `realtimeUrls` / a `GTFS_RT` spec entry on the operator) is the prerequisite for live predictions.
- **Departure and alert coverage depends on the feed.** A station includes rows and alerts available from the station and its returned children. Some feeds require `use_service_window: true` to return typical-service departures outside their declared calendar.
- **License fields are frequently blank.** Free-tier and minimal feeds leave most license fields empty in the registry. The server normalizes blanks to `unknown`/null and never infers terms. Treat `unknown` as "confirm against the license URL before redistributing," not "permissive."
- **Feed radius search is coarse.** A feed's geometry spans its entire coverage area, so radius/bbox filtering on `/feeds` returns broad, sometimes surprising matches (an SF query surfaced a Sydney feed during probing). Discover feeds by `operator_onestop_id` for precision; the tool description says so.
- **`served_by` filter semantics are narrow.** The stops `served_by_onestop_ids` filter expects operator/route Onestop IDs and didn't reliably match on a bare operator ID alone during probing. Pair it with geography rather than relying on it standalone.
- **Free-tier rate limits.** Bursty multi-call workflows (the "place profile" chain) can hit 429 on a free key. Surfaced as a retryable `rate_limited` error; a Pro key raises the quota. Relevant for hosting (the server runs on its own key).
- **GraphQL-only depth is out of scope.** Deep nested joins (e.g. full stop→route→trip→shape traversals) are better served by Transitland's GraphQL endpoint (`/api/v2/query`), which the REST tools don't expose. Documented as an escape hatch, not a tool.

---

## API Reference

### Base, auth, pagination

| Aspect | Value |
|:-------|:------|
| Base URL | `https://transit.land/api/v2/rest` (override via `TRANSITLAND_BASE_URL`) |
| Auth | `apikey` **query parameter** (header `apikey` also accepted). **Not** an `Authorization` header. |
| Pagination | Cursor: response `meta.after` (integer) + `meta.next` (URL — **discard, leaks apikey**). Send `after=<int>` with the same filters for the next page, which may be empty. `limit` caps page size. |
| Error envelope | JSON `{"error": "<message>"}`. Observed: 404 `{"error":"not found"}`, 401 `{"error":"Unauthorized"}`. |
| Rate limit | Free tier limited (429 on burst); Pro raises quota. |

### Endpoints used

| Endpoint | Tool | Key params |
|:---------|:-----|:-----------|
| `GET /operators` | `find_operators` | `search`, `lat`,`lon`,`radius`, `bbox`, `onestop_id`, `adm0_name`, `adm1_name`, `adm0_iso`, `adm1_iso`, `city_name`, `limit`, `after` |
| `GET /operators/{key}` | `get_operator` | path `{key}` = operator Onestop ID |
| `GET /feeds` | `find_feeds` | `onestop_id` or `id`, `spec`, `search`, `fetch_error`, `limit`, `after`. Operator membership comes from `/operators/{key}`. Scoped queries use exact feed list filters or `/feeds/{key}` detail requests. |
| `GET /feeds/{key}` | feed resource | path `{key}` |
| `GET /routes` | `find_routes` | `lat`,`lon`,`radius`, `bbox`, `operator_onestop_id`, `onestop_id` or `id`, `route_type`, `serves_stop_onestop_id`, `search`, `limit`, `after` |
| `GET /stops` | `find_stops` | `lat`,`lon`,`radius`, `bbox`, `onestop_id` or `id`, `served_by_onestop_ids`, `location_type`, `search`, `limit`, `after` |
| `GET /stops/{id}` | `find_stops` parent resolution | path `{id}` = internal stop ID |
| `GET /stops/{key}/departures` | `get_departures` | path `{key}` preserves the feed-key colon, `include_alerts=true`, `limit` one above the effective caller limit, `use_service_window`, and either `next` or `service_date` with optional `start_time` and `end_time` |

### GTFS `route_type` → mode label

| route_type | mode |
|:--|:--|
| 0 | tram |
| 1 | subway |
| 2 | rail |
| 3 | bus |
| 4 | ferry |
| 5 | cable tram |
| 6 | aerial lift |
| 7 | funicular |
| 11 | trolleybus |
| 12 | monorail |
| 100–117 | rail |
| 200–209 | coach |
| 400–404 | subway (coarse urban-rail grouping) |
| 405 | monorail |
| 700–716 | bus |
| 800 | trolleybus |
| 900–906 | tram |
| 1000 | water transport |
| 1200 | ferry |
| 1300–1307 | aerial lift |
| 1400 | funicular |
| absent/null | unknown |
| other | `type N` |

Recognized families follow the [extended GTFS route-type table](https://developers.google.com/transit/gtfs/reference/extended-route-types). Undefined holes and other present codes keep `type N`; route records retain the raw integer. Missing route types are null, never fabricated bus values.

### GTFS enum mappings

| Field | Mapping |
|:--|:--|
| `location_type` | 0 stop · 1 station · 2 entrance · 3 node · 4 boarding area |
| `wheelchair_boarding` / `wheelchair_accessible` | 0 unknown · 1 accessible · 2 not_accessible |
| `schedule_relationship` | STATIC · SCHEDULED · ADDED · CANCELED · UNSCHEDULED · DUPLICATED (surfaced verbatim) |

### Onestop ID prefixes

| Prefix | Entity | Example |
|:--|:--|:--|
| `o-` | Operator | `o-9q9-bart` |
| `f-` | Feed | `f-9q9-bart` |
| `r-` | Route | `r-9q9p-800` |
| `s-` | Stop | `s-9q8yyw3xjw-powell` |

The geohash segment (`9q9`) encodes location; it makes IDs roughly sortable by geography but is not something tools parse.

---

## Decisions Log

| Date | Decision | Rationale |
|:-----|:---------|:----------|
| 2026-12-25 | Join active feed metadata by version ID and report a separate newest fetch | A future schedule can be downloaded before it goes into service. |
| 2026-12-25 | Filter routes by boarding stop and stops by type | A nearby route may bypass the stop. Selecting boarding locations avoids walking pages of pathway nodes. |
| 2026-12-25 | Normalize blank filters at the tool boundary and render IDs as code | Whitespace can change the query scope. Escaped punctuation can change an ID copied from raw text. |
| 2026-11-13 | Merge station and descendant departures before sorting and capping | A station can carry departures in separate platform lists. One limit over the combined chronological rows gives callers the next vehicles station-wide. |
| 2026-11-13 | Omit `next` for an explicit service date and preserve GTFS times beyond 23:59:59 | The upstream current-time window can override the requested date. GTFS times after calendar midnight still belong to the requested service day. |
| 2026-11-13 | Return stop-tree alerts separately from each trip's alerts | Stop access and trip disruptions have different scopes. An entrance alert can apply even when there are no departures. |
| 2026-11-13 | Require operator Onestop IDs and verify detail identities | A numeric operator key can yield an unrelated upstream record. |
| 2026-11-13 | Resolve parent links from embedded Onestop IDs, the current page, then bounded detail lookups | Internal-only parent references otherwise leave usable platform and entrance records without station links. Optional lookup failures preserve the page. |
| 2026-10-13 | Preserve missing stop coordinates and route types as null; render missing modes as unknown | Missing upstream facts must remain distinct from genuine zero coordinates and bus routes. |
| 2026-10-13 | Replace exact-zero query latitude/longitude with positive 1e-9 degrees at URL serialization | Transitland treats zero as an absent point filter. Bounded controls verified this adjustment restores filtering on stops, routes, and operators; it shifts each axis by at most about 0.112 mm, preserves all nonzero values and output coordinates, and makes no broader operator-proximity guarantee. Radius zero remains an approximation. |
| 2026-10-13 | Normalize recognized feed-spec case and underscore/hyphen variants before enum validation | API output such as GTFS_RT can be reused as input; invalid values still reject before upstream work. |
| 2026-06-13 | Six REST-shaped tools mirroring the operator→feed→route→stop→departure hierarchy | The hierarchy is the user's mental model; no aggregation or mode-consolidation needed for a single flat-contract upstream. |
| 2026-06-13 | Surface Onestop IDs. Accept internal IDs for feed, route, stop, and departure lookups | Onestop IDs are stable, public, legible across deployments; internal integers are instance-mutable and meaningless across instances. |
| 2026-06-13 | `find_feeds` is the lead capability; license normalized to yes/no/unknown, never inferred | The open-data catalog (fetch URL + license + freshness) is unique to Transitland in the fleet; blank registry fields must read as "unknown," not fabricated permissive terms. |
| 2026-06-13 | `get_departures` sets per-departure `realtime` + `schedule_relationship` + top-level `realtimeAvailable` | A scheduled time and a GTFS-RT prediction are indistinguishable to an agent unless the server marks them; confirmed `estimated`/`estimated_delay` present-iff-RT against NYC MTA live data. |
| 2026-06-13 | Name `openstreetmap_search_places` as a pre-step for geographic queries | Transitland takes coordinates rather than place names; direct operator/route/stop name searches need no geocoding. |
| 2026-06-13 | Direct HTTP client, no SDK | No maintained TS SDK exists; the REST surface is a few GETs with flat query params — a direct client is simpler and dependency-free. |
| 2026-06-13 | Never surface `meta.next`; return only the integer `after` cursor | The `meta.next` URL embeds the apikey in plaintext (verified) — leaking it to the client/logs is a credential exposure. |
| 2026-06-13 | Omit geometry (coverage polygons, route/stop lines); surface a compact place summary | Large coordinate arrays with no agent decision value; a country/region/city summary is enough. A future `include_geometry` opt-in can add it. |
| 2026-06-13 | Fold route/stop `get` into `find` with an `onestop_id` filter; keep `get` only for operators (+ feed/operator resources) | A route/stop is discovered in bulk by geography and its find-output already carries the full record; operators/feeds are durable ID-first entities worth a dedicated fetch + resource. |
| 2026-06-13 | `find_feeds` requires ≥1 filter (`no_filter` contract) | An unfiltered feeds query is a global firehose; forcing a filter yields a useful paginated slice. |
| 2026-06-13 | Truncation fields (`truncated`/`shown`/`cap`) in `enrichment`, optional; `totalCount` always via `ctx.enrich.total()` | The framework only populates truncation fields when the cap is hit — declaring them required throws -32007 on every non-truncated result; `totalCount` is the always-present honest-disclosure field that satisfies `capped-list-no-truncation`. |
| 2026-06-13 | Empty results (no operators / no departures) return data + `ctx.enrich.notice`, not an error | "Nothing here" is a valid answer; the notice carries the actionable recovery (first-page query guidance, departure window guidance, or continuation status) without forcing an error path. |
| 2026-06-13 | Defer a consolidated "place profile" workflow tool | A 4–5-call fan-out with branchy failure modes; the chain is already legible from individual tools. Revisit if agents assemble it by hand repeatedly. |
| 2026-06-13 | Defer `served_routes` on the stop record | Transitland requires an include for serving routes on `/stops`; v1 keeps stops lean and points at `find_routes`. Add if the round-trip proves common. |
| 2026-06-13 | Display identity is the hyphenated machine name `transitland-mcp-server` (createApp `title`, manifest `display_name`) | Fleet identity rule — humans and agents both see the machine name; never Title Case. |
| 2026-06-13 | GraphQL endpoint (`/api/v2/query`) documented as an out-of-scope escape hatch | REST serves the tool-shaped queries; deep nested joins drop to GraphQL, but the MCP surface stays REST-shaped. |
| 2026-06-13 | Preserve the upstream `schedule_relationship` value | Keep trip states such as `ADDED` and `CANCELED` visible independently of whether the row carries an estimated time. |
| 2026-06-13 | `GET /stops/{key}/departures` returns HTTP 200 + `{"stops":[]}` for nonexistent stops | Raise `stop_not_found` for an empty stop array. A returned stop with no departures is a successful empty result. |
| 2026-06-13 | `no_filter` contracts on operators/routes/stops/feeds are server-enforced guards, not API behavior | The upstream API accepts unfiltered requests on all endpoints (verified). The guards exist to prevent global dumps and force agents toward useful, scoped queries. |
| 2026-06-13 | The API accepts both `next` and `next_seconds` as the departures look-ahead parameter; use `next` in the service layer | Both param names work against the live API. Tool input is `next_seconds` (descriptive) and current-time requests send `next`. Explicit service-date requests omit it. |
| 2026-06-14 | Derive operator feed membership from `operator.feeds[]` | `/feeds` does not implement operator scope. Resolve the operator’s feed references, apply spec there, and fetch details or exact filtered matches for the selected feeds. |
| 2026-06-14 | Single-record 404s (`GET /operators/{key}`, `GET /feeds/{key}`) carry the caller's contract reason + a clean ID-named message (field-test finding) | Verified: an absent operator/feed key returns HTTP 404 + `{"error":"not found"}` (NOT a 200 + empty array — only `/departures` does that). The service's `classifyFetchError` was producing a generic `notFound` that leaked the endpoint path and dropped the declared `operator_not_found`/`feed_not_found` reason, making those contract entries dead. The 404 path now threads the contract reason + recovery and names the caller's ID, never the internal path. |

---

## Review pass

**Reviewer:** Independent design review (2026-06-13). Changes made directly to this file.

### Changes applied

| # | Area | Finding | Fix |
|:--|:-----|:--------|:----|
| 1 | Verified Response Shapes — Departures | `schedule_relationship` comment listed `SCHEDULED | ADDED | CANCELED | UNSCHEDULED | DUPLICATED` but omitted `STATIC`. Live API returns `STATIC` for all non-RT static-schedule trips; `SCHEDULED` for RT-covered trips. `STATIC` is the most common value in any feed without GTFS-RT. | Added `STATIC` to the enum comment in the response shape. |
| 2 | Tool Specs — `get_departures` real-time note | `scheduleRelationship` and real-time prediction availability are distinct upstream signals. | Document the presence of an estimated departure time as the source of `realtime`. |
| 3 | Tool Specs — `get_departures` output schema | `scheduleRelationship` described as `SCHEDULED, ADDED, CANCELED, UNSCHEDULED, or DUPLICATED` — wrong, `STATIC` was absent. | Updated `.describe()` text to list all six observed values with correct semantics. |
| 4 | Tool Specs — `get_departures` error contract (`stop_not_found`) | The error's `when` clause implied it triggers on a 404. The API returns HTTP 200 + `{"stops":[]}` for nonexistent stops (verified: `s-INVALID-notexist` → `{"stops":[]}` with HTTP 200). An implementation watching for a 404 would never throw `stop_not_found` — all invalid stop IDs would silently return empty departures. | Rewrote `when` clause to name the HTTP 200 + empty-array behavior, and added an IMPLEMENTATION NOTE explaining the detection strategy. |
| 5 | Tool Specs — `find_feeds` `spec` | API output uses uppercase specs such as `GTFS_RT`, while handlers use canonical lowercase values. | Case-fold and replace underscores with hyphens before enum validation; publish a string input schema that accepts the advertised variants. Unknown values still reject. |
| 6 | Tool Specs — `no_filter` error contracts | Three tools (`find_operators`, `find_routes`, `find_stops`) and `find_feeds` declare `no_filter` errors. The upstream API accepts all four endpoints with no filters (verified with live requests — all returned data). The error contracts as written implied this was an API constraint, which would have caused confusion when the service layer implemented it. | Clarified `when` text on each `no_filter` entry: "server-enforced guard — the API accepts unfiltered requests." |
| 7 | Implementation Order | Listed `createApp()` identity as `name`/`title` = `transitland-mcp-server`, `websiteUrl` the repo. Fleet identity rule: `createApp()` identity block is `name` + `title` ONLY — no `websiteUrl`/`description` (those belong in `package.json`/`server.json`). | Fixed the Implementation Order step to state `name` + `title` ONLY. |
| 8 | API Reference — departures endpoint | Listed params as `next(seconds)`. Both `next` and `next_seconds` work (verified), but the canonical API param is `next`. The tool input parameter is named `next_seconds` (for clarity), but the service layer must send `next`. The reference was ambiguous about which name the service sends. | Updated the API Reference table row to note both names are accepted; service sends `next`. |
| 9 | Decisions Log | Key live-API findings were not yet captured. | Added four new decision rows: `schedule_relationship` values, stop-not-found HTTP 200 behavior, `no_filter` server-enforcement, and `next`/`next_seconds` param aliasing. |

### Items confirmed correct (no change needed)

- **`meta.next` apikey leak** — verified: the `meta.next` URL in route responses embeds the apikey in plaintext (e.g., `https://transit.land/api/v2/rest/routes?after=…&apikey=<KEY>&…`). The design's requirement to discard `meta.next` and return only `after` is correct.
- **`truncated`/`shown`/`cap` as `.optional()` in enrichment** — correctly handled. Required truncation fields cause systemic -32007 on every non-truncated result; the design already calls them optional.
- **`totalCount` always present via `ctx.enrich.total()`** — correctly specified.
- **Error shapes** — `{"error":"Unauthorized"}` (401) and `{"error":"not found"}` (404) verified for operator/feed GET endpoints.
- **`served_by_onestop_ids` param name** — verified correct for stops endpoint.
- **`operator_onestop_id` param for routes** — verified: correct param name, returns results.
- **Feed version selection** — the newest history record remains available separately when it does not establish active coverage.
- **`spec` accepts lowercase and uppercase** — recognized inputs normalize to the lowercase canonical enum before validation; the advertised string schema permits uppercase API-output forms such as `GTFS_RT`.
- **Tool count and resource count** — 6 tools (including `get_operator`), 2 resources. Design says "All six tools" in the services section; count is accurate.
- **Geocode-delegation to openstreetmap** — correct; Transitland does not geocode place names (verified: no geocoding param exists on any endpoint).
