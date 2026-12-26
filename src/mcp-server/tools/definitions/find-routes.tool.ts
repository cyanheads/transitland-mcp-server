/**
 * @fileoverview transitland_find_routes — find routes near a point, within a bounding
 * box, by stop served, operator, Onestop ID, name or mode. Returns scheduled route
 * records: name, mode, brand color, operating agency.
 * @module mcp-server/tools/definitions/find-routes.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { bboxSchema } from '@/mcp-server/shared/bbox-schema.js';
import { discoveryParams } from '@/mcp-server/shared/discovery-params.js';
import { enrichPage } from '@/mcp-server/shared/enrich-page.js';
import { formatId, formatValue } from '@/mcp-server/shared/format-value.js';
import { optionalTextSchema } from '@/mcp-server/shared/optional-text-schema.js';
import { getTransitlandService } from '@/services/transitland/transitland-service.js';

export const findRoutesTool = tool('transitland_find_routes', {
  title: 'transitland-mcp-server: find routes',
  description:
    "Find scheduled routes by stop served, geography, operator, ID, name or mode. Returns each route's Onestop ID, short and long name, mode, brand color and operating agency. For live departures use transitland_get_departures. Provide lat+lon, bbox, operator_onestop_id, onestop_id, route_type, serves_stop_onestop_id or search. Use a boarding stop or platform ID for service at a stop. Parent stations can miss platform routes. For geographic queries, geocode place names with openstreetmap_search_places first.",
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    lat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'Latitude of the search center (WGS84). Requires lon. Geocode place names with openstreetmap_search_places first — Transitland does not accept place names.',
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
      .max(50000)
      .default(1000)
      .describe(
        'Search radius in meters around lat/lon (max 50,000). Routes are matched when they pass within the radius.',
      ),
    bbox: bboxSchema,
    operator_onestop_id: optionalTextSchema.describe(
      'Restrict to routes operated by this operator (Onestop ID, e.g. "o-9q9-bart"). Combine with search to find a specific line within an operator.',
    ),
    onestop_id: optionalTextSchema.describe(
      'Fetch one route directly by its Onestop ID (e.g. "r-9q9p-800") or internal integer ID.',
    ),
    serves_stop_onestop_id: optionalTextSchema.describe(
      'Find routes serving this stop or platform Onestop ID from transitland_find_stops. A radius search also finds routes that pass nearby.',
    ),
    route_type: z
      .number()
      .int()
      .optional()
      .describe(
        'GTFS route_type filter: 0=tram/streetcar, 1=subway/metro, 2=rail, 3=bus, 4=ferry, 5=cable tram, 6=aerial lift, 7=funicular, 11=trolleybus, 12=monorail. Omit for all modes.',
      ),
    search: optionalTextSchema.describe(
      'Full-text search over route short and long names (e.g. "Red Line", "44"). Pair with operator_onestop_id or geography to disambiguate.',
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .default(20)
      .describe(
        'Maximum routes to return. Values above 100 apply the 100-result page cap with a notice. Page further with the after cursor.',
      ),
    after: z
      .number()
      .int()
      .optional()
      .describe('Pagination cursor from a previous response (cursor). The next page may be empty.'),
  }),
  output: z.object({
    routes: z
      .array(
        z
          .object({
            onestopId: z.string().describe('Stable public Onestop ID (e.g. "r-9q9p-800").'),
            shortName: z
              .string()
              .nullable()
              .describe(
                'Route short name/number as shown to riders (e.g. "44", "Red"). Null when the feed omits it.',
              ),
            longName: z
              .string()
              .nullable()
              .describe('Full route name (e.g. "Harlem - 14th Street"). Null when omitted.'),
            description: z
              .string()
              .nullable()
              .describe('Route description (e.g. "via Columbus / 7 Av"). Often null.'),
            routeType: z
              .number()
              .nullable()
              .describe('GTFS route_type integer. Null when omitted upstream.'),
            mode: z
              .string()
              .describe(
                'Human-readable basic or recognized extended GTFS mode, including coach and water transport. Extended urban rail 400–404 uses the coarse label subway. "unknown" when route_type is missing; "type N" for other present codes.',
              ),
            color: z
              .string()
              .nullable()
              .describe(
                'Brand color as a hex string without "#" (e.g. "00AEEF"). Null when unspecified.',
              ),
            operator: z
              .object({
                onestopId: z
                  .string()
                  .nullable()
                  .describe(
                    'Operating agency Onestop ID (e.g. "o-dr5r-nyct"). Use with transitland_get_operator.',
                  ),
                name: z.string().describe('Operating agency name.'),
              })
              .describe('The agency that runs this route.'),
            feedOnestopId: z
              .string()
              .nullable()
              .describe(
                'Onestop ID of the feed this route came from. Pass to transitland_find_feeds as onestop_id for source data and license.',
              ),
          })
          .describe('A matching route.'),
      )
      .describe('Matching routes, upstream-ranked.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Number of routes returned.'),
    cursor: z
      .number()
      .optional()
      .describe('Pass as after with the same filters to fetch the next page, which may be empty.'),
    truncated: z.boolean().optional().describe('True when results were capped at the limit.'),
    shown: z.number().optional().describe('Number of routes returned.'),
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
      when: 'No point, bbox, operator, route ID, mode, stop or search filter was supplied.',
      recovery:
        'Supply lat+lon, bbox, operator_onestop_id, onestop_id, route_type, serves_stop_onestop_id or search. For geographic queries, geocode with openstreetmap_search_places first.',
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
    const page = await getTransitlandService().listRoutes(params, ctx);
    enrichPage(ctx, page, {
      limit: params.limit,
      requestedLimit: input.limit,
      after: input.after,
      firstPageNotice: input.serves_stop_onestop_id
        ? 'No routes matched. Try a boarding stop or platform Onestop ID from transitland_find_stops with location_type=0. A parent station can miss platform routes. Check other filters too.'
        : 'No routes matched. If you passed a place name, geocode it to coordinates with openstreetmap_search_places first. Otherwise widen the radius or filter by operator_onestop_id.',
    });
    ctx.log.info('find_routes resolved', { count: page.items.length });
    return { routes: page.items };
  },

  format: (result) => {
    if (result.routes.length === 0) {
      return [{ type: 'text', text: 'No routes on this page.' }];
    }
    const lines: string[] = [];
    for (const route of result.routes) {
      lines.push(`**Route short name:** ${formatValue(route.shortName)}`);
      lines.push(`**Route name:** ${formatValue(route.longName)}`);
      lines.push(`**Onestop ID:** ${formatId(route.onestopId)}`);
      lines.push(
        `**Mode:** ${formatValue(route.mode)} (route_type ${route.routeType ?? 'unknown'})`,
      );
      lines.push(`**Color:** ${route.color ? `#${formatValue(route.color)}` : 'Not available'}`);
      lines.push(
        `**Operator:** ${formatValue(route.operator.name)}${route.operator.onestopId === null ? '' : ` (${formatId(route.operator.onestopId)})`}`,
      );
      lines.push(`**Description:** ${formatValue(route.description)}`);
      lines.push(`**Feed:** ${formatId(route.feedOnestopId)}`);
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});
