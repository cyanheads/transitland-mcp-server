/**
 * @fileoverview Feed version selection across registry, operator and resource reads.
 * @module tests/integration/feed-versions.int.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { feedResource } from '@/mcp-server/resources/definitions/feed.resource.js';
import { findFeedsTool } from '@/mcp-server/tools/definitions/find-feeds.tool.js';
import { initTransitlandService } from '@/services/transitland/transitland-service.js';

const origin = 'https://registry.example.test';
const http = createFetchMock();
const feed = {
  onestop_id: 'f-link',
  spec: 'GTFS',
  feed_state: { feed_version: { id: 10, fetched_at: '2026-12-08T01:00:00Z', sha1: ' ' } },
  feed_versions: [
    {
      id: 12,
      fetched_at: '2026-12-17T01:00:00Z',
      sha1: 'def',
      earliest_calendar_date: '2027-01-04',
      latest_calendar_date: '2028-01-02',
    },
    { id: 11, sha1: 'other' },
    {
      id: 10,
      sha1: 'abc',
      earliest_calendar_date: '2026-12-09',
      latest_calendar_date: '2027-04-05',
    },
  ],
};
const versions = {
  latestFetch: {
    fetchedAt: '2026-12-08T01:00:00Z',
    sha1: 'abc',
    earliestServiceDate: '2026-12-09',
    latestServiceDate: '2027-04-05',
  },
  newestFetch: {
    fetchedAt: '2026-12-17T01:00:00Z',
    sha1: 'def',
    earliestServiceDate: '2027-01-04',
    latestServiceDate: '2028-01-02',
  },
};

beforeAll(() => {
  vi.stubEnv('TRANSITLAND_API_KEY', 'test-key');
  vi.stubEnv('TRANSITLAND_BASE_URL', origin);
  initTransitlandService({} as never, {} as never);
  http.install();
});
beforeEach(() => {
  http.reset();
  http.route({
    match: (request) => {
      const url = new URL(request.url);
      return url.origin === origin && url.pathname === '/operators/o-link';
    },
    respond: Response.json({
      operators: [{ onestop_id: 'o-link', feeds: [{ onestop_id: 'f-link', spec: 'GTFS' }] }],
    }),
  });
  http.route({
    match: (request) => {
      const url = new URL(request.url);
      return url.origin === origin && ['/feeds', '/feeds/f-link'].includes(url.pathname);
    },
    respond: (request) => {
      if (new URL(request.url).searchParams.get('spec') === 'gtfs-rt') {
        return Response.json({
          feeds: [
            {
              onestop_id: 'f-rt',
              spec: 'GTFS_RT',
              urls: { realtime_trip_updates: 'https://example.test/trips' },
            },
          ],
        });
      }
      return Response.json({ feeds: [feed] });
    },
  });
});
afterAll(() => {
  http.restore();
  vi.unstubAllEnvs();
});

describe('feed versions', () => {
  it('exposes a listed trip-updates endpoint without inferring a fetch or live prediction', async () => {
    const result = await runToolContract(findFeedsTool, { spec: 'gtfs-rt' });
    expect(result.structuredContent).toMatchObject({
      feeds: [
        {
          realtimeUrls: { tripUpdates: 'https://example.test/trips' },
          latestFetch: {
            fetchedAt: null,
            earliestServiceDate: null,
            latestServiceDate: null,
            sha1: null,
          },
        },
      ],
    });
    expect(result.structuredContent).not.toHaveProperty('feeds.0.newestFetch');
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    expect(text).toContain('https://example.test/trips');
    expect(text).toContain('**Active version:** fetched Not available');
    expect(text).not.toContain('**Newest fetch:**');
    expect(text).not.toContain('prediction');
  });

  it('honors caller cancellation before requesting feed history', async () => {
    const signal = AbortSignal.abort(new DOMException('Cancelled feed read', 'AbortError'));
    const result = await runToolContract(findFeedsTool, { spec: 'gtfs' }, { context: { signal } });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(http.calls).toHaveLength(0);
  });

  it.each([
    { spec: 'gtfs' },
    { onestop_id: 'f-link' },
    { operator_onestop_id: 'o-link' },
    { operator_onestop_id: 'o-link', onestop_id: 'f-link', spec: 'GTFS' },
  ])('keeps the active calendar separate from the newest fetch for %j', async (input) => {
    const result = await runToolContract(findFeedsTool, input);
    expect(result.structuredContent).toMatchObject({ feeds: [versions] });
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    expect(text).toContain(
      '**Active version:** fetched 2026-12-08T01:00:00Z · calendar 2026-12-09 → 2027-04-05 · sha1 `abc`',
    );
    expect(text).toContain(
      '**Newest fetch:** 2026-12-17T01:00:00Z · calendar 2027-01-04 → 2028-01-02 · sha1 `def`',
    );
    expect(http.calls).toHaveLength('operator_onestop_id' in input ? 2 : 1);
  });

  it('includes both records in resource JSON with one request', async () => {
    const record = await feedResource.handler(
      { onestop_id: 'f-link' },
      createMockContext({ errors: feedResource.errors }),
    );
    expect(feedResource.output!.parse(record)).toMatchObject(versions);
    expect(http.calls).toHaveLength(1);
    expect(new URL(http.calls[0]!.request.url).searchParams.has('feed_versions.limit')).toBe(false);
  });
});
