/**
 * @fileoverview transitland_find_stops — find stops/stations near a point or within a
 * bounding box, by Onestop ID, location type or network. The locate-a-stop
 * step before departures.
 * @module mcp-server/tools/definitions/find-stops.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { bboxSchema } from '@/mcp-server/shared/bbox-schema.js';
import { discoveryParams } from '@/mcp-server/shared/discovery-params.js';
import { enrichPage } from '@/mcp-server/shared/enrich-page.js';
import { formatId, formatValue } from '@/mcp-server/shared/format-value.js';
import { optionalTextSchema } from '@/mcp-server/shared/optional-text-schema.js';
import { getTransitlandService } from '@/services/transitland/transitland-service.js';

export const findStopsTool = tool('transitland_find_stops', {
  title: 'transitland-mcp-server: find stops',
  description:
    'Find stops and stations by name, location, Onestop ID, type or network. Returns stop IDs, names, stop and platform codes, descriptions, coordinates, types, wheelchair accessibility and timezones. Pass a stop or station Onestop ID to transitland_get_departures. Provide lat+lon, bbox, onestop_id, location_type, served_by_onestop_ids or search. For geographic queries, geocode place names with openstreetmap_search_places first. Stop-name search needs no geocoding.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    lat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'Latitude of the search center (WGS84). Requires lon. Geocode place names with openstreetmap_search_places first.',
      ),
    lon: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe('Longitude of the search center (WGS84). Requires lat.'),
    radius: z
      .number()
      .min(0)
      .max(10000)
      .default(500)
      .describe(
        'Search radius in meters around lat/lon (max 10,000). Keep small (≤500m) in dense areas — stations multiply quickly.',
      ),
    bbox: bboxSchema,
    onestop_id: optionalTextSchema.describe(
      'Fetch one stop directly by its Onestop ID (e.g. "s-9q8yyw3xjw-powell") or internal integer ID.',
    ),
    location_type: z
      .number()
      .int()
      .min(0)
      .max(4)
      .optional()
      .describe(
        'GTFS location type. Use 0 for stops and platforms, 1 for stations, 2 for entrances and exits, 3 for generic nodes, or 4 for boarding areas.',
      ),
    served_by_onestop_ids: optionalTextSchema
      .transform(
        (list) =>
          list
            ?.split(',')
            .map((id) => id.trim())
            .filter(Boolean)
            .join(',') || undefined,
      )
      .describe(
        'Restrict to stops served by these operators or routes — a comma-separated list of operator/route Onestop IDs (e.g. "o-9q9-bart"). Combine with geography to find an operator\'s stops in an area.',
      ),
    search: optionalTextSchema.describe(
      'Full-text search over stop names (e.g. "Powell", "Union Station"). Pair with geography to disambiguate common names.',
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .default(20)
      .describe(
        'Maximum stops to return. Values above 100 apply the 100-result page cap with a notice. Page further with the after cursor.',
      ),
    after: z
      .number()
      .int()
      .optional()
      .describe('Pagination cursor from a previous response (cursor). The next page may be empty.'),
  }),
  output: z.object({
    stops: z
      .array(
        z
          .object({
            onestopId: z
              .string()
              .describe(
                'Public Onestop ID (e.g. "s-9q8yyw3xjw-powell"). Use with transitland_get_departures. For routes serving a stop or platform, pass its ID as serves_stop_onestop_id to transitland_find_routes.',
              ),
            name: z
              .string()
              .nullable()
              .describe('Stop/station name. Null for unnamed generic nodes (location_type 3).'),
            stopId: z
              .string()
              .nullable()
              .describe(
                'GTFS stop_id in the source feed. Combine feedOnestopId and stopId as <feedOnestopId>:<stopId> for a feed-scoped departure lookup.',
              ),
            code: z
              .string()
              .nullable()
              .describe('Public stop code printed on signage, when published. Null otherwise.'),
            platformCode: z.string().nullable().describe('Platform code when published.'),
            description: z.string().nullable().describe('Stop description when published.'),
            lat: z
              .number()
              .nullable()
              .describe('Latitude (WGS84). Null when upstream coordinates are missing.'),
            lon: z
              .number()
              .nullable()
              .describe('Longitude (WGS84). Null when upstream coordinates are missing.'),
            locationType: z
              .number()
              .describe(
                'GTFS location_type: 0=platform/stop, 1=station, 2=entrance/exit, 3=generic node, 4=boarding area.',
              ),
            locationTypeLabel: z
              .string()
              .describe(
                'Human-readable location type: stop, station, entrance, node, or boarding area.',
              ),
            wheelchairBoarding: z
              .enum(['accessible', 'not_accessible', 'unknown'])
              .describe('Wheelchair accessibility, mapped from GTFS (1/2/0).'),
            timezone: z
              .string()
              .nullable()
              .describe(
                'IANA timezone of the stop (e.g. "America/Los_Angeles"). Null when the feed omits it.',
              ),
            parentOnestopId: z
              .string()
              .nullable()
              .describe(
                'Onestop ID of the parent station when known. Null for top-level stops or unresolved parents.',
              ),
            place: z
              .object({
                country: z.string().nullable().describe('Country (adm0) name.'),
                region: z.string().nullable().describe('State/province (adm1) name.'),
              })
              .describe('Country/region the stop sits in.'),
            feedOnestopId: z
              .string()
              .nullable()
              .describe(
                'Onestop ID of the source feed. Pass to transitland_find_feeds as onestop_id for license and fetch URL.',
              ),
          })
          .describe('A matching stop or station.'),
      )
      .describe(
        'Matching stops and stations. For station-wide departures, pass the parent station ID to transitland_get_departures.',
      ),
  }),
  enrichment: {
    totalCount: z.number().describe('Number of stops returned.'),
    cursor: z
      .number()
      .optional()
      .describe('Pass as after with the same filters to fetch the next page, which may be empty.'),
    truncated: z.boolean().optional().describe('True when results were capped at the limit.'),
    shown: z.number().optional().describe('Number of stops returned.'),
    cap: z.number().optional().describe('The limit applied.'),
    notice: z
      .string()
      .optional()
      .describe('Page status, continuation guidance, or service notices.'),
  },
  errors: [
    {
      reason: 'no_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No point, bbox, stop ID, location type, network or search filter was supplied.',
      recovery:
        'Supply lat+lon, bbox, onestop_id, location_type, served_by_onestop_ids or search. For geographic queries, geocode place names with openstreetmap_search_places first.',
    },
    {
      reason: 'incomplete_point',
      code: JsonRpcErrorCode.ValidationError,
      when: 'lat without lon or lon without lat.',
      recovery: 'Provide both lat and lon together, or use bbox for an area.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      retryable: true,
      thrownBy: 'service',
      when: 'Transitland returned HTTP 429.',
      recovery: 'Wait a few seconds and retry; the free key is rate-limited.',
    },
  ],

  async handler(input, ctx) {
    const params = discoveryParams(input, ctx.fail);
    const page = await getTransitlandService().listStops(params, ctx);
    enrichPage(ctx, page, {
      limit: params.limit,
      requestedLimit: input.limit,
      after: input.after,
      firstPageNotice:
        'No stops matched. Broaden the stop-name search or check location_type and served_by_onestop_ids. For geographic queries, geocode place names with openstreetmap_search_places first or widen the radius.',
    });
    ctx.log.info('find_stops resolved', { count: page.items.length });
    return { stops: page.items };
  },

  format: (result) => {
    if (result.stops.length === 0) {
      return [{ type: 'text', text: 'No stops on this page.' }];
    }
    const lines: string[] = [];
    for (const stop of result.stops) {
      lines.push(`**Stop:** ${formatValue(stop.name)}`);
      lines.push(`**Onestop ID:** ${formatId(stop.onestopId)}`);
      lines.push(
        `**Location type:** ${formatValue(stop.locationTypeLabel)} (${stop.locationType})`,
      );
      lines.push(`**Coordinates:** ${stop.lat ?? 'unknown'}, ${stop.lon ?? 'unknown'}`);
      lines.push(`**Code:** ${formatValue(stop.code)}`);
      lines.push(`**GTFS stop ID:** ${formatId(stop.stopId)}`);
      lines.push(`**Platform code:** ${formatValue(stop.platformCode)}`);
      lines.push(`**Description:** ${formatValue(stop.description)}`);
      lines.push(`**Wheelchair:** ${stop.wheelchairBoarding}`);
      lines.push(`**Timezone:** ${formatValue(stop.timezone)}`);
      lines.push(`**Parent station:** ${formatId(stop.parentOnestopId)}`);
      const place = [stop.place.region, stop.place.country].filter(Boolean).join(', ');
      lines.push(`**Place:** ${formatValue(place || null)}`);
      lines.push(`**Feed:** ${formatId(stop.feedOnestopId)}`);
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});
