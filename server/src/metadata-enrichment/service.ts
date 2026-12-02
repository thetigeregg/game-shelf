import { isDeepStrictEqual } from 'node:util';
import { MetadataEnrichmentIgdbClient } from './igdb-client.js';
import { MetadataEnrichmentRepository } from './repository.js';
import {
  IgdbMetadataRecord,
  MetadataEnrichmentGameRow,
  MetadataEnrichmentSummary,
} from './types.js';

export interface MetadataEnrichmentServiceOptions {
  enabled: boolean;
  batchSize: number;
  maxGamesPerRun: number;
  startupDelayMs: number;
  refreshMonths: number;
  refreshDays: number;
}

type EnrichmentStatus = 'success' | 'no_data';

export class MetadataEnrichmentService {
  constructor(
    private readonly repository: MetadataEnrichmentRepository,
    private readonly igdbClient: MetadataEnrichmentIgdbClient,
    private readonly options: MetadataEnrichmentServiceOptions,
    private readonly now: () => number = () => Date.now()
  ) {}

  start(): void {
    if (!this.options.enabled) {
      return;
    }

    setTimeout(
      () => {
        void this.runOnce().catch((error: unknown) => {
          console.warn('[metadata_enrichment] startup_run_failed', {
            message: error instanceof Error ? error.message : String(error),
          });
        });
      },
      Math.max(0, this.options.startupDelayMs)
    );
  }

