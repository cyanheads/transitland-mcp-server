/**
 * @fileoverview Exercises real HTTP classification, sparse output and input normalization.
 * @module tests/integration/upstream-contract.int.test
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findFeedsTool } from '@/mcp-server/tools/definitions/find-feeds.tool.js';
import { findOperatorsTool } from '@/mcp-server/tools/definitions/find-operators.tool.js';
import { findRoutesTool } from '@/mcp-server/tools/definitions/find-routes.tool.js';
import { findStopsTool } from '@/mcp-server/tools/definitions/find-stops.tool.js';
import { getDeparturesTool } from '@/mcp-server/tools/definitions/get-departures.tool.js';
import { getOperatorTool } from '@/mcp-server/tools/definitions/get-operator.tool.js';
import { initTransitlandService } from '@/services/transitland/transitland-service.js';

let status = 200;
let body: unknown = {};
let pauseResponse = false;
let onRequest = () => {};
const requests: URL[] = [];
const server = createServer((req, res) => {
  requests.push(new URL(req.url!, 'http://127.0.0.1'));
  onRequest();
  if (pauseResponse) return;
  res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
  res.end(JSON.stringify(body));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('TRANSITLAND_API_KEY', 'integration-test-key');
  vi.stubEnv('TRANSITLAND_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  initTransitlandService({} as never, {} as never);
});
beforeEach(() => {
  status = 200;
  body = {};
  pauseResponse = false;
  onRequest = () => {};
  requests.length = 0;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  vi.unstubAllEnvs();
});
const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');

describe('real upstream tool contracts', () => {
  it.each([1, 2, 3, 101])('keeps bounded feed lookups honest at limit %i', async (limit) => {
    const feeds = Array.from({ length: 101 }, (_, i) => ({ onestop_id: `f-${i}`, spec: 'GTFS' }));
    body = { operators: [{ onestop_id: 'o-test', feeds }], feeds: feeds.slice(1) };
    const result = await runToolContract(findFeedsTool, {
      operator_onestop_id: ' o-test ',
      onestop_id: ' ',
      spec: 'gtfs',
      after: 7,
      limit,
    });
    const checked = Math.min(limit, 100);
    expect(requests).toHaveLength(1 + checked);
    expect(result.structuredContent).toMatchObject({
      totalCount: checked - 1,
      notice: expect.stringMatching(/f-0.*transitland_get_operator.*ignored/),
    });
    expect(result.structuredContent).not.toHaveProperty('cursor');
    expect(textOf(result)).not.toMatch(/publishes no feeds|exhausted/);
    expect(textOf(result)).toContain('transitland_get_operator');
    expect(textOf(result)).toContain('unchecked');
    expect(/raise the limit/i.test(textOf(result))).toBe(limit < 100);
    if (limit > 1) expect(textOf(result)).toContain('f-1');
  });
  it('distinguishes a stale reference from a genuine operator filter miss', async () => {
    body = { operators: [{ onestop_id: 'o-test', feeds: [{ onestop_id: 'f-gone' }] }], feeds: [] };
    const opts = { operator_onestop_id: 'o-test', limit: 1 };
    const stale = await runToolContract(findFeedsTool, opts);
    expect(textOf(stale)).toMatch(/f-gone.*transitland_get_operator/);
    expect(textOf(stale)).not.toMatch(/publishes no feeds|unchecked|raise the limit/i);
    const miss = await runToolContract(findFeedsTool, { ...opts, search: 'none' });
    expect(textOf(miss)).toContain('publishes no feeds matching');
    expect(textOf(miss)).not.toContain('f-gone');
  });
  it('does not describe a cursor as exhausted on a local ID miss', async () => {
    const input = { onestop_id: ' 00 ', after: 12, limit: 101 };
    const operator = await runToolContract(findOperatorsTool, { ...input, adm0_iso: 'US' });
    expect(textOf(operator)).toContain('public operator Onestop ID');
    expect(textOf(operator)).not.toContain('geocode');
    for (const result of [
      operator,
      await runToolContract(findRoutesTool, input),
      await runToolContract(findStopsTool, input),
      await runToolContract(findFeedsTool, input),
      await runToolContract(findFeedsTool, { ...input, onestop_id: 'f-a,f-b' }),
    ]) {
      expect(result.structuredContent).toMatchObject({
        totalCount: 0,
        notice: expect.stringContaining('101'),
      });
      expect(textOf(result)).not.toContain('exhausted');
      expect(textOf(result)).toContain('ignored');
    }
    expect(requests).toHaveLength(0);
  });
  it.each([
    [' ', ' ', 86399, true],
    [' ', ' ', 86400, false],
    ['2026-12-28', '25:00:00', 86399, true],
    ['2026-12-28', '25:00:00', 86400, false],
    ['2026-12-28', ' ', 60, false],
  ] as const)(
    'only suggests a wider window when possible (%s %s %i)',
    async (service_date, start_time, next_seconds, widen) => {
      body = { stops: [{ onestop_id: 's-test', departures: [] }] };
      const result = await runToolContract(getDeparturesTool, {
        stop_key: 's-test',
        service_date,
        start_time,
        next_seconds,
        use_service_window: true,
      });
      expect(result.structuredContent).toMatchObject({
        departures: [],
        notice: expect.stringMatching(/service_date|start_time/),
      });
      expect(/widen/i.test(textOf(result))).toBe(widen);
      expect(textOf(result)).not.toContain('use_service_window=true');
    },
  );
  it('rejects blank filters, keys and malformed padded values before I/O', async () => {
    const cases = [
      [
        await runToolContract(findOperatorsTool, { adm0_name: ' ', adm1_name: '\t', search: '  ' }),
        'no_filter',
      ],
      [
        await runToolContract(findFeedsTool, {
          spec: ' ',
          onestop_id: ' ',
          operator_onestop_id: ' ',
        }),
        'no_filter',
      ],
      [
        await runToolContract(findRoutesTool, {
          onestop_id: ' ',
          search: ' ',
          operator_onestop_id: ' ',
        }),
        'no_filter',
      ],
      [
        await runToolContract(findStopsTool, { served_by_onestop_ids: ' , ', search: ' ' }),
        'no_filter',
      ],
      [await runToolContract(findStopsTool, { search: ' ', lat: 0 }), 'incomplete_point'],
      [await runToolContract(findFeedsTool, { spec: ' GTFS___RT ' }), 'invalid_arguments'],
      [await runToolContract(getOperatorTool, { operator_key: ' ' }), 'invalid_arguments'],
      [await runToolContract(getOperatorTool, { operator_key: ' 42 ' }), 'operator_not_found'],
      [await runToolContract(getDeparturesTool, { stop_key: ' ' }), 'invalid_arguments'],
      [
        await runToolContract(getDeparturesTool, { stop_key: 's-a', service_date: ' 2027-02-29 ' }),
        'invalid_arguments',
      ],
      [
        await runToolContract(getDeparturesTool, { stop_key: 's-a', start_time: ' 26:60:00 ' }),
        'invalid_arguments',
      ],
      [
        await runToolContract(getDeparturesTool, {
          stop_key: 's-a',
          service_date: ' ',
          start_time: ' 26:01:00 ',
        }),
        'start_time_requires_service_date',
      ],
    ] as const;
    for (const [result, reason] of cases) {
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason, recovery: { hint: expect.any(String) } } },
      });
      expect(textOf(result)).toContain(reason);
    }
    expect(requests).toHaveLength(0);
  });
  it('trims place and route filters, preserving internal spaces and numeric zero', async () => {
    body = { operators: [{ onestop_id: 'o-a~b' }], routes: [{ onestop_id: 'r-red' }] };
    const operator = await runToolContract(findOperatorsTool, {
      adm0_name: ' United States of America ',
      adm1_name: ' Washington ',
      search: ' Sound Transit ',
    });
    expect(operator.structuredContent).toMatchObject({ operators: [{ onestopId: 'o-a~b' }] });
    expect(textOf(operator)).toContain('`o-a~b`');
    expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
      adm0_name: 'United States of America',
      adm1_name: 'Washington',
      search: 'Sound Transit',
    });
    const routes = await runToolContract(findRoutesTool, {
      onestop_id: ' ',
      operator_onestop_id: ' o-a~b ',
      search: ' Red Line ',
      route_type: 0,
    });
    expect(routes.structuredContent).toMatchObject({ routes: [{ onestopId: 'r-red' }] });
    expect(textOf(routes)).toContain('`r-red`');
    expect(Object.fromEntries(requests[1]!.searchParams)).toMatchObject({
      operator_onestop_id: 'o-a~b',
      search: 'Red Line',
      route_type: '0',
    });
    expect(requests[1]!.searchParams.has('onestop_id')).toBe(false);
  });
  it('keeps operator membership, feed spec aliases and false filters with blank IDs', async () => {
    const feed = { onestop_id: 'f-a~b', spec: 'GTFS_RT' };
    body = { operators: [{ onestop_id: 'o-test', feeds: [feed] }], feeds: [feed] };
    const result = await runToolContract(findFeedsTool, {
      operator_onestop_id: ' o-test ',
      onestop_id: ' ',
      search: ' ',
      fetch_error: false,
      spec: ' GTFS_RT ',
      after: 12,
    });
    expect(result.structuredContent).toMatchObject({ feeds: [{ onestopId: 'f-a~b' }] });
    expect(textOf(result)).toContain('after value was ignored');
    expect(requests.map((url) => url.pathname)).toEqual(['/operators/o-test', '/feeds']);
    expect(Object.fromEntries(requests[1]!.searchParams)).toMatchObject({
      onestop_id: 'f-a~b',
      fetch_error: 'false',
      spec: 'gtfs-rt',
    });
    expect(requests[1]!.searchParams.has('search')).toBe(false);
  });
  it('keeps invalid exact feed IDs scoped instead of broadening the query', async () => {
    for (const onestop_id of [' 0 ', ' f-bart, f-bus ']) {
      const result = await runToolContract(findFeedsTool, { onestop_id, search: 'bart' });
      expect(result.structuredContent).toMatchObject({ feeds: [], totalCount: 0 });
      expect(textOf(result)).toContain('No feeds on this page.');
    }
    expect(requests).toHaveLength(0);
  });
  it('omits blank date and time fields on a padded stop lookup', async () => {
    body = { stops: [{ onestop_id: 's-test' }] };
    const result = await runToolContract(getDeparturesTool, {
      stop_key: ' s-test ',
      service_date: '\n ',
      start_time: ' ',
    });
    expect(result.structuredContent).toMatchObject({ stop: { onestopId: 's-test' } });
    expect(textOf(result)).toContain('in the next 3600s');
    expect(requests[0]?.pathname).toBe('/stops/s-test/departures');
    expect(requests[0]?.searchParams.get('next')).toBe('3600');
    expect(requests[0]?.searchParams.has('service_date')).toBe(false);
    expect(requests[0]?.searchParams.has('start_time')).toBe(false);
  });
  it('drops an empty feed ID before the direct exact-match guard', async () => {
    body = { feeds: [{ onestop_id: 'f-bart' }] };
    const result = await runToolContract(findFeedsTool, { search: 'bart', onestop_id: '' });
    expect(result.structuredContent).toMatchObject({ feeds: [{ onestopId: 'f-bart' }] });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.searchParams.has('onestop_id')).toBe(false);
  });
  it('keeps GTFS whitespace on otherwise unpadded queries', async () => {
    body = {
      stops: [{ stop_id: ' A ', departures: [{ trip: { trip_id: ' T ' } }] }],
      operators: [{ onestop_id: 'o-test', agencies: [{ agency_id: ' B ' }] }],
    };
    const stops = await runToolContract(findStopsTool, { search: 'test' });
    const dep = await runToolContract(getDeparturesTool, { stop_key: 's-test' });
    const operator = await runToolContract(getOperatorTool, { operator_key: 'o-test' });
    expect.soft(stops.structuredContent).toMatchObject({ stops: [{ stopId: ' A ' }] });
    expect.soft(dep.structuredContent).toMatchObject({
      departures: [{ platform: { stopId: ' A ' }, tripId: ' T ' }],
    });
    expect(operator.structuredContent).toMatchObject({ agencies: [{ agencyId: ' B ' }] });
  });
  it('omits blank exact and operator filters before selecting a feed page', async () => {
    body = { feeds: [{ onestop_id: 'f-bart' }], meta: { after: 20 } };
    const result = await runToolContract(findFeedsTool, {
      onestop_id: '',
      operator_onestop_id: ' ',
      spec: ' GTFS ',
      search: ' bart ',
      fetch_error: false,
      after: 12,
      limit: 1,
    });
    expect(result.structuredContent).toMatchObject({
      feeds: [{ onestopId: 'f-bart' }],
      cursor: 20,
      truncated: true,
    });
    expect(textOf(result)).toContain('f-bart');
    expect(textOf(result)).not.toContain('ignored');
    expect(requests.map((url) => url.pathname)).toEqual(['/feeds']);
    expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
      search: 'bart',
      spec: 'gtfs',
      fetch_error: 'false',
      after: '12',
    });
    expect(requests[0]!.searchParams.has('onestop_id')).toBe(false);
  });
  it('renders literal feed identifiers including hashes and licenses', async () => {
    body = {
      feeds: [
        {
          onestop_id: 'f-sf~bay~area~rg',
          spec: 'GTFS',
          license: { spdx_identifier: 'CC-BY-4.0' },
          feed_state: { feed_version: { id: 123 } },
          feed_versions: [{ id: 123, sha1: 'ab12' }],
        },
      ],
    };
    const result = await runToolContract(findFeedsTool, { search: 'bay' });
    expect(result.structuredContent).toMatchObject({
      feeds: [
        {
          onestopId: 'f-sf~bay~area~rg',
          license: { spdxIdentifier: 'CC-BY-4.0' },
          latestFetch: { sha1: 'ab12' },
        },
      ],
    });
    expect(textOf(result)).toContain('**Feed:** `f-sf~bay~area~rg` — GTFS');
    expect(textOf(result)).toContain('SPDX `CC-BY-4.0`');
    expect(textOf(result)).toContain('sha1 `ab12`');
  });
  it('retains opaque stop and trip IDs through a feed-scoped lookup', async () => {
    const stop = {
      onestop_id: 's-a~b',
      stop_id: ' x:\\~y/z ',
      feed_version: { feed: { onestop_id: 'f-a~b' } },
    };
    body = { stops: [stop] };
    const page = await runToolContract(findStopsTool, {
      search: ' ',
      served_by_onestop_ids: ' o-a , ,r-b, ',
      onestop_id: ' 0012 ',
    });
    expect(page.structuredContent).toMatchObject({ stops: [] });
    expect(Object.fromEntries(requests[0]!.searchParams)).toMatchObject({
      id: '12',
      served_by_onestop_ids: 'o-a,r-b',
    });
    expect(requests[0]!.searchParams.has('search')).toBe(false);
    const found = await runToolContract(findStopsTool, { onestop_id: ' s-a~b ' });
    expect(found.structuredContent).toMatchObject({ stops: [{ stopId: ' x:\\~y/z ' }] });
    expect(textOf(found)).toContain('**GTFS stop ID:** `  x:\\~y/z  `');
    expect(textOf(found)).toContain('**Feed:** `f-a~b`');
    body = { stops: [{ ...stop, departures: [{ trip: { trip_id: ' T~1 ' } }] }] };
    const result = await runToolContract(getDeparturesTool, {
      stop_key: ' f-a~b : x:\\~y/z ',
      service_date: ' 2028-02-29 ',
      start_time: ' 25:01:00 ',
    });
    expect(requests[2]?.pathname).toBe('/stops/f-a~b:%20x:%5C~y%2Fz%20/departures');
    expect(Object.fromEntries(requests[2]!.searchParams)).toMatchObject({
      service_date: '2028-02-29',
      start_time: '25:01:00',
      end_time: '26:01:00',
    });
    expect(result.structuredContent).toMatchObject({
      departures: [{ platform: { stopId: ' x:\\~y/z ' }, tripId: ' T~1 ' }],
    });
    expect(textOf(result)).toContain('**Trip:** `  T~1  `');
  });
  it('preserves nonblank agency ID padding and nested IDs', async () => {
    body = {
      operators: [
        {
          onestop_id: 'o-a~b',
          agencies: [{ agency_id: ' A ' }],
          feeds: [{ onestop_id: 'f-a~b' }],
          tags: { wikidata_id: 'Q2', us_ntd_id: '012' },
        },
      ],
    };
    const result = await runToolContract(getOperatorTool, { operator_key: ' o-a~b ' });
    expect(result.structuredContent).toMatchObject({ agencies: [{ agencyId: ' A ' }] });
    expect(requests[0]?.pathname).toBe('/operators/o-a~b');
    expect(textOf(result)).toContain('(`  A  `)');
    expect(textOf(result)).toContain('Wikidata `Q2` · NTD `012`');
    expect(textOf(result)).toContain('`f-a~b`');
  });
  it('keeps feed-local key punctuation and trailing spaces on the wire', async () => {
    body = { stops: [{ onestop_id: 's-a~b' }] };
    const result = await runToolContract(getDeparturesTool, { stop_key: 'f-a~b: x:\\~y/z ' });
    expect(requests[0]?.pathname).toBe('/stops/f-a~b:%20x:%5C~y%2Fz%20/departures');
    expect(result.structuredContent).toMatchObject({ stop: { onestopId: 's-a~b' } });
    expect(textOf(result)).toContain('No departures');
  });
  it('preserves caller cancellation without continuing the request or retry loop', async () => {
    pauseResponse = true;
    const started = Promise.withResolvers<void>();
    onRequest = () => started.resolve();
    const controller = new AbortController();
    const pending = runToolContract(
      findStopsTool,
      { search: 'test' },
      { context: { signal: controller.signal } },
    );
    await started.promise;
    controller.abort();
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
    expect(textOf(result)).toContain('was aborted');
    expect(requests).toHaveLength(1);
  });
  it('normalizes uppercase specs while resolving an operator feed set', async () => {
    body = {
      operators: [
        {
          onestop_id: 'o-test',
          feeds: [
            { onestop_id: 'f-static', spec: 'GTFS' },
            { onestop_id: 'f-rt', spec: 'GTFS_RT' },
          ],
        },
      ],
      feeds: [{ onestop_id: 'f-rt', spec: 'GTFS_RT' }],
    };
    const result = await runToolContract(findFeedsTool, {
      operator_onestop_id: 'o-test',
      spec: 'GTFS_RT',
    });
    expect(result.structuredContent).toMatchObject({
      feeds: [{ onestopId: 'f-rt', spec: 'GTFS_RT' }],
    });
    expect(textOf(result)).toContain('`f-rt` — GTFS_RT');
    expect(requests.map((r) => r.pathname)).toEqual(['/operators/o-test', '/feeds/f-rt']);
  });
  it('retains the missing-key and unauthorized classifications through real fetch', async () => {
    status = 401;
    const unauthorized = await runToolContract(findStopsTool, { search: 'test' });
    expect(unauthorized.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.Unauthorized },
    });
    expect(textOf(unauthorized)).toContain('TRANSITLAND_API_KEY');
    expect(requests).toHaveLength(1);
    requests.length = 0;
    status = 404;
    const missing = await runToolContract(getOperatorTool, { operator_key: 'o-missing' });
    expect(missing.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.NotFound, data: { reason: 'operator_not_found' } },
    });
    expect(textOf(missing)).toContain('No operator found for "o-missing"');
    expect(requests).toHaveLength(1);
  });
  it('preserves unknown stop coordinates and true zero on both surfaces', async () => {
    body = {
      stops: [
        { onestop_id: 's-missing', geometry: null },
        { onestop_id: 's-zero', geometry: { coordinates: [0, 0] } },
      ],
    };
    const result = await runToolContract(findStopsTool, { search: 'test' });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      stops: [
        { lat: null, lon: null },
        { lat: 0, lon: 0 },
      ],
    });
    expect(textOf(result)).toContain('Coordinates:** unknown, unknown');
    expect(textOf(result)).toContain('Coordinates:** 0, 0');
  });
  it('renders missing and extended route modes on both surfaces', async () => {
    body = { routes: [{ onestop_id: 'r-missing' }, { onestop_id: 'r-coach', route_type: 209 }] };
    const result = await runToolContract(findRoutesTool, { search: 'test' });
    expect(result.structuredContent).toMatchObject({
      routes: [
        { routeType: null, mode: 'unknown' },
        { routeType: 209, mode: 'coach' },
      ],
    });
    expect(textOf(result)).toContain('unknown (route_type unknown)');
    expect(textOf(result)).toContain('coach (route_type 209)');
  });
  it('renders missing and extended modes inside departure records', async () => {
    body = {
      stops: [
        { onestop_id: 's-test', departures: [{}, { trip: { route: { route_type: 1000 } } }] },
      ],
    };
    const result = await runToolContract(getDeparturesTool, { stop_key: 's-test' });
    expect(result.structuredContent).toMatchObject({
      departures: [{ route: { mode: 'unknown' } }, { route: { mode: 'water transport' } }],
    });
    expect(textOf(result)).toContain('· unknown ·');
    expect(textOf(result)).toContain('· water transport ·');
  });
  it('merges all departure roots and identifies nested source records', async () => {
    const feed_version = { feed: { onestop_id: 'f-test' } };
    body = {
      stops: [
        { onestop_id: 's-test', feed_version, departures: [{}] },
        {
          onestop_id: 's-test',
          children: [
            {
              children: [
                {
                  id: 42,
                  onestop_id: 's-platform',
                  stop_id: '123/4',
                  departures: [{ departure: { scheduled_utc: '2026-11-14T07:59:00Z' } }],
                  alerts: [{ header_text: [{ text: 'Board elsewhere' }] }],
                },
              ],
            },
          ],
        },
      ],
    };
    const result = await runToolContract(getDeparturesTool, { stop_key: 's-test' });
    expect(result.structuredContent).toMatchObject({
      alerts: [{ header: 'Board elsewhere' }],
      departures: [
        {
          platform: {
            onestopId: 's-platform',
            stopId: '123/4',
            internalStopId: 42,
            feedOnestopId: null,
          },
        },
        { platform: { onestopId: 's-test', feedOnestopId: 'f-test' } },
      ],
    });
    expect(textOf(result)).toContain('Board elsewhere');
    expect(textOf(result)).toContain('123/4');
    expect(textOf(result)).toContain('f-test');
    expect(textOf(result)).toContain('**Internal stop ID:** `42`');
  });
  it('preserves the feed-scoped key separator while encoding the stop ID', async () => {
    body = { stops: [{}] };
    await runToolContract(getDeparturesTool, { stop_key: 'f-test:agency:123/4' });
    expect(requests[0]?.pathname).toBe('/stops/f-test:agency:123%2F4/departures');
  });
  it('exposes feed-local stop IDs separately from public codes', async () => {
    body = { stops: [{ stop_id: 'raw-id', stop_code: 'public-code' }] };
    const result = await runToolContract(findStopsTool, { search: 'test' });
    expect(result.structuredContent).toMatchObject({
      stops: [{ stopId: 'raw-id', code: 'public-code' }],
    });
    expect(textOf(result)).toContain('raw-id');
    expect(textOf(result)).toContain('public-code');
  });
  it('warns when a descendant has 100 children, even with no departures', async () => {
    body = {
      stops: [
        {
          children: [
            {
              children: Array.from({ length: 100 }, () => ({
                location_type: 3,
              })),
            },
          ],
        },
      ],
    };
    const result = await runToolContract(getDeparturesTool, { stop_key: 's-test' });
    const warning = 'Transitland returns at most 100 child stops';
    expect(result.structuredContent).toMatchObject({
      departures: [],
      notice: expect.stringContaining(warning),
    });
    expect(result.structuredContent).not.toHaveProperty('truncated');
    expect(textOf(result)).toContain(warning);
    expect(textOf(result)).toContain('No departures');
  });
  it.each([3, 100])('distinguishes exact and truncated windows at limit %i', async (limit) => {
    const stops = [{ children: [{ departures: Array.from({ length: limit }, () => ({})) }] }];
    body = { stops };
    const exact = await runToolContract(getDeparturesTool, { stop_key: 's-test', limit });
    expect(exact.structuredContent).not.toHaveProperty('truncated');
    expect(requests[0]?.searchParams.get('limit')).toBe(String(limit + 1));
    expect(textOf(exact)).not.toContain('**truncated:** true');
    stops[0]!.children[0]!.departures.push({});
    const capped = await runToolContract(getDeparturesTool, { stop_key: 's-test', limit });
    const guidance = limit === 100 ? 'Narrow the departure window' : 'Raise limit up to 100';
    expect(capped.structuredContent).toMatchObject({
      truncated: true,
      shown: limit,
      cap: limit,
      notice: expect.stringContaining(guidance),
    });
    expect(textOf(capped)).toContain(guidance);
    expect(textOf(capped)).toContain('**truncated:** true');
  });
  it.each(['GTFS', 'GTFS_RT', 'gtfs_rt', 'GtFs-Rt', 'GBFS', 'MDS', 'gtfs', 'gtfs-rt'])(
    'normalizes %s before upstream work',
    async (spec) => {
      body = { feeds: [{ onestop_id: 'f-test', spec: spec.toUpperCase().replace('-', '_') }] };
      const result = await runToolContract(findFeedsTool, { spec });
      expect(result.isError).not.toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.searchParams.get('spec')).toBe(spec.toLowerCase().replace('_', '-'));
      expect(textOf(result)).toContain('f-test');
    },
  );
  it('advertises accepted spec forms without excluding uppercase input', () => {
    const schema = z.toJSONSchema(findFeedsTool.input, { io: 'input' });
    expect(schema.properties?.spec).toMatchObject({ type: 'string' });
    expect(schema.properties?.spec).not.toHaveProperty('enum');
  });
  it('rejects unknown specs before fetching', async () => {
    const result = await runToolContract(findFeedsTool, { spec: 'GTFS___RT' });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });
    expect(requests).toHaveLength(0);
  });
  const calls = [
    { tool: findStopsTool, run: () => runToolContract(findStopsTool, { search: 'test' }) },
    { tool: findRoutesTool, run: () => runToolContract(findRoutesTool, { search: 'test' }) },
    { tool: findOperatorsTool, run: () => runToolContract(findOperatorsTool, { search: 'test' }) },
    { tool: findFeedsTool, run: () => runToolContract(findFeedsTool, { search: 'test' }) },
    {
      tool: getOperatorTool,
      run: () => runToolContract(getOperatorTool, { operator_key: 'o-test' }),
    },
    {
      tool: getDeparturesTool,
      run: () => runToolContract(getDeparturesTool, { stop_key: 's-test' }),
    },
  ];
  it.each(calls)(
    'rejects a malformed collection without retry or an invented miss ($tool.name)',
    async ({ run }) => {
      for (const invalid of [
        null,
        { other: [] },
        { feeds: null, stops: {}, operators: 'x', routes: 1 },
        { feeds: [null], stops: [0], operators: [[]], routes: ['bad'] },
        { meta: { after: 'next' }, feeds: [], routes: [], operators: [], stops: [] },
      ]) {
        body = invalid;
        const result = await run();
        expect(result.structuredContent).toMatchObject({
          error: { code: JsonRpcErrorCode.SerializationError },
        });
        expect(textOf(result)).toContain('Transitland');
        expect(result.structuredContent).not.toHaveProperty('totalCount');
      }
      expect(requests).toHaveLength(5);
    },
  );
  it.each(calls)(
    'carries rate-limit recovery after real fetch retries ($tool.name)',
    async ({ tool, run }) => {
      status = 429;
      body = { error: 'too many requests' };
      const realSetTimeout = globalThis.setTimeout;
      const clock = vi
        .spyOn(globalThis, 'setTimeout')
        .mockImplementation((callback, delay, ...args) =>
          realSetTimeout(
            callback,
            delay !== undefined && delay >= 1000 && delay < 8000 ? 0 : delay,
            ...args,
          ),
        );
      let result: Awaited<ReturnType<typeof runToolContract>>;
      try {
        result = await run();
      } finally {
        clock.mockRestore();
      }
      const contract = tool.errors!.find((e) => e.reason === 'rate_limited')!;
      expect(requests).toHaveLength(4);
      expect(contract.code).toBe(JsonRpcErrorCode.RateLimited);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.RateLimited,
          data: {
            reason: 'rate_limited',
            retryable: true,
            retryAttempts: 4,
            recovery: { hint: contract.recovery },
          },
        },
      });
      expect(textOf(result)).toContain(contract.recovery);
      expect(textOf(result)).toContain('reason rate_limited');
      expect(JSON.stringify(result)).not.toContain('integration-test-key');
    },
  );
});
