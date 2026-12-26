---
name: transitland-guide
description: Use transitland_* tools to find routes serving a stop, check departures around a place, interpret overnight service and disruption alerts, or find an operator's transit feed and check its reuse terms.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.1"
---

## Scope

Transitland covers indexed transit networks and their published feeds. The server uses a Transitland API key. Stop departures and alerts are limited to what Transitland has for the selected stop, its returned children, and the returned trips.

## Identifiers

- Take the operator Onestop ID from `transitland_find_operators` for `transitland_get_operator` or an operator's feed and route searches.
- Take the feed Onestop ID from the operator's feed references, `transitland_find_feeds`, or the source-feed reference on a route or stop when present. Use it for an exact feed lookup when checking the terms for a specific dataset.
- Take the station or platform Onestop ID from `transitland_find_stops` for `transitland_get_departures`. A child's `parentOnestopId`, when resolved, is the ID to use for departures across the station. Use `platformCode` and the stop description when present to identify the boarding platform and direction.
- An Onestop ID may match several records. For one feed's record, combine `feedOnestopId` and `stopId` from `transitland_find_stops` as `<feedOnestopId>:<stopId>`. Copy the GTFS stop ID exactly, including any spaces or additional colons.
- A departure's `route.onestopId` can resolve line details through `transitland_find_routes`. A departure's `tripId` identifies a trip within the GTFS feed listed in `platform.feedOnestopId` when available.

## Gates

- Before concluding that a station has no routes, check its boarding platforms. Search nearby with `location_type: 0`, match `parentOnestopId` where available, then pass each platform’s Onestop ID to `transitland_find_routes` as `serves_stop_onestop_id`. A route passing nearby may skip the stop.
- Before reporting that a place has no indexed stops, verify the place and review the first-page filters. A point and bounding box intersect, so a point outside the intended box can hide every match. Use a precise stop name or coordinates near the place. Continue general searches with the returned cursor and the same filters. An empty continuation ends that listing.
- Before reporting no departures, verify that the station or intended platform and the local time window match the question. For service after midnight, check the preceding GTFS service date as appropriate. A Monday service day can include departures on Tuesday, expressed with GTFS hours such as `25:15:00`. Use the returned timestamp to present the local departure time. Report an empty result as no departures returned for the checked window. When typical-service fallback is enabled, present the result as representative, even if the returned service date matches the request. For dated service, leave fallback off.
- Before presenting a departure as boardable, check the row's cancellation status and the applicable stop and trip alerts. Check each row for a prediction when describing it as live. Use the operator's disruption information for agency-wide coverage.
- If the station reaches Transitland's 100-child limit, query the intended platform by its own Onestop ID. If the departure list is truncated, raise `limit` up to 100 or narrow the departure window.
- Before claiming permission to redistribute or use a feed commercially, check the exact feed's terms for the intended use, including attribution and share-alike obligations. Resolve unknown terms from the license URL or the publisher. Endpoint authorization controls access to the data. Reuse permission comes from the applicable license.

## Workflows

**Departures near a place.** For a known station name, start with `transitland_find_stops`. For an address or landmark, resolve coordinates with `openstreetmap_search_places` if available, then look for nearby stops. Choose the station for departures across returned platforms or the specific platform for a known boarding location. Use the route and headsign to identify the rider's direction in the returned departures.

**An operator's downloadable data.** Look up the operator by name or registered city. Combine `city_name` with a region such as `adm1_iso: "US-WA"` to disambiguate. If the place lookup misses, try coordinates near the service area. Use the operator’s Onestop ID in `transitland_find_feeds`. Choose the dataset by spec and feed ID before using its URL or license. Operator-scoped results are a single page. If capped, narrow the feed search or use an exact feed reference from `transitland_get_operator`.

**Dated service.** Check the active version’s `latestFetch` dates. Missing dates leave coverage unknown. A separately reported `newestFetch` may describe a schedule that has yet to take effect. Even within the active calendar range, confirm service at the stop on the requested date.
