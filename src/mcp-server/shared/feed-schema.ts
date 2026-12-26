/**
 * @fileoverview Feed metadata shared by transitland_find_feeds and transitland://feed.
 * @module mcp-server/shared/feed-schema
 */
import { z } from '@cyanheads/mcp-ts-core';

const triStateField = z.enum(['yes', 'no', 'unknown']);
const fetchSchema = z.object({
  fetchedAt: z
    .string()
    .nullable()
    .describe('ISO 8601 timestamp when Transitland fetched this version.'),
  earliestServiceDate: z
    .string()
    .nullable()
    .describe('First calendar date for this version (YYYY-MM-DD).'),
  latestServiceDate: z
    .string()
    .nullable()
    .describe('Last calendar date for this version (YYYY-MM-DD).'),
  sha1: z.string().nullable().describe('SHA-1 content hash of this version.'),
});

/** One registry record, including version-specific service dates. */
export const feedSchema = z
  .object({
    onestopId: z
      .string()
      .describe('Feed Onestop ID (e.g. "f-9q9-bart"). The durable handle for this feed.'),
    spec: z.string().describe('Feed spec: GTFS, GTFS_RT, GBFS, or MDS.'),
    name: z.string().nullable().describe('Feed name. Often null for single-operator feeds.'),
    fetchUrl: z
      .string()
      .nullable()
      .describe(
        'Download or discovery URL for this feed spec. Null when the registry has no current URL.',
      ),
    realtimeUrls: z
      .object({
        tripUpdates: z
          .string()
          .nullable()
          .describe(
            'GTFS-RT trip-updates endpoint. A listed URL does not establish whether a given departure has a live prediction.',
          ),
        vehiclePositions: z.string().nullable().describe('GTFS-RT vehicle-positions endpoint.'),
        alerts: z.string().nullable().describe('GTFS-RT service-alerts endpoint.'),
      })
      .describe('GTFS-RT endpoints. All null when the registry lists none.'),
    license: z
      .object({
        spdxIdentifier: z
          .string()
          .nullable()
          .describe(
            'SPDX license identifier (e.g. "CC-BY-4.0") when the registry knows it. Null/unknown is common — do not infer a license that is not stated.',
          ),
        url: z.string().nullable().describe('URL of the license or terms-of-use document.'),
        redistributionAllowed: triStateField.describe(
          'Whether redistribution is permitted. "unknown" when the registry has no value — surface honestly, do not assume permissive.',
        ),
        commercialUseAllowed: triStateField.describe('Whether commercial use is permitted.'),
        createDerivedProduct: triStateField.describe('Whether derived products are permitted.'),
        useWithoutAttribution: triStateField.describe(
          'Whether attribution can be omitted. "unknown" means the registry has no recorded term.',
        ),
        shareAlikeOptional: triStateField.describe('Whether share-alike terms are optional.'),
        attributionInstructions: z
          .string()
          .nullable()
          .describe('Attribution instructions when published.'),
        attributionText: z
          .string()
          .nullable()
          .describe('Required attribution text, when specified.'),
      })
      .describe(
        'License/terms as recorded by Transitland. Empty registry fields are normalized to "unknown" or null — never fabricated. Confirm against the license url before redistributing.',
      ),
    latestFetch: fetchSchema.describe(
      'Active version. Unknown fields are null. Calendar dates require a matching version ID in the feed history.',
    ),
    newestFetch: fetchSchema
      .optional()
      .describe(
        'Newest fetch in the history, shown when it differs from the active version or the active version cannot be confirmed. A recent fetch alone does not establish service coverage.',
      ),
    authorizationRequired: z
      .boolean()
      .describe(
        'True when fetching the feed itself needs a separate API key/registration (the fetchUrl alone is insufficient).',
      ),
  })
  .describe('One feed with its download URL, license terms, and version metadata.');
