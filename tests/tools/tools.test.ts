/**
 * @fileoverview Handler-level tests for all six Transitland tools. The service is
 * mocked so each test drives handler logic — guards, enrichment, the headline promised
 * outcome, and format() completeness — without the network. Each tool has at least one
 * test exercising its actual promised result, plus its guard/error paths.
 * @module tests/tools/tools.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bboxSchema, normalizeBbox } from '@/mcp-server/shared/bbox-schema.js';
import { formatId } from '@/mcp-server/shared/format-value.js';
import { gtfsId } from '@/services/transitland/gtfs-values.js';

const service = {
  listOperators: vi.fn(),
  getOperator: vi.fn(),
  listFeeds: vi.fn(),
  listFeedsForOperator: vi.fn(),
  listRoutes: vi.fn(),
  listStops: vi.fn(),
  getDepartures: vi.fn(),
};

vi.mock('@/services/transitland/transitland-service.js', () => ({
  getTransitlandService: () => service,
}));

const { findOperatorsTool } = await import('@/mcp-server/tools/definitions/find-operators.tool.js');
const { getOperatorTool } = await import('@/mcp-server/tools/definitions/get-operator.tool.js');
const { findFeedsTool } = await import('@/mcp-server/tools/definitions/find-feeds.tool.js');
const { findRoutesTool } = await import('@/mcp-server/tools/definitions/find-routes.tool.js');
const { findStopsTool } = await import('@/mcp-server/tools/definitions/find-stops.tool.js');
const { getDeparturesTool } = await import('@/mcp-server/tools/definitions/get-departures.tool.js');

beforeEach(() => {
  for (const fn of Object.values(service)) fn.mockReset();
});

describe('literal identifiers', () => {
  it.each([
    [null, 'Not available'],
    ['', ''],
    [0, '`0`'],
    ['a\\~b', '`a\\~b`'],
    ['[x](url)', '`[x](url)`'],
    ['`x``', '``` `x`` ```'],
    [' x ', '`  x  `'],
    ['a\rb\nc', 'a&#13;b\\\nc'],
  ] as const)('renders %j as data', (input, expected) => {
    expect(formatId(input)).toBe(expected);
  });

  it('keeps padding only on present GTFS identifiers', () => {
    expect(gtfsId(' 00:3\\~a ')).toBe(' 00:3\\~a ');
    expect(gtfsId('  ')).toBeNull();
    expect(gtfsId('')).toBeNull();
    expect(gtfsId(undefined)).toBeNull();
  });
});

describe('revised tool contracts', () => {
  it('advertises optional string fields and padded or empty GTFS windows', () => {
    const schema = z.toJSONSchema(getDeparturesTool.input, { io: 'input' });
    expect(schema.required).toEqual(['stop_key']);
    for (const [field, value] of [
      ['service_date', ' 2028-02-29 '],
      ['start_time', ' 25:10:11 '],
    ] as const) {
      const property = schema.properties?.[field];
      expect(property).toMatchObject({ type: 'string', pattern: expect.any(String) });
      if (typeof property !== 'object' || !property.pattern) throw new Error(field);
      const pattern = new RegExp(property.pattern);
      expect(value).toMatch(pattern);
      expect(' ').toMatch(pattern);
      expect('bogus').not.toMatch(pattern);
    }
  });

  it.each([
    ['', undefined],
    ['  ', undefined],
    [' -1.2234e2, +47.60, -122.33, 47.62 ', '-1.2234e2,+47.60,-122.33,47.62'],
    ['-180,-90,+180,+90', '-180,-90,+180,+90'],
    ['-.5,0,.5,0.', '-.5,0,.5,0.'],
  ])('accepts bbox %j', (input, expected) => {
    expect(normalizeBbox(bboxSchema.parse(input))).toBe(expected);
  });

  it.each([
    'not-a-bbox',
    '1,2,3',
    '1,2,3,4,5',
    '1,,2,3',
    '0x01,2,3,4',
    '47.60,-122.34,47.62,-122.33',
    '1,0,0,1',
    '0,1,1,0',
    '-1e309,0,1,1',
    '0,0,181,1',
    '0,0,1,91',
    'NaN,0,1,1',
  ])('rejects bbox %j with coordinate order guidance', (input) => {
    expect(bboxSchema.safeParse(input).error?.issues[0]?.message).toContain(
      'minLon,minLat,maxLon,maxLat',
    );
  });

  it('advertises the bbox pattern in JSON Schema', () => {
    expect(z.toJSONSchema(findStopsTool.input, { io: 'input' })).toMatchObject({
      properties: { bbox: { type: 'string', pattern: expect.any(String) } },
    });
  });

  it.each([
    [findOperatorsTool, service.listOperators],
    [findRoutesTool, service.listRoutes],
    [findStopsTool, service.listStops],
  ] as const)(
    '$name validates bbox before querying and retains point intersection',
    async (tool, list) => {
      const invalid = await runToolContract(tool, { bbox: 'not-a-bbox' });
      expect(invalid.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
      });
      expect(list).not.toHaveBeenCalled();

      list.mockResolvedValueOnce({ items: [] });
      const bbox = '-1.2234e2,47.6,-122.33,47.62';
      const valid = await runToolContract(tool, { bbox, lat: 40.75, lon: -73.98 });
      expect(valid.structuredContent).toMatchObject({ totalCount: 0 });
      expect(list).toHaveBeenCalledWith(
        expect.objectContaining({ bbox, lat: 40.75, lon: -73.98 }),
        expect.anything(),
      );
    },
  );

  it('permits exact feed lookup alone', async () => {
    service.listFeeds.mockResolvedValueOnce({ items: [] });
    const result = await runToolContract(findFeedsTool, { onestop_id: 'f-c29-communitytransit' });
    expect(result.structuredContent).toMatchObject({ feeds: [], totalCount: 0 });
    expect(service.listFeeds).toHaveBeenCalledWith(
      expect.objectContaining({
        onestop_id: 'f-c29-communitytransit',
      }),
      expect.anything(),
    );
  });

  it('passes every operator feed filter and composes its single-page notice', async () => {
    service.listFeedsForOperator.mockResolvedValueOnce({
      items: [],
      notices: ['Feed reference missing.'],
    });
    const result = await runToolContract(findFeedsTool, {
      operator_onestop_id: 'o-test',
      onestop_id: 'f-test',
      spec: 'gtfs',
      search: 'Test',
      fetch_error: false,
      limit: 101,
      after: 42,
    });
    expect(service.listFeedsForOperator).toHaveBeenCalledWith(
      'o-test',
      expect.anything(),
      expect.objectContaining({
        onestop_id: 'f-test',
        spec: 'gtfs',
        search: 'Test',
        fetch_error: false,
        limit: 100,
      }),
    );
    expect(result.structuredContent).toMatchObject({
      feeds: [],
      notice: expect.stringMatching(/Feed reference missing.*101.*after.*ignored/i),
    });
    expect(result.structuredContent).not.toHaveProperty('cursor');
  });

  it('retains parent resolution notices on an exhausted page', async () => {
    service.listStops.mockResolvedValueOnce({ items: [], notices: ['Parent lookup unavailable.'] });
    const result = await runToolContract(findStopsTool, { search: 'Test', after: 42, limit: 101 });
    expect(result.structuredContent).toMatchObject({
      stops: [],
      notice: expect.stringMatching(/Parent lookup unavailable.*101.*exhausted/i),
    });
    const content = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(content).toContain('No stops on this page.');
    expect(content).not.toContain('openstreetmap');
  });

  it('uses the numeric-operator notice without suggesting geocoding', async () => {
    service.listOperators.mockResolvedValueOnce({
      items: [],
      notices: ['Use an operator Onestop ID.'],
    });
    const result = await runToolContract(findOperatorsTool, { onestop_id: '14490042' });
    expect(result.structuredContent).toMatchObject({
      operators: [],
      notice: 'Use an operator Onestop ID.',
    });
    expect(service.listOperators).toHaveBeenCalledWith(
      expect.objectContaining({
        onestop_id: '14490042',
      }),
      expect.anything(),
    );
  });

  it('rejects impossible dates and a start time without a service date before I/O', async () => {
    const impossible = await runToolContract(getDeparturesTool, {
      stop_key: 's-test',
      service_date: '2026-02-30',
    });
    expect(impossible.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams, data: { reason: 'invalid_arguments' } },
    });
    const noDate = await runToolContract(getDeparturesTool, {
      stop_key: 's-test',
      start_time: '23:00:00',
    });
    expect(noDate.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'start_time_requires_service_date',
          recovery: { hint: expect.stringContaining('service_date') },
        },
      },
    });
    expect(service.getDepartures).not.toHaveBeenCalled();
  });

  it('sends an explicit-date window across midnight without next', async () => {
    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: {
        stop: { onestopId: 's-test', name: null, timezone: null },
        departures: [],
        realtimeAvailable: false,
        alerts: [],
      },
    });
    const result = await runToolContract(getDeparturesTool, {
      stop_key: 's-test',
      service_date: '2028-02-29',
      start_time: '23:00:00',
      next_seconds: 10800,
      use_service_window: true,
    });
    expect(service.getDepartures.mock.calls[0]?.[1]).toEqual({
      service_date: '2028-02-29',
      start_time: '23:00:00',
      end_time: '26:00:00',
      limit: 20,
      use_service_window: true,
    });
    expect(result.structuredContent).toMatchObject({
      alerts: [],
      notice: expect.stringContaining('2028-02-29'),
    });
  });

  it.each([
    { service_date: '', expected: { next: 3600 } },
    { service_date: '2026-11-14', expected: { service_date: '2026-11-14' } },
  ])('selects query mode for service_date=$service_date', async ({ service_date, expected }) => {
    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: {
        stop: { onestopId: 's-test', name: null, timezone: null },
        departures: [],
        realtimeAvailable: false,
        alerts: [],
      },
    });
    const result = await runToolContract(getDeparturesTool, { stop_key: 's-test', service_date });
    expect(service.getDepartures.mock.calls[0]?.[1]).toEqual({
      ...expected,
      limit: 20,
      use_service_window: false,
    });
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining(service_date || 'in the next 3600s'),
    });
  });
});

// ---------------------------------------------------------------------------
// find_operators
// ---------------------------------------------------------------------------

describe('transitland_find_operators', () => {
  const sampleOperator = {
    onestopId: 'o-9q9-bart',
    name: 'Bay Area Rapid Transit',
    shortName: 'BART',
    website: null,
    places: [{ country: 'United States of America', region: 'California', city: 'Oakland' }],
    feeds: [{ onestopId: 'f-9q9-bart', spec: 'GTFS', name: null }],
    wikidataId: 'Q610120',
  };

  it('resolves operators for a place near coordinates (headline outcome)', async () => {
    service.listOperators.mockResolvedValueOnce({ items: [sampleOperator], after: 999 });
    const ctx = createMockContext({ errors: findOperatorsTool.errors });
    const input = findOperatorsTool.input.parse({ lat: 37.8, lon: -122.27, radius: 2000 });
    const result = await findOperatorsTool.handler(input, ctx);

    expect(result.operators[0]!.onestopId).toBe('o-9q9-bart');
    const enrich = getEnrichment(ctx);
    expect(enrich.totalCount).toBe(1);
    expect(enrich.cursor).toBe(999);

    // The service received lat/lon/radius.
    expect(service.listOperators).toHaveBeenCalledWith(
      expect.objectContaining({ lat: 37.8, lon: -122.27, radius: 2000 }),
      ctx,
    );
  });

  it('throws no_filter when no filter is supplied', async () => {
    const ctx = createMockContext({ errors: findOperatorsTool.errors });
    const input = findOperatorsTool.input.parse({});
    await expect(findOperatorsTool.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'no_filter' },
    });
    expect(service.listOperators).not.toHaveBeenCalled();
  });

  it('throws incomplete_point when lat is given without lon', async () => {
    const ctx = createMockContext({ errors: findOperatorsTool.errors });
    const input = findOperatorsTool.input.parse({ lat: 37.8 });
    await expect(findOperatorsTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'incomplete_point' },
    });
  });

  it('emits a geocode-first notice on an empty result', async () => {
    service.listOperators.mockResolvedValueOnce({ items: [] });
    const ctx = createMockContext({ errors: findOperatorsTool.errors });
    const input = findOperatorsTool.input.parse({ search: 'nowhere' });
    await findOperatorsTool.handler(input, ctx);
    expect(String(getEnrichment(ctx).notice)).toMatch(/openstreetmap_search_places/);
  });

  it('format renders the onestop ID and feed name', () => {
    const blocks = findOperatorsTool.format!({
      operators: [
        {
          ...sampleOperator,
          feeds: [{ onestopId: 'f-9q9-bart', spec: 'GTFS', name: 'BART Static' }],
        },
      ],
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('`o-9q9-bart`');
    expect(text).toContain('`f-9q9-bart`');
    expect(text).toContain('`Q610120`');
    expect(text).toContain('BART Static');
  });
});

// ---------------------------------------------------------------------------
// get_operator
// ---------------------------------------------------------------------------

describe('transitland_get_operator', () => {
  it('returns the full operator record by key (headline outcome)', async () => {
    service.getOperator.mockResolvedValueOnce({
      onestopId: 'o-9q9-bart',
      name: 'Bay Area Rapid Transit',
      shortName: 'BART',
      website: null,
      agencies: [{ agencyId: 'BA', agencyName: 'BART', places: [] }],
      feeds: [{ onestopId: 'f-9q9-bart', spec: 'GTFS', name: null }],
      tags: { wikidataId: 'Q610120', usNtdId: '90003', twitter: 'sfbart' },
    });
    const ctx = createMockContext({ errors: getOperatorTool.errors });
    const input = getOperatorTool.input.parse({ operator_key: 'o-9q9-bart' });
    const result = await getOperatorTool.handler(input, ctx);
    expect(result.onestopId).toBe('o-9q9-bart');
    expect(result.tags.wikidataId).toBe('Q610120');
    // The not-found reason is threaded to the service so data.reason stays stable.
    expect(service.getOperator).toHaveBeenCalledWith('o-9q9-bart', ctx, {
      reason: 'operator_not_found',
    });
  });

  it('bubbles a NotFound from the service', async () => {
    const { notFound } = await import('@cyanheads/mcp-ts-core/errors');
    service.getOperator.mockRejectedValueOnce(notFound('No operator found for "o-nope".'));
    const ctx = createMockContext({ errors: getOperatorTool.errors });
    const input = getOperatorTool.input.parse({ operator_key: 'o-nope' });
    await expect(getOperatorTool.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
    });
  });

  it('format renders agencies and feeds', () => {
    const blocks = getOperatorTool.format!({
      onestopId: 'o-9q9-bart',
      name: 'BART',
      shortName: 'BART',
      website: 'https://bart.gov',
      agencies: [{ agencyId: 'BA', agencyName: 'BART', places: [] }],
      feeds: [{ onestopId: 'f-9q9-bart', spec: 'GTFS', name: null }],
      tags: { wikidataId: null, usNtdId: null, twitter: null },
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('f-9q9-bart');
    expect(text).toContain('BA');
  });

  it('formats nested agency places and named feed references', () => {
    const blocks = getOperatorTool.format!({
      onestopId: 'o-test',
      name: 'Test',
      shortName: null,
      website: null,
      agencies: [
        {
          agencyId: 'a',
          agencyName: 'Agency',
          places: [{ city: 'Seattle', region: 'Washington', country: 'US' }],
        },
      ],
      feeds: [{ onestopId: 'f-test', spec: 'GTFS', name: 'Named feed' }],
      tags: { wikidataId: null, usNtdId: '123', twitter: 'handle' },
    });
    const text = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
    expect(text).toContain('Seattle, Washington, US');
    expect(text).toContain('Named feed');
    expect(text).toContain('NTD `123` · Twitter handle');
  });
});

// ---------------------------------------------------------------------------
// find_feeds
// ---------------------------------------------------------------------------

describe('transitland_find_feeds', () => {
  const sparseFeed = {
    onestopId: 'f-9q9-bart',
    spec: 'GTFS',
    name: null,
    fetchUrl: 'http://bart.gov/gtfs.zip',
    realtimeUrls: { tripUpdates: null, vehiclePositions: null, alerts: null },
    license: {
      spdxIdentifier: null,
      url: 'http://bart.gov/license',
      redistributionAllowed: 'unknown' as const,
      commercialUseAllowed: 'unknown' as const,
      createDerivedProduct: 'unknown' as const,
      useWithoutAttribution: 'yes' as const,
      shareAlikeOptional: 'unknown' as const,
      attributionInstructions: null,
      attributionText: null,
    },
    latestFetch: {
      fetchedAt: '2026-06-10T23:22:37Z',
      earliestServiceDate: null,
      latestServiceDate: null,
      sha1: null,
    },
    authorizationRequired: false,
  };

  it('routes an operator scope to listFeedsForOperator, not the unfiltered /feeds (headline outcome)', async () => {
    // /feeds has no operator filter; an operator scope must resolve via the operator record.
    service.listFeedsForOperator.mockResolvedValueOnce({ items: [sparseFeed] });
    const ctx = createMockContext({ errors: findFeedsTool.errors });
    const input = findFeedsTool.input.parse({ operator_onestop_id: 'o-9q9-bart' });
    const result = await findFeedsTool.handler(input, ctx);
    expect(result.feeds[0]!.fetchUrl).toBe('http://bart.gov/gtfs.zip');
    expect(result.feeds[0]!.license.redistributionAllowed).toBe('unknown');
    expect(getEnrichment(ctx).totalCount).toBe(1);
    expect(service.listFeedsForOperator).toHaveBeenCalledWith(
      'o-9q9-bart',
      ctx,
      expect.objectContaining({ failReason: { reason: 'operator_not_found' } }),
    );
    expect(service.listFeeds).not.toHaveBeenCalled();
  });

  it('passes the spec filter through to the operator feed resolution', async () => {
    service.listFeedsForOperator.mockResolvedValueOnce({ items: [] });
    const ctx = createMockContext({ errors: findFeedsTool.errors });
    const input = findFeedsTool.input.parse({ operator_onestop_id: 'o-9q9-bart', spec: 'gtfs-rt' });
    await findFeedsTool.handler(input, ctx);
    expect(service.listFeedsForOperator).toHaveBeenCalledWith(
      'o-9q9-bart',
      ctx,
      expect.objectContaining({ spec: 'gtfs-rt' }),
    );
    // The operator-aware empty notice fires, not the generic one.
    expect(String(getEnrichment(ctx).notice)).toMatch(/transitland_get_operator/);
  });

  it('uses the plain /feeds path for a non-operator filter (spec/search/fetch_error)', async () => {
    service.listFeeds.mockResolvedValueOnce({ items: [sparseFeed], after: 1078 });
    const ctx = createMockContext({ errors: findFeedsTool.errors });
    const input = findFeedsTool.input.parse({ spec: 'gtfs-rt', limit: 3 });
    const result = await findFeedsTool.handler(input, ctx);
    expect(result.feeds).toHaveLength(1);
    expect(getEnrichment(ctx).cursor).toBe(1078);
    expect(service.listFeedsForOperator).not.toHaveBeenCalled();
  });

  it('throws no_filter without any filter', async () => {
    const ctx = createMockContext({ errors: findFeedsTool.errors });
    const input = findFeedsTool.input.parse({});
    await expect(findFeedsTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_filter' },
    });
  });

  it('format surfaces unknown license terms honestly (no fabricated permissive values)', () => {
    const blocks = findFeedsTool.format!({ feeds: [sparseFeed] });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('redistribution unknown');
    expect(text).toContain('SPDX unknown');
    expect(text).toContain('http://bart.gov/gtfs.zip');
  });
});

// ---------------------------------------------------------------------------
// find_routes
// ---------------------------------------------------------------------------

describe('transitland_find_routes', () => {
  const route = {
    onestopId: 'r-9q9p-800',
    shortName: '800',
    longName: 'All Nighter',
    description: null,
    routeType: 3,
    mode: 'bus',
    color: 'BC8E2D',
    operator: { onestopId: 'o-9q9-actransit', name: 'AC TRANSIT' },
    feedOnestopId: 'f-sf~bay~area~rg',
  };

  it('finds routes near a point with mode labels (headline outcome)', async () => {
    service.listRoutes.mockResolvedValueOnce({ items: [route] });
    const ctx = createMockContext({ errors: findRoutesTool.errors });
    const input = findRoutesTool.input.parse({ lat: 37.8, lon: -122.27 });
    const result = await findRoutesTool.handler(input, ctx);
    expect(result.routes[0]!.onestopId).toBe('r-9q9p-800');
    expect(result.routes[0]!.mode).toBe('bus');
  });

  it('throws incomplete_point for lon without lat', async () => {
    const ctx = createMockContext({ errors: findRoutesTool.errors });
    const input = findRoutesTool.input.parse({ lon: -122.27 });
    await expect(findRoutesTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'incomplete_point' },
    });
  });

  it('accepts route_type alone as a sufficient filter', async () => {
    service.listRoutes.mockResolvedValueOnce({ items: [] });
    const ctx = createMockContext({ errors: findRoutesTool.errors });
    const input = findRoutesTool.input.parse({ route_type: 1 });
    await findRoutesTool.handler(input, ctx);
    expect(service.listRoutes).toHaveBeenCalled();
  });

  it('format renders the route Onestop ID and mode', () => {
    const blocks = findRoutesTool.format!({ routes: [route] });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('`r-9q9p-800`');
    expect(text).toContain('`o-9q9-actransit`');
    expect(text).toContain('`f-sf~bay~area~rg`');
    expect(text).toContain('bus');
  });
});

// ---------------------------------------------------------------------------
// find_stops
// ---------------------------------------------------------------------------

describe('transitland_find_stops', () => {
  it('accepts search alone and advertises it in recovery guidance', async () => {
    service.listStops.mockResolvedValueOnce({ items: [] });
    const ctx = createMockContext({ errors: findStopsTool.errors });
    await findStopsTool.handler(findStopsTool.input.parse({ search: 'Powell' }), ctx);
    expect(service.listStops).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'Powell' }),
      ctx,
    );
    expect(findStopsTool.description).toContain('or search');
    const guard = findStopsTool.errors!.find((e) => e.reason === 'no_filter')!;
    expect(guard.when).toContain('search');
    expect(guard.recovery).toContain('search');
    expect(String(getEnrichment(ctx).notice)).toContain('Broaden the stop-name search');
  });
  const stop = {
    onestopId: 's-9q8yyw3xjw-powell',
    name: 'Powell',
    code: null,
    platformCode: null,
    stopId: null,
    description: null,
    lat: 37.78459,
    lon: -122.40737,
    locationType: 1,
    locationTypeLabel: 'station',
    wheelchairBoarding: 'unknown' as const,
    timezone: 'America/Los_Angeles',
    parentOnestopId: null,
    place: { country: 'United States of America', region: 'California' },
    feedOnestopId: 'f-sf~bay~area~rg',
  };

  it('finds stops near a point (headline outcome)', async () => {
    service.listStops.mockResolvedValueOnce({ items: [stop] });
    const ctx = createMockContext({ errors: findStopsTool.errors });
    const input = findStopsTool.input.parse({ lat: 37.78, lon: -122.41 });
    const result = await findStopsTool.handler(input, ctx);
    expect(result.stops[0]!.onestopId).toBe('s-9q8yyw3xjw-powell');
    expect(result.stops[0]!.lat).toBeCloseTo(37.78459);
  });

  it('throws no_filter without any filter', async () => {
    const ctx = createMockContext({ errors: findStopsTool.errors });
    const input = findStopsTool.input.parse({});
    await expect(findStopsTool.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'no_filter' },
    });
  });

  it('accepts served_by_onestop_ids alone as a filter', async () => {
    service.listStops.mockResolvedValueOnce({ items: [] });
    const ctx = createMockContext({ errors: findStopsTool.errors });
    const input = findStopsTool.input.parse({ served_by_onestop_ids: 'o-9q9-bart' });
    await findStopsTool.handler(input, ctx);
    expect(service.listStops).toHaveBeenCalled();
  });

  it('format renders the location type integer and label', () => {
    const blocks = findStopsTool.format!({ stops: [stop] });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('`s-9q8yyw3xjw-powell`');
    expect(text).toContain('station (1)');
  });
});

// ---------------------------------------------------------------------------
// get_departures
// ---------------------------------------------------------------------------

describe('transitland_get_departures', () => {
  const rtDeparture = {
    realtime: true,
    scheduleRelationship: 'SCHEDULED',
    scheduledTime: '2026-06-13T16:21:07-04:00',
    estimatedTime: '2026-06-13T17:01:39-04:00',
    delaySeconds: 2432,
    serviceDate: '2026-06-13',
    platform: {
      onestopId: 's-1',
      code: null,
      stopId: null,
      feedOnestopId: null,
      internalStopId: null,
    },
    headsign: '14 ST via 7 AV',
    route: {
      onestopId: 'r-dr72h-m7',
      shortName: 'M7',
      longName: 'Harlem - 14th Street',
      mode: 'bus',
      color: '00AEEF',
    },
    operatorName: 'MTA New York City Transit',
    tripId: 'OF_B6',
    directionId: 1,
    wheelchairAccessible: 'unknown' as const,
  };

  it('returns departures and distinguishes live predictions (headline outcome)', async () => {
    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: {
        stop: { onestopId: 's-1', name: '7 AV', timezone: 'America/New_York' },
        departures: [rtDeparture],
        alerts: [],
        realtimeAvailable: true,
      },
    });
    const ctx = createMockContext({ errors: getDeparturesTool.errors });
    const input = getDeparturesTool.input.parse({ stop_key: 's-1' });
    const result = await getDeparturesTool.handler(input, ctx);
    expect(result.realtimeAvailable).toBe(true);
    expect(result.departures[0]!.realtime).toBe(true);
    expect(result.departures[0]!.delaySeconds).toBe(2432);
    // The look-ahead window is passed as `next`, not `next_seconds`.
    expect(service.getDepartures).toHaveBeenCalledWith(
      's-1',
      expect.objectContaining({ next: 3600 }),
      ctx,
    );
  });

  it('throws stop_not_found when the stop record is absent (HTTP 200 + empty array)', async () => {
    service.getDepartures.mockResolvedValueOnce({ found: false });
    const ctx = createMockContext({ errors: getDeparturesTool.errors });
    const input = getDeparturesTool.input.parse({ stop_key: 's-INVALID-notexist' });
    await expect(getDeparturesTool.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'stop_not_found' },
    });
  });

  it('returns empty departures with a widen-window notice (not an error)', async () => {
    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: {
        stop: { onestopId: 's-1', name: 'Quiet', timezone: 'America/New_York' },
        departures: [],
        alerts: [],
        realtimeAvailable: false,
      },
    });
    const ctx = createMockContext({ errors: getDeparturesTool.errors });
    const input = getDeparturesTool.input.parse({ stop_key: 's-1' });
    const result = await getDeparturesTool.handler(input, ctx);
    expect(result.departures).toEqual([]);
    expect(String(getEnrichment(ctx).notice)).toMatch(/use_service_window|child platform/);
  });

  it('format marks realtime departures and renders the route name', () => {
    const blocks = getDeparturesTool.format!({
      stop: { onestopId: 's-1', name: '7 AV', timezone: 'America/New_York' },
      departures: [rtDeparture],
      alerts: [],
      realtimeAvailable: true,
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
    expect(text).toContain('Yes (live prediction)');
    expect(text).toContain('Harlem - 14th Street');
    expect(text).toContain('r-dr72h-m7');
  });

  it('preserves service dates, platform fields and separately scoped alerts', async () => {
    const stopAlert = {
      header: 'Station access',
      description: 'Use entrance B.\r\nThen go down.\rWait here.\nThe sign reads &#13;.',
      url: 'https://example.com/access',
      effect: 'ACCESSIBILITY_ISSUE',
      cause: null,
      severity: 'WARNING',
      activePeriods: [{ start: '2026-06-13T15:00:00Z', end: null }],
    };
    const tripAlert = {
      ...stopAlert,
      header: 'Trip rerouted',
      description: 'Runs via Pine.',
      url: null,
      effect: 'DETOUR',
      cause: 'CONSTRUCTION',
      activePeriods: [],
    };
    const stop = { onestopId: 's-1', name: '7 AV', timezone: 'America/New_York' };
    const departure = {
      ...rtDeparture,
      serviceDate: '2026-06-12',
      platform: {
        onestopId: 's-platform',
        code: '2',
        stopId: null,
        feedOnestopId: null,
        internalStopId: null,
      },
      alerts: [tripAlert],
    };
    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: { stop, departures: [departure], realtimeAvailable: true, alerts: [stopAlert] },
    });
    const result = await runToolContract(getDeparturesTool, { stop_key: 's-1' });
    expect(result.structuredContent).toMatchObject({
      alerts: [stopAlert],
      departures: [departure],
    });
    const text = result.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n');
    expect(text).toContain('Station access');
    expect(text).toContain(
      'Use entrance B.&#13;\\\nThen go down.&#13;Wait here.\\\nThe sign reads \\&#13;.',
    );
    expect(text).toContain('[https://example.com/access](<https://example.com/access>)');
    expect(text).toContain('2026-06-13T15:00:00Z → Not available');
    expect(text).toContain('**Trip alerts**');
    expect(text).toContain('Trip rerouted');
    expect(text).toContain('**Platform:** `s-platform` · **Platform code:** 2');
    expect(text).toContain('**Service date:** 2026-06-12');

    service.getDepartures.mockResolvedValueOnce({
      found: true,
      result: { stop, departures: [], realtimeAvailable: false, alerts: [stopAlert] },
    });
    const empty = await runToolContract(getDeparturesTool, { stop_key: 's-1' });
    expect(empty.structuredContent).toMatchObject({ alerts: [stopAlert], departures: [] });
    expect(empty.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('Station access') }),
    );
  });
});
