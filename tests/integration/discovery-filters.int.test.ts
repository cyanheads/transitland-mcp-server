/**
 * @fileoverview Discovery filters through the tool contract and Transitland request URL.
 * @module tests/integration/discovery-filters.int.test
 */
import { type AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOperatorsTool } from '@/mcp-server/tools/definitions/find-operators.tool.js';
import { findRoutesTool } from '@/mcp-server/tools/definitions/find-routes.tool.js';
import { findStopsTool } from '@/mcp-server/tools/definitions/find-stops.tool.js';
import { initTransitlandService } from '@/services/transitland/transitland-service.js';

const http = createFetchMock();
const origin = 'https://registry.example.test';

beforeAll(() => {
  vi.stubEnv('TRANSITLAND_API_KEY', 'test-key');
  vi.stubEnv('TRANSITLAND_BASE_URL', origin);
  initTransitlandService({} as never, {} as never);
  http.install();
});
beforeEach(() => http.reset());
afterAll(() => {
  http.restore();
  vi.unstubAllEnvs();
});

function reply(path: string, body: object) {
  http.route({
    method: 'GET',
    match: (request) => {
      const url = new URL(request.url);
      return url.origin === origin && url.pathname === path;
    },
    respond: Response.json(body),
  });
}

function query() {
  expect(http.calls).toHaveLength(1);
  const params = new URL(http.calls[0]!.request.url).searchParams;
  params.delete('apikey');
  return Object.fromEntries(params);
}

