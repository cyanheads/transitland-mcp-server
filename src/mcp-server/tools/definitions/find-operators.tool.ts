/**
 * @fileoverview transitland_find_operators — find transit operators/agencies by name,
 * near a point or bounding box, by city, region, country, or Onestop ID. The entry point
 * for "what transit runs here?". Surfaces scheduled-data operators and their feeds.
 * @module mcp-server/tools/definitions/find-operators.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { bboxSchema } from '@/mcp-server/shared/bbox-schema.js';
import { discoveryParams } from '@/mcp-server/shared/discovery-params.js';
import { enrichPage } from '@/mcp-server/shared/enrich-page.js';
import { formatId, formatUrl, formatValue } from '@/mcp-server/shared/format-value.js';
import { optionalTextSchema } from '@/mcp-server/shared/optional-text-schema.js';
import { getTransitlandService } from '@/services/transitland/transitland-service.js';

export const findOperatorsTool = tool('transitland_find_operators', {
  title: 'transitland-mcp-server: find operators',
  description:
    'Find transit operators by name, location, or Onestop ID. Returns operator names and IDs, places served and published feeds. Use transitland_get_operator for individual agencies. Provide search, lat+lon, bbox, onestop_id, or a place filter (city_name, adm0_name, adm1_name, adm0_iso, adm1_iso). Place filters match registry entries directly. For a radius or bounding box, geocode place names with openstreetmap_search_places first.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    search: optionalTextSchema.describe(
      'Full-text search over operator and agency names (e.g. "BART", "Sound Transit"). Upstream-ranked. Combine with a place filter to disambiguate common names.',
    ),
    onestop_id: optionalTextSchema.describe(
      'Operator Onestop ID (e.g. "o-9q9-bart") for a direct lookup. For the complete record prefer transitland_get_operator.',
    ),
    lat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'Latitude of the search center (WGS84 decimal degrees). Requires lon. Transitland does not geocode — use openstreetmap_search_places to turn a place name into coordinates first.',
      ),
    lon: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe('Longitude of the search center (WGS84 decimal degrees). Requires lat.'),
    radius: z
      .number()
      .min(0)
      .max(100000)
      .default(1000)
      .describe(
        'Search radius in meters around lat/lon (max 100,000). Operators are matched when their service area intersects the radius.',
      ),
    bbox: bboxSchema,
    adm0_name: optionalTextSchema.describe(
      'Filter to a country by full English name (e.g. "United States of America", "Germany"). Coarse — pair with search or geography to narrow.',
    ),
    adm1_name: optionalTextSchema.describe(
      'Full region name in the registry (e.g. "California"). Pair with a country to disambiguate.',
    ),
    adm0_iso: z
      .string()
      .regex(/^\s*(?:[A-Za-z]{2}\s*)?$/, 'Use a two-letter country code such as US.')
      .toUpperCase()
      .optional()
      .pipe(optionalTextSchema)
      .describe('ISO 3166-1 alpha-2 country code, e.g. US or CA. Case-insensitive.'),
    adm1_iso: z
      .string()
      .regex(
        /^\s*(?:[A-Za-z]{2}-[A-Za-z0-9]{1,3}\s*)?$/,
        'Use a full subdivision code such as US-WA or JP-13.',
      )
      .toUpperCase()
      .optional()
      .pipe(optionalTextSchema)
      .describe(
        'ISO 3166-2 subdivision code including the country prefix, e.g. US-WA or JP-13. Case-insensitive.',
      ),
    city_name: optionalTextSchema.describe(
      'Full registry city name, e.g. Seattle. Combine with adm1_iso to distinguish cities with the same name.',
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .default(20)
      .describe(
        'Maximum operators to return. Values above 100 apply the 100-result page cap with a notice. Page further with the after cursor.',
      ),
    after: z
      .number()
      .int()
      .optional()
      .describe('Pagination cursor from a previous response (cursor). The next page may be empty.'),
  }),
  output: z.object({
    operators: z
      .array(
        z
          .object({
            onestopId: z
              .string()
              .describe(
                'Stable public Onestop ID (e.g. "o-9q9-bart"). Use for transitland_get_operator and as operator_onestop_id in find_feeds/find_routes.',
              ),
            name: z.string().describe('Operator name.'),
            shortName: z
              .string()
              .nullable()
              .describe('Short name/abbreviation (e.g. "BART"). Null when the feed omits it.'),
            website: z.string().nullable().describe('Operator website. Null when unknown.'),
            places: z
              .array(
                z
                  .object({
                    country: z.string().nullable().describe('Country (adm0) name.'),
                    region: z.string().nullable().describe('State/province (adm1) name.'),
                    city: z
                      .string()
                      .nullable()
                      .describe('City name. Null when the agency spans no single city.'),
                  })
                  .describe('A place (country/region/city) the operator serves.'),
              )
              .describe(
                'Distinct places this operator serves, summarized from its agencies. Empty when unmapped.',
              ),
            feeds: z
              .array(
                z
                  .object({
                    onestopId: z
                      .string()
                      .describe(
                        'Feed Onestop ID. Pass to transitland_find_feeds as onestop_id for license and fetch URL.',
                      ),
                    spec: z.string().describe('Feed spec: GTFS, GTFS_RT, GBFS, or MDS.'),
                    name: z.string().nullable().describe('Feed name. Often null.'),
                  })
                  .describe('A feed this operator publishes.'),
              )
              .describe(
                'Feeds this operator publishes. The bridge to the open-data catalog — a GTFS_RT entry here means real-time departures may be available.',
              ),
            wikidataId: z
              .string()
              .nullable()
              .describe(
                'Wikidata QID from source tags (e.g. "Q610120"), for cross-referencing wikidata-mcp-server. Null when absent.',
              ),
          })
          .describe('A matching operator.'),
      )
      .describe('Matching operators, upstream-ranked.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Number of operators returned.'),
    cursor: z
      .number()
      .optional()
      .describe('Pass as after with the same filters to fetch the next page, which may be empty.'),
    truncated: z.boolean().optional().describe('True when results were capped at the limit.'),
    shown: z.number().optional().describe('Number of operators returned.'),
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
      when: 'No search, coordinates, bbox, onestop_id, or place filter was provided (server-enforced guard — the API accepts unfiltered requests but returns a paginated global dump).',
      recovery:
        'Supply search, lat+lon, bbox, onestop_id, city_name, adm0_name, adm1_name, adm0_iso or adm1_iso. For coordinates, geocode with openstreetmap_search_places.',
    },
    {
      reason: 'incomplete_point',
      code: JsonRpcErrorCode.ValidationError,
      when: 'lat without lon or lon without lat.',
      recovery: 'Provide both lat and lon together, or use bbox instead for an area.',
    },
    {
      reason: 'rate_limited',
      code: JsonRpcErrorCode.RateLimited,
      retryable: true,
      thrownBy: 'service',
      when: 'Transitland returned HTTP 429 (free-tier rate limit).',
      recovery:
        'Wait a few seconds and retry. The free key is rate-limited; a Pro key raises the quota.',
    },
  ],

  async handler(input, ctx) {
    const params = discoveryParams(input, ctx.fail);
    const hasPlace =
      input.adm0_name || input.adm1_name || input.adm0_iso || input.adm1_iso || input.city_name;
    const page = await getTransitlandService().listOperators(params, ctx);
    enrichPage(ctx, page, {
      limit: params.limit,
      requestedLimit: input.limit,
      after: input.after,
      firstPageNotice: page.notices?.length
        ? ''
        : hasPlace
          ? 'No operators matched. Use exact registry names for the city, country and region, or try adm0_iso (US) and adm1_iso (US-WA) for the country and region. Check other filters too.'
          : 'No operators matched. Try city_name for a city, or geocode a place with openstreetmap_search_places and pass lat/lon or bbox. Otherwise broaden the search or radius.',
    });
    ctx.log.info('find_operators resolved', { count: page.items.length });
    return { operators: page.items };
  },

  format: (result) => {
    if (result.operators.length === 0) {
      return [{ type: 'text', text: 'No operators on this page.' }];
    }
    const lines: string[] = [];
    for (const op of result.operators) {
      lines.push(
        `**Operator:** ${formatValue(op.name)}${op.shortName === null ? '' : ` (${formatValue(op.shortName)})`}`,
      );
      lines.push(`**Onestop ID:** ${formatId(op.onestopId)}`);
      lines.push(`**Website:** ${formatUrl(op.website)}`);
      lines.push(`**Wikidata:** ${formatId(op.wikidataId)}`);
      if (op.places.length > 0) {
        const places = op.places
          .map((p) => [p.city, p.region, p.country].filter(Boolean).join(', '))
          .filter(Boolean)
          .join(' · ');
        lines.push(`**Places:** ${formatValue(places || null)}`);
      } else {
        lines.push('**Places:** Not available');
      }
      if (op.feeds.length > 0) {
        lines.push(
          `**Feeds:** ${op.feeds.map((f) => `${formatId(f.onestopId)} (${formatValue(f.spec)})${f.name === null ? '' : ` "${formatValue(f.name)}"`}`).join(', ')}`,
        );
      } else {
        lines.push('**Feeds:** Not available');
      }
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});
