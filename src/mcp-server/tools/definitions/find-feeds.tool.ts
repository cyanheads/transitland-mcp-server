/**
 * @fileoverview transitland_find_feeds — discover GTFS, GTFS-Realtime, GBFS, and MDS feeds
 * in the open-data registry. The standout capability: where to legally get a place's
 * transit data, the fetch URL, the license terms, and feed-version metadata.
 * @module mcp-server/tools/definitions/find-feeds.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { enrichPage } from '@/mcp-server/shared/enrich-page.js';
import { feedSchema } from '@/mcp-server/shared/feed-schema.js';
import { formatId, formatUrl, formatValue } from '@/mcp-server/shared/format-value.js';
import { optionalTextSchema } from '@/mcp-server/shared/optional-text-schema.js';
import { getTransitlandService } from '@/services/transitland/transitland-service.js';
import type { FeedRecord } from '@/services/transitland/types.js';

function formatFetch(version: FeedRecord['latestFetch']): string {
  return `${formatValue(version.fetchedAt)} · calendar ${formatValue(version.earliestServiceDate)} → ${formatValue(version.latestServiceDate)} · sha1 ${formatId(version.sha1)}`;
}

export const findFeedsTool = tool('transitland_find_feeds', {
  title: 'transitland-mcp-server: find feeds',
  description:
    'Discover GTFS, GTFS-Realtime, GBFS, and MDS feeds by exact feed ID, operator, feed spec, fetch state, or search term. Provide at least one filter. Pass operator_onestop_id from transitland_find_operators to list the feeds an operator publishes. Other filters narrow that set. Each result includes download and license details, the active version (latestFetch), and the newest fetch (newestFetch) when different or unconfirmed as active. A fetch timestamp alone does not establish service coverage. For departures use transitland_get_departures.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    onestop_id: optionalTextSchema.describe(
      'Exact feed Onestop ID (e.g. "f-9q9-bart") or positive internal feed ID as a string. Combines with the other filters.',
    ),
    operator_onestop_id: optionalTextSchema.describe(
      'Restrict to feeds published by this operator (Onestop ID, e.g. "o-9q9-bart"). The reliable way to find a specific agency\'s feeds — get the ID from transitland_find_operators.',
    ),
    spec: optionalTextSchema
      .transform((value) => value?.toLowerCase().replaceAll('_', '-'))
      .pipe(z.enum(['gtfs', 'gtfs-rt', 'gbfs', 'mds']).optional())
      .describe(
        'Filter by feed spec. "gtfs" = static schedule data; "gtfs-rt" = real-time (trip updates, vehicle positions, alerts); "gbfs" = bikeshare/micromobility; "mds" = mobility data spec. Omit to return all specs. The API accepts both lowercase ("gtfs-rt") and uppercase ("GTFS_RT") on input; the output spec is always uppercase (GTFS, GTFS_RT, GBFS, MDS).',
      ),
    search: optionalTextSchema.describe(
      'Full-text search over feed names and identifiers (e.g. "511 Regional", "MBTA"). Useful when you know a feed by name but not its operator.',
    ),
    fetch_error: z
      .boolean()
      .optional()
      .describe(
        'When true, return only feeds whose most recent fetch failed (stale/broken sources). When false, only successfully-fetched feeds. Omit for both. Useful for data-quality auditing.',
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .default(20)
      .describe(
        'Maximum feeds to return. Values above 100 apply the 100-result page cap with a notice. Page further with the after cursor.',
      ),
    after: z
      .number()
      .int()
      .optional()
      .describe(
        'Pagination cursor from a previous response (cursor). The next page may be empty. Ignored when filtering by operator.',
      ),
  }),
  output: z.object({
    feeds: z
      .array(feedSchema)
      .describe('Matching feeds with fetch URLs, license terms, and version metadata.'),
  }),
  enrichment: {
    totalCount: z.number().describe('Number of feeds returned.'),
    cursor: z
      .number()
      .optional()
      .describe(
        'Pass as after with the same filters to fetch the next page, which may be empty. Absent for operator-scoped feeds.',
      ),
    truncated: z.boolean().optional().describe('True when results were capped at the limit.'),
    shown: z.number().optional().describe('Number of feeds returned.'),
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
      when: 'No onestop_id, operator_onestop_id, spec, search, or fetch_error filter was provided (server-enforced guard — the upstream API accepts unfiltered requests but returns a global firehose).',
      recovery:
        'Provide at least one filter — operator_onestop_id (from transitland_find_operators) is the most reliable.',
    },
    {
      reason: 'operator_not_found',
      code: JsonRpcErrorCode.NotFound,
      thrownBy: 'service',
      when: 'operator_onestop_id was provided but no operator exists for it (feeds are resolved from the operator record).',
      recovery:
        'Verify the operator Onestop ID (e.g. "o-9q9-bart") or find it with transitland_find_operators.',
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
    const limit = Math.min(input.limit, 100);
    const hasFilter =
      !!input.onestop_id ||
      !!input.operator_onestop_id ||
      !!input.spec ||
      !!input.search ||
      input.fetch_error !== undefined;
    if (!hasFilter) {
      throw ctx.fail('no_filter');
    }

    const service = getTransitlandService();
    const page = input.operator_onestop_id
      ? await service.listFeedsForOperator(input.operator_onestop_id, ctx, {
          ...(input.spec && { spec: input.spec }),
          ...(input.onestop_id && { onestop_id: input.onestop_id }),
          ...(input.search !== undefined && { search: input.search }),
          ...(input.fetch_error !== undefined && { fetch_error: input.fetch_error }),
          limit,
          failReason: { reason: 'operator_not_found' },
        })
      : await service.listFeeds(
          {
            onestop_id: input.onestop_id,
            spec: input.spec,
            search: input.search,
            fetch_error: input.fetch_error,
            limit,
            after: input.after,
          },
          ctx,
        );
    enrichPage(ctx, page, {
      limit,
      requestedLimit: input.limit,
      after: input.after,
      singlePage: Boolean(input.operator_onestop_id),
      firstPageNotice: page.notices?.length
        ? ''
        : input.operator_onestop_id
          ? 'This operator publishes no feeds matching these filters. Broaden the filters or check the operator record with transitland_get_operator.'
          : 'No feeds matched. Check the exact feed ID or broaden the filters. To find an operator’s feeds, get its Onestop ID with transitland_find_operators and pass it as operator_onestop_id.',
    });
    ctx.log.info('find_feeds resolved', { count: page.items.length });
    return { feeds: page.items };
  },

  format: (result) => {
    if (result.feeds.length === 0) {
      return [{ type: 'text', text: 'No feeds on this page.' }];
    }
    const lines: string[] = [];
    for (const feed of result.feeds) {
      lines.push(`**Feed:** ${formatId(feed.onestopId)} — ${formatValue(feed.spec)}`);
      lines.push(`**Name:** ${formatValue(feed.name)}`);
      lines.push(`**Fetch URL:** ${formatUrl(feed.fetchUrl)}`);
      lines.push(
        `**Authorization required:** ${feed.authorizationRequired ? 'Yes (separate key/registration)' : 'No'}`,
      );
      const rt = feed.realtimeUrls;
      if (rt.tripUpdates || rt.vehiclePositions || rt.alerts) {
        lines.push(
          `**GTFS-RT endpoints:** trip-updates ${formatUrl(rt.tripUpdates)} · vehicles ${formatUrl(rt.vehiclePositions)} · alerts ${formatUrl(rt.alerts)}`,
        );
      } else {
        lines.push('**GTFS-RT endpoints:** None');
      }
      const lic = feed.license;
      lines.push(
        `**License:** SPDX ${lic.spdxIdentifier === null ? 'unknown' : formatId(lic.spdxIdentifier)} · redistribution ${lic.redistributionAllowed} · commercial ${lic.commercialUseAllowed} · derived ${lic.createDerivedProduct} · attribution-optional ${lic.useWithoutAttribution} · share-alike-optional ${lic.shareAlikeOptional}`,
      );
      lines.push(`**License URL:** ${formatUrl(lic.url)}`);
      lines.push(`**Attribution text:** ${formatValue(lic.attributionText)}`);
      lines.push(`**Attribution instructions:** ${formatValue(lic.attributionInstructions)}`);
      lines.push(`**Active version:** fetched ${formatFetch(feed.latestFetch)}`);
      if (feed.newestFetch) lines.push(`**Newest fetch:** ${formatFetch(feed.newestFetch)}`);
      lines.push('');
    }
    return [{ type: 'text', text: lines.join('\n').trimEnd() }];
  },
});
