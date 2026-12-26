/**
 * @fileoverview Geographic query parameters for operator, route and stop discovery.
 * @module mcp-server/shared/discovery-params
 */
import { normalizeBbox } from '@/mcp-server/shared/bbox-schema.js';

interface DiscoveryInput {
  after?: number | undefined;
  bbox?: string | undefined;
  lat?: number | undefined;
  limit: number;
  lon?: number | undefined;
  radius: number;
  [filter: string]: string | number | undefined;
}

/** Only parsed filters count toward scope. Pagination and the default radius never do. */
export function discoveryParams(
  { lat, lon, radius, bbox, limit, after, ...filters }: DiscoveryInput,
  fail: (reason: 'incomplete_point' | 'no_filter') => Error,
) {
  if ((lat === undefined) !== (lon === undefined)) throw fail('incomplete_point');
  const box = normalizeBbox(bbox);
  if (lat === undefined && !box && Object.values(filters).every((value) => value === undefined)) {
    throw fail('no_filter');
  }
  return {
    limit: Math.min(limit, 100),
    bbox: box,
    ...filters,
    after,
    ...(lat !== undefined && { lat, lon, radius }),
  };
}
