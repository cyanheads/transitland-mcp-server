/**
 * @fileoverview transitland://feed/{onestop_id} — feed record by Onestop ID: spec,
 * fetch URL, license, and feed-version metadata. The catalog entry for one feed. Mirrors a
 * single-feed lookup from transitland_find_feeds.
 * @module mcp-server/resources/definitions/feed.resource
 */

import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { feedSchema } from '@/mcp-server/shared/feed-schema.js';
import { getTransitlandService } from '@/services/transitland/transitland-service.js';

export const feedResource = resource('transitland://feed/{onestop_id}', {
  name: 'transitland-feed',
  title: 'transitland-mcp-server: feed record',
  description:
    'Look up one registry feed by Onestop ID or internal ID. Includes the spec, fetch URL, license terms, active version (latestFetch), and newest fetch (newestFetch) when different or unconfirmed as active. Mirrors one transitland_find_feeds result.',
  mimeType: 'application/json',
  params: z.object({
    onestop_id: z
      .string()
      .min(1)
      .describe('Feed Onestop ID (e.g. "f-9q9-bart") or internal integer ID.'),
  }),
  output: feedSchema,
  errors: [
    {
      reason: 'feed_not_found',
      code: JsonRpcErrorCode.NotFound,
      thrownBy: 'service',
      when: 'No feed exists for the given Onestop ID or internal ID.',
      recovery:
        'Verify the ID format (e.g. "f-9q9-bart") or discover feeds with transitland_find_feeds.',
    },
  ],

  handler(params, ctx) {
    return getTransitlandService().getFeed(params.onestop_id, ctx, { reason: 'feed_not_found' });
  },

  list: () => ({
    resources: [
      {
        uri: 'transitland://feed/f-9q9-bart',
        name: 'BART GTFS feed (example)',
        mimeType: 'application/json',
      },
    ],
  }),
});