function text(result: Awaited<ReturnType<typeof runToolContract>>) {
  return result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

describe('discovery filters', () => {
  it('keeps route type zero as a standalone filter and preserves continuation', async () => {
    reply('/routes', { routes: [{ route_type: 0, onestop_id: 'r-tram' }], meta: { after: 45 } });
    const result = await runToolContract(findRoutesTool, { route_type: 0, limit: 1 });
    expect(query()).toEqual({ route_type: '0', limit: '1' });
    expect(result.structuredContent).toMatchObject({
      routes: [{ mode: 'tram' }],
      cursor: 45,
      truncated: true,
    });
    expect(text(result)).toContain('tram (route_type 0)');
    expect(text(result)).toContain('same filters');
  });

  it('preserves the geographic hint for a search without place filters', async () => {
    reply('/operators', { operators: [] });
    const result = await runToolContract(findOperatorsTool, { search: 'Nowhere' });
    expect(query()).toEqual({ search: 'Nowhere', limit: '20' });
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('openstreetmap_search_places'),
    });
    expect(text(result)).toContain('openstreetmap_search_places');
  });

  it.each([0, 1, 2, 3, 4])('accepts location type %i alone', async (location_type) => {
    reply('/stops', { stops: [{ onestop_id: 's-place', location_type }] });
    const result = await runToolContract(findStopsTool, { location_type });
    expect(query()).toEqual({ location_type: String(location_type), limit: '20' });
    expect(result.structuredContent).toMatchObject({ stops: [{ locationType: location_type }] });
    expect(text(result)).toContain(`(${location_type})`);
  });

  it('combines platform filtering with internal IDs, network, search and geography', async () => {
    reply('/stops', {
      stops: [
        { id: 101, onestop_id: 's-other', location_type: 0 },
        { id: 2811019212, onestop_id: 's-right', location_type: 0 },
      ],
    });
    // Form clients send numeric choices as strings before argument repair.
    const result = await runToolContract<AnyToolDefinition>(findStopsTool, {
      onestop_id: ' 2811019212 ',
      served_by_onestop_ids: ' o-bart , r-red ',
      location_type: '0',
      search: ' Powell ',
      lat: 37.78,
      lon: -122.4,
      radius: 250,
    });
    expect(query()).toEqual({
      id: '2811019212',
      served_by_onestop_ids: 'o-bart,r-red',
      location_type: '0',
      search: 'Powell',
      lat: '37.78',
      lon: '-122.4',
      radius: '250',
      limit: '20',
    });
    expect(result.structuredContent).toMatchObject({ stops: [{ onestopId: 's-right' }] });
    expect(text(result)).toContain('s-right');
    expect(text(result)).not.toContain('s-other');
  });

  it('finds routes for a boarding stop without requiring another filter', async () => {
    reply('/routes', { routes: [{ onestop_id: 'r-blue', route_type: 1 }] });
    const result = await runToolContract(findRoutesTool, {
      serves_stop_onestop_id: ' s-3rd~pine ',
    });
    expect(query()).toEqual({ serves_stop_onestop_id: 's-3rd~pine', limit: '20' });
    expect(result.structuredContent).toMatchObject({ routes: [{ onestopId: 'r-blue' }] });
    expect(text(result)).toContain('r-blue');
  });

  it('explains station misses while retaining the mode, operator and stop', async () => {
    reply('/routes', { routes: [] });
    const result = await runToolContract(findRoutesTool, {
      serves_stop_onestop_id: 's-powell',
      route_type: 0,
      operator_onestop_id: ' o-bart ',
      bbox: '-123,37, -122,38',
      onestop_id: ' 123 ',
      search: ' Red ',
    });
    expect(query()).toEqual({
      serves_stop_onestop_id: 's-powell',
      route_type: '0',
      operator_onestop_id: 'o-bart',
      bbox: '-123,37,-122,38',
      id: '123',
      search: 'Red',
      limit: '20',
    });
    expect(result.structuredContent).toMatchObject({
      routes: [],
      notice: expect.stringMatching(/platform/),
    });
    expect(text(result)).toContain('platform');
    expect(text(result)).not.toContain('geocode');
  });

  it.each([
    { adm0_iso: 'US' },
    { adm1_iso: 'JP-13' },
    { adm1_iso: 'GB-ENG' },
    { adm1_iso: 'AT-9' },
    { city_name: 'Montréal' },
  ])('sends a single place filter %o', async (input) => {
    reply('/operators', { operators: [{ name: 'Operator', onestop_id: 'o-match' }] });
    const result = await runToolContract(findOperatorsTool, input);
    expect(query()).toEqual({ ...input, limit: '20' });
    expect(result.structuredContent).toMatchObject({ operators: [{ onestopId: 'o-match' }] });
    expect(text(result)).toContain('o-match');
  });

  it('advertises the same optional ISO syntax that the handler accepts', () => {
    const schema = z.toJSONSchema(findOperatorsTool.input, { io: 'input' });
    for (const [name, valid, invalid] of [
      ['adm0_iso', ' ca ', 'CAN'],
      ['adm1_iso', ' jp-13 ', '13'],
    ] as const) {
      const property = schema.properties?.[name];
      expect(schema.required ?? []).not.toContain(name);
      if (typeof property !== 'object' || !property.pattern)
        throw Error(`Missing pattern for ${name}`);
      const pattern = new RegExp(property.pattern);
      expect(valid).toMatch(pattern);
      expect(' ').toMatch(pattern);
      expect(invalid).not.toMatch(pattern);
    }
  });

  it('keeps all place filters on a full page with a cursor and a point', async () => {
    reply('/operators', { operators: [{ onestop_id: 'o-wsf' }], meta: { after: 7 } });
    const result = await runToolContract(findOperatorsTool, {
      adm0_iso: ' us ',
      adm1_iso: ' us-wa ',
      city_name: ' Seattle ',
      adm1_name: ' Washington ',
      adm0_name: 'United States of America',
      search: 'Ferries',
      onestop_id: ' o-wsf ',
      lat: 47.6,
      lon: -122.3,
      limit: 1,
    });
    expect(query()).toEqual({
      adm0_iso: 'US',
      adm1_iso: 'US-WA',
      city_name: 'Seattle',
      adm1_name: 'Washington',
      adm0_name: 'United States of America',
      search: 'Ferries',
      onestop_id: 'o-wsf',
      lat: '47.6',
      lon: '-122.3',
      radius: '1000',
      limit: '1',
    });
    expect(result.structuredContent).toMatchObject({ truncated: true, cursor: 7, totalCount: 1 });
    expect(text(result)).toContain('same filters');
  });

  it.each([
    { adm0_name: 'US' },
    { adm1_name: 'WA' },
    { city_name: 'Sea' },
    { adm0_iso: 'ZZ' },
    { adm1_iso: 'US-XX' },
  ])('suggests full names and ISO inputs for an empty first page with %o', async (input) => {
    reply('/operators', { operators: [] });
    const result = await runToolContract(findOperatorsTool, input);
    expect(query()).toEqual({ ...input, limit: '20' });
    expect(result.structuredContent).toMatchObject({
      operators: [],
      notice: expect.stringMatching(/exact.*adm0_iso.*adm1_iso/i),
    });
    expect(text(result)).toMatch(/exact.*adm0_iso.*adm1_iso/i);
    expect(text(result)).not.toContain('geocode');
  });

  it('gives numeric operator guidance precedence over place hints', async () => {
    const result = await runToolContract(findOperatorsTool, {
      onestop_id: ' 123 ',
      city_name: 'Seattle',
    });
    expect(http.calls).toHaveLength(0);
    expect(result.structuredContent).toMatchObject({
      operators: [],
      notice: expect.stringContaining('public operator Onestop ID'),
    });
    expect(text(result)).not.toContain('adm0_iso');
  });

  const filters = [
    { tool: findStopsTool, path: 'stops', input: { location_type: 0 } },
    { tool: findRoutesTool, path: 'routes', input: { serves_stop_onestop_id: 's-west' } },
    {
      tool: findOperatorsTool,
      path: 'operators',
      input: { adm1_iso: 'US-WA', city_name: 'Seattle' },
    },
  ] as const;

  it.each(filters)(
    'keeps $path filters on an exhausted page and discloses the cap',
    async ({ tool, path, input }) => {
      reply(`/${path}`, { [path]: [] });
      const result = await runToolContract(tool, { ...input, after: 70, limit: 101 });
      expect(query()).toEqual({
        ...input,
        ...(path === 'stops' && { location_type: '0' }),
        after: '70',
        limit: '100',
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 0,
        notice: expect.stringMatching(/100-result.*exhausted/),
      });
      expect(text(result)).toMatch(/100-result.*exhausted/);
      expect(text(result)).not.toMatch(/geocode|platform|adm0_iso/);
    },
  );

  it.each(filters)('still requires both coordinates on $path', async ({ tool, input }) => {
    const result = await runToolContract(tool, { ...input, lat: 47.6 });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'incomplete_point' } },
    });
    expect(text(result)).toContain('incomplete_point');
    expect(http.calls).toHaveLength(0);
  });

  it.each([
    [findStopsTool, { location_type: -1 }],
    [findStopsTool, { location_type: 5 }],
    [findStopsTool, { location_type: 1.5 }],
    [findOperatorsTool, { adm0_iso: 'USA' }],
    [findOperatorsTool, { adm0_iso: 'A1' }],
    [findOperatorsTool, { adm1_iso: 'WA' }],
    [findOperatorsTool, { adm1_iso: 'US-ABCD' }],
    [findOperatorsTool, { adm1_iso: 'US-W!' }],
  ] as const)('rejects malformed filters before fetching', async (tool, input) => {
    const result = await runToolContract(tool, input);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_arguments' } },
    });
    expect(text(result)).toContain('invalid_arguments');
    expect(http.calls).toHaveLength(0);
  });

  it.each([
    [findRoutesTool, { serves_stop_onestop_id: '  ' }, 'serves_stop_onestop_id'],
    [findOperatorsTool, { adm0_iso: '', adm1_iso: ' ', city_name: '  ' }, 'city_name'],
    [findStopsTool, {}, 'location_type'],
  ] as const)('includes the new filter in no_filter recovery', async (tool, input, field) => {
    const result = await runToolContract(tool, input);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'no_filter', recovery: { hint: expect.stringContaining(field) } } },
    });
    expect(text(result)).toContain(field);
    expect(http.calls).toHaveLength(0);
  });
});