  async runOnce(overrides?: {
    force?: boolean;
    respectRecency?: boolean;
    respectStaleness?: boolean;
  }): Promise<MetadataEnrichmentSummary | null> {
    const force = overrides?.force === true;
    const respectRecency = overrides?.respectRecency ?? true;
    const respectStaleness = overrides?.respectStaleness ?? false;
    const lockResult = await this.repository.withAdvisoryLock(async (client) => {
      const rows = await this.repository.listRowsMissingMetadata({
        limit: this.options.maxGamesPerRun,
        refreshMonths: this.options.refreshMonths,
        refreshDays: this.options.refreshDays,
        queryable: client,
        force,
        respectRecency,
        respectStaleness,
      });
      const summary: MetadataEnrichmentSummary = {
        scannedRows: rows.length,
        uniqueGamesRequested: 0,
        updatedRows: 0,
        skippedRows: 0,
        failedBatches: 0,
      };

      if (rows.length === 0) {
        return summary;
      }

      const rowsNeedingMetadata = rows.filter(
        (row) =>
          rowNeedsMetadataFetch(row.payload) ||
          !hasCollectionIds(row.payload) ||
          row.isPeriodicRefresh
      );
      const uniqueGameIds = [...new Set(rowsNeedingMetadata.map((row) => row.igdbGameId))];
      summary.uniqueGamesRequested = uniqueGameIds.length;
      const metadataByGameId = new Map<string, IgdbMetadataRecord>();
      const successfullyFetchedGameIds = new Set<string>();
      const completedAt = new Date(this.now()).toISOString();

      for (const batch of sliceIntoBatches(uniqueGameIds, this.options.batchSize)) {
        try {
          const fetched = await this.igdbClient.fetchGameMetadataByIds(batch);
          for (const gameId of batch) {
            successfullyFetchedGameIds.add(gameId);
          }
          fetched.forEach((value, key) => {
            metadataByGameId.set(key, value);
          });
        } catch (error) {
          summary.failedBatches += 1;
          console.warn('[metadata_enrichment] igdb_batch_failed', {
            batchSize: batch.length,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }

      for (const row of rows) {
        const needsMetadata = rowNeedsMetadataFetch(row.payload);
        const needsSeriesIds = !hasCollectionIds(row.payload);
        const payloadPatch = buildMetadataPatch({
          row,
          metadata: metadataByGameId.get(row.igdbGameId),
          metadataFetched:
            (needsMetadata || needsSeriesIds || row.isPeriodicRefresh) &&
            successfullyFetchedGameIds.has(row.igdbGameId),
          seriesIdsOnly: needsSeriesIds && !needsMetadata && !row.isPeriodicRefresh,
          needsSyncBackfill:
            !needsMetadata &&
            !needsSeriesIds &&
            !row.isPeriodicRefresh &&
            isBlank(payloadValueAsString(row.payload['metadataSyncEnqueuedAt'])),
          completedAt,
        });
        const changed = Object.keys(payloadPatch).length > 0;

        if (!changed) {
          summary.skippedRows += 1;
          continue;
        }

        await this.repository.updateGamePayload({
          client,
          igdbGameId: row.igdbGameId,
          platformIgdbId: row.platformIgdbId,
          payloadPatch,
        });
        summary.updatedRows += 1;
      }

      return summary;
    });

    if (!lockResult.acquired) {
      console.info('[metadata_enrichment] skipped (lock not acquired)');
      return null;
    }

    console.info('[metadata_enrichment] completed', {
      ...lockResult.value,
      completedAt: new Date(this.now()).toISOString(),
    });
    return lockResult.value;
  }
}

function buildMetadataPatch(params: {
  row: MetadataEnrichmentGameRow;
  metadata: IgdbMetadataRecord | undefined;
  metadataFetched: boolean;
  /** Fully enriched row that only lacks series ids (saved before they were stored). */
  seriesIdsOnly: boolean;
  needsSyncBackfill: boolean;
  completedAt: string;
}): Record<string, unknown> {
  if (!params.metadataFetched && !params.needsSyncBackfill) {
    return {};
  }

  const nextValues: Record<string, unknown> = {};
  if (!params.metadataFetched) {
    nextValues['metadataSyncEnqueuedAt'] = params.completedAt;
    return pickChangedTopLevelFields(params.row.payload, nextValues);
  }

  if (params.seriesIdsOnly) {
    // Write only the series fields: the rest of the row is already enriched, and rewriting it
    // would reset its refresh timestamps.
    const seriesValues: Record<string, unknown> = params.metadata
      ? { collections: params.metadata.collections, collectionIds: params.metadata.collectionIds }
      : // IGDB has no record: an empty list stops the backfill from fetching it again.
        { collectionIds: [] };
    if (isBlank(payloadValueAsString(params.row.payload['metadataSyncEnqueuedAt']))) {
      seriesValues['metadataSyncEnqueuedAt'] = params.completedAt;
    }
    return pickChangedTopLevelFields(params.row.payload, seriesValues);
  }

  const status: EnrichmentStatus = params.metadata ? 'success' : 'no_data';
  if (params.metadata) {
    nextValues['collections'] = params.metadata.collections;
    nextValues['collectionIds'] = params.metadata.collectionIds;
    nextValues['themes'] = params.metadata.themes;
    nextValues['themeIds'] = params.metadata.themeIds;
    nextValues['keywords'] = params.metadata.keywords;
    nextValues['keywordIds'] = params.metadata.keywordIds;
    nextValues['screenshots'] = params.metadata.screenshots;
    nextValues['videos'] = params.metadata.videos;
    nextValues['websites'] = params.metadata.websites;
    nextValues['steamAppId'] = params.metadata.steamAppId;
  }

  if (params.row.isPeriodicRefresh) {
    if (!params.metadata) {
      // No IGDB data: bump enrichment timestamps and record no_data status so stored state is consistent.
      return pickChangedTopLevelFields(params.row.payload, {
        ...(hasCollectionIds(params.row.payload) ? {} : { collectionIds: [] }),
        taxonomyEnrichmentStatus: 'no_data',
        taxonomyEnrichedAt: params.completedAt,
        mediaEnrichmentStatus: 'no_data',
        mediaEnrichedAt: params.completedAt,
        steamEnrichmentStatus: 'no_data',
        steamEnrichedAt: params.completedAt,
        websitesEnrichedAt: params.completedAt,
        metadataSyncEnqueuedAt: params.completedAt,
      });
    }
    const dataKeys = [
      'collections',
      'collectionIds',
      'themes',
      'themeIds',
      'keywords',
      'keywordIds',
      'screenshots',
      'videos',
      'websites',
      'steamAppId',
    ];
    const anyDataChanged = dataKeys.some(
      (key) => !isDeepStrictEqual(params.row.payload[key], nextValues[key])
    );
    if (!anyDataChanged) {
      // Data unchanged: bump enrichment timestamps and correct any stale status fields.
      return pickChangedTopLevelFields(params.row.payload, {
        taxonomyEnrichmentStatus: 'success',
        taxonomyEnrichedAt: params.completedAt,
        mediaEnrichmentStatus: 'success',
        mediaEnrichedAt: params.completedAt,
        steamEnrichmentStatus: 'success',
        steamEnrichedAt: params.completedAt,
        websitesEnrichedAt: params.completedAt,
        metadataSyncEnqueuedAt: params.completedAt,
      });
    }
  }

  if (!params.metadata && !hasCollectionIds(params.row.payload)) {
    // IGDB has no record for this game: store an empty list so the series backfill doesn't
    // fetch it again on every run.
    nextValues['collectionIds'] = [];
  }

  nextValues['websitesEnrichedAt'] = params.completedAt;
  nextValues['taxonomyEnrichmentStatus'] = status;
  nextValues['taxonomyEnrichedAt'] = params.completedAt;
  nextValues['mediaEnrichmentStatus'] = status;
  nextValues['mediaEnrichedAt'] = params.completedAt;
  nextValues['steamEnrichmentStatus'] = status;
  nextValues['steamEnrichedAt'] = params.completedAt;
  nextValues['metadataSyncEnqueuedAt'] = params.completedAt;
  return pickChangedTopLevelFields(params.row.payload, nextValues);
}

function pickChangedTopLevelFields(
  current: Record<string, unknown>,
  nextValues: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, nextValue] of Object.entries(nextValues)) {
    if (!isDeepStrictEqual(current[key], nextValue)) {
      patch[key] = nextValue;
    }
  }
  return patch;
}

function rowNeedsMetadataFetch(payload: Record<string, unknown>): boolean {
  return (
    isBlank(payloadValueAsString(payload['taxonomyEnrichedAt'])) ||
    isBlank(payloadValueAsString(payload['mediaEnrichedAt'])) ||
    isBlank(payloadValueAsString(payload['steamEnrichedAt'])) ||
    needsWebsiteMetadataFetch(payload)
  );
}

/** Rows saved before series ids were stored have no `collectionIds` array yet. */
function hasCollectionIds(payload: Record<string, unknown>): boolean {
  return Array.isArray(payload['collectionIds']);
}

function needsWebsiteMetadataFetch(payload: Record<string, unknown>): boolean {
  return !hasWebsiteEnrichmentMarker(payload) && !hasNonEmptyWebsites(payload);
}

function hasNonEmptyWebsites(payload: Record<string, unknown>): boolean {
  const websites = payload['websites'];
  return Array.isArray(websites) && websites.length > 0;
}

function hasWebsiteEnrichmentMarker(payload: Record<string, unknown>): boolean {
  return !isBlank(payloadValueAsString(payload['websitesEnrichedAt']));
}

function payloadValueAsString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isBlank(value: string): boolean {
  return value.trim().length === 0;
}

function sliceIntoBatches<T>(items: T[], batchSize: number): T[][] {
  const normalizedBatchSize = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 1;
  const batches: T[][] = [];

  for (let index = 0; index < items.length; index += normalizedBatchSize) {
    batches.push(items.slice(index, index + normalizedBatchSize));
  }

  return batches;
}
