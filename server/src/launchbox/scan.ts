import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import {
  launchboxMatchPairKey,
  matchLaunchboxEntries,
  type LaunchboxMatchCandidate,
  type LaunchboxMatchTier,
  type MatchableGame,
} from './matching.js';
import { parseLaunchboxPlatformXml, type LaunchboxXmlEntry } from './parse.js';
import {
  classifyLaunchboxPath,
  type LaunchboxPathKind,
  type LaunchboxPathMapping,
} from './paths.js';
import { resolveLaunchboxPlatform } from './platforms.js';

export interface LaunchboxScanOptions {
  platformsDir: string;
  pathMappings: readonly LaunchboxPathMapping[];
  /** Abort when the entry count drops by more than this share of the last snapshot (0..1). */
  maxEntryDropRatio: number;
  /** Rescan even when the XML files haven't changed. */
  force?: boolean;
  now?: Date;
  /** File-existence checks rerun this often even when the XML is unchanged. Default 24 h. */
  fileCheckIntervalMs?: number;
  statConcurrency?: number;
}

export interface LaunchboxScanSummary {
  status: 'success' | 'skipped';
  fileCount: number;
  entryCount: number;
  removedEntryCount: number;
  duplicateEntryCount: number;
  pathKinds: Record<LaunchboxPathKind, number>;
  nasFilesMissing: number;
  unknownPlatformNames: string[];
  collectionGameCount: number;
  /** Collection games with at least one automatic or confirmed match. */
  matchedGameCount: number;
  /** Collection games with only suggestions (no automatic or confirmed match). */
  suggestedGameCount: number;
  /** Best tier per matched Collection game. */
  tiers: Record<LaunchboxMatchTier, number>;
  durationMs: number;
}

/** A guard stopped the scan. The previous snapshot is kept. */
export class LaunchboxScanAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LaunchboxScanAbortedError';
  }
}

interface SourceStateRow {
  files_fingerprint: string | null;
  last_full_scan_at: Date | string | null;
  active_entry_count: number | null;
}

interface CollectionGameRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  title: string | null;
  custom_title: string | null;
  custom_platform_igdb_id: string | null;
}

interface DecisionRow {
  igdb_game_id: string;
  platform_igdb_id: number;
  launchbox_game_id: string;
  state: 'confirmed' | 'rejected';
}

interface ManualDecisions {
  rejectedPairs: Set<string>;
  /** `igdbGameId::platformIgdbId` of games with a confirmed match. */
  confirmedGameKeys: Set<string>;
}

interface ScannedEntry extends LaunchboxXmlEntry {
  platformIgdbIds: number[];
  knownPlatformName: boolean;
  pathKind: LaunchboxPathKind;
  containerPath: string | null;
  fileExists: boolean | null;
}

interface PlatformFile {
  name: string;
  fullPath: string;
  size: number;
  mtimeMs: number;
}

const DEFAULT_FILE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_STAT_CONCURRENCY = 16;
const UPSERT_BATCH_SIZE = 1000;
const TIER_ORDER: LaunchboxMatchTier[] = ['exact', 'romanization', 'strong', 'review'];

/** Platform XML files, minus Syncthing temp and conflict files and other hidden files. */
export function isLaunchboxPlatformXmlFile(fileName: string): boolean {
  return (
    fileName.toLowerCase().endsWith('.xml') &&
    !fileName.startsWith('.') &&
    !fileName.startsWith('~syncthing~') &&
    !fileName.includes('.sync-conflict-')
  );
}

export function buildLaunchboxFilesFingerprint(
  files: ReadonlyArray<Pick<PlatformFile, 'name' | 'size' | 'mtimeMs'>>
): string {
  const lines = files
    .map((file) => `${file.name}\t${String(file.size)}\t${String(Math.trunc(file.mtimeMs))}`)
    .sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/**
 * Reads the synced LaunchBox `Data/Platforms` folder, refreshes the `launchbox_entries` snapshot,
 * and rematches it against the Collection. Read-only toward the LaunchBox files.
 */
export async function runLaunchboxScan(
  pool: Pool,
  options: LaunchboxScanOptions
): Promise<LaunchboxScanSummary> {
  const startedAt = Date.now();
  const now = options.now ?? new Date();

  try {
    const files = await listPlatformFiles(options.platformsDir);
    const fingerprint = buildLaunchboxFilesFingerprint(files);
    const state = await loadSourceState(pool);

    if (!options.force && isSnapshotFresh(state, fingerprint, now, options)) {
      await writeSkippedState(pool, now);
      return { ...emptySummary(files.length), durationMs: Date.now() - startedAt };
    }

    const { entries, duplicateEntryCount } = await parsePlatformFiles(files);
    assertEntryCountPlausible(entries.length, state, options.maxEntryDropRatio);
    await assertMappedRootsAvailable(options.pathMappings);

    const scanned = await classifyAndCheckEntries(entries, options);
    const games = await loadCollectionGames(pool);
    const decisions = await loadManualDecisions(pool);
    const candidates = matchLaunchboxEntries(
      games,
      scanned.map((entry) => ({
        id: entry.id,
        title: entry.title,
        alternateNames: entry.alternateNames,
        applicationPath: entry.applicationPath,
        platformIgdbIds: entry.platformIgdbIds,
      })),
      { rejectedPairs: decisions.rejectedPairs }
    );

    const unknownPlatformNames = [
      ...new Set(
        scanned
          .filter((entry) => !entry.knownPlatformName && entry.platformIgdbIds.length === 0)
          .map((entry) => entry.platformName)
      ),
    ].sort();
    const gameSummary = summarizeMatches(candidates, decisions.confirmedGameKeys);
    const lastSourceChangeAt = new Date(Math.max(...files.map((file) => file.mtimeMs)));

    const removedEntryCount = await withTransaction(pool, async (client) => {
      await upsertEntries(client, scanned, now);
      const removed = await markRemovedEntries(
        client,
        scanned.map((entry) => entry.id),
        now
      );
      await replaceAutomaticMatches(client, candidates, now);
      await writeSuccessState(client, {
        now,
        fingerprint,
        lastSourceChangeAt,
        fileCount: files.length,
        activeEntryCount: scanned.length,
        matchedGameCount: gameSummary.matchedGameCount,
        unknownPlatformNames,
      });
      return removed;
    });

    return {
      status: 'success',
      fileCount: files.length,
      entryCount: scanned.length,
      removedEntryCount,
      duplicateEntryCount,
      pathKinds: countPathKinds(scanned),
      nasFilesMissing: scanned.filter((entry) => entry.fileExists === false).length,
      unknownPlatformNames,
      collectionGameCount: games.length,
      ...gameSummary,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    await writeErrorState(pool, now, error).catch((stateError: unknown) => {
      console.error('[launchbox] scan_state_write_failed', {
        message: stateError instanceof Error ? stateError.message : String(stateError),
      });
    });
    throw error;
  }
}

async function listPlatformFiles(platformsDir: string): Promise<PlatformFile[]> {
  let names: string[];
  try {
    names = await fs.readdir(platformsDir);
  } catch (error) {
    throw new LaunchboxScanAbortedError(
      `LaunchBox platforms folder is not readable: ${describeError(error)}`
    );
  }

  const files: PlatformFile[] = [];
  for (const name of names.filter(isLaunchboxPlatformXmlFile).sort()) {
    const fullPath = path.join(platformsDir, name);
    const stat = await fs.stat(fullPath);
    if (stat.isFile()) {
      files.push({ name, fullPath, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }

  if (files.length === 0) {
    throw new LaunchboxScanAbortedError('No LaunchBox platform XML files found');
  }
  return files;
}

function isSnapshotFresh(
  state: SourceStateRow | null,
  fingerprint: string,
  now: Date,
  options: LaunchboxScanOptions
): boolean {
  if (!state || state.files_fingerprint !== fingerprint || !state.last_full_scan_at) {
    return false;
  }
  const lastFullScanMs = new Date(state.last_full_scan_at).getTime();
  const intervalMs = options.fileCheckIntervalMs ?? DEFAULT_FILE_CHECK_INTERVAL_MS;
  return Number.isFinite(lastFullScanMs) && now.getTime() - lastFullScanMs < intervalMs;
}

async function parsePlatformFiles(
  files: readonly PlatformFile[]
): Promise<{ entries: LaunchboxXmlEntry[]; duplicateEntryCount: number }> {
  const byId = new Map<string, LaunchboxXmlEntry>();
  let duplicateEntryCount = 0;

  for (const file of files) {
    const xml = (await fs.readFile(file.fullPath, 'utf8')).replace(/^﻿/, '');
    let parsed: LaunchboxXmlEntry[];
    try {
      parsed = parseLaunchboxPlatformXml(xml);
    } catch (error) {
      throw new LaunchboxScanAbortedError(`Failed to parse ${file.name}: ${describeError(error)}`);
    }
    for (const entry of parsed) {
      if (byId.has(entry.id)) {
        duplicateEntryCount += 1;
        continue;
      }
      byId.set(entry.id, entry);
    }
  }

  return { entries: [...byId.values()], duplicateEntryCount };
}

function assertEntryCountPlausible(
  entryCount: number,
  state: SourceStateRow | null,
  maxEntryDropRatio: number
): void {
  if (entryCount === 0) {
    throw new LaunchboxScanAbortedError('LaunchBox platform files contain no games');
  }
  const previous = state?.active_entry_count ?? 0;
  if (previous > 0 && entryCount < previous * (1 - maxEntryDropRatio)) {
    throw new LaunchboxScanAbortedError(
      `LaunchBox entry count dropped from ${String(previous)} to ${String(entryCount)}; keeping the previous snapshot`
    );
  }
}

/** A missing or empty mount would otherwise mark every NAS game as a missing file. */
async function assertMappedRootsAvailable(
  mappings: readonly LaunchboxPathMapping[]
): Promise<void> {
  for (const mapping of mappings) {
    let children: string[];
    try {
      children = await fs.readdir(mapping.containerPath);
    } catch (error) {
      throw new LaunchboxScanAbortedError(
        `Mapped folder ${mapping.containerPath} is not readable: ${describeError(error)}`
      );
    }
    if (children.length === 0) {
      throw new LaunchboxScanAbortedError(`Mapped folder ${mapping.containerPath} is empty`);
    }
  }
}

async function classifyAndCheckEntries(
  entries: readonly LaunchboxXmlEntry[],
  options: LaunchboxScanOptions
): Promise<ScannedEntry[]> {
  const scanned: ScannedEntry[] = entries.map((entry) => {
    const platform = resolveLaunchboxPlatform(entry.platformName, entry.applicationPath);
    const classified = classifyLaunchboxPath(entry.applicationPath, options.pathMappings);
    return {
      ...entry,
      platformIgdbIds: platform.platformIgdbIds,
      knownPlatformName: platform.knownPlatformName,
      pathKind: classified.kind,
      containerPath: classified.containerPath,
      fileExists: null,
    };
  });

  const toCheck = scanned.filter((entry) => entry.containerPath !== null);
  const concurrency = Math.max(1, options.statConcurrency ?? DEFAULT_STAT_CONCURRENCY);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, toCheck.length) }, async () => {
    while (next < toCheck.length) {
      const entry = toCheck[next];
      next += 1;
      entry.fileExists = await checkPathExists(entry.containerPath ?? '');
    }
  });
  await Promise.all(workers);

  return scanned;
}

/** True or false when known; null when the check itself failed (permissions, I/O). */
export async function checkPathExists(containerPath: string): Promise<boolean | null> {
  try {
    await fs.stat(containerPath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? false : null;
  }
}

async function loadSourceState(pool: Pool): Promise<SourceStateRow | null> {
  const result = await pool.query<SourceStateRow>(
    `SELECT files_fingerprint, last_full_scan_at, active_entry_count
     FROM launchbox_source_state WHERE id = 1`
  );
  return result.rows[0] ?? null;
}

async function loadCollectionGames(pool: Pool): Promise<MatchableGame[]> {
  const result = await pool.query<CollectionGameRow>(
    `SELECT igdb_game_id, platform_igdb_id,
            payload->>'title' AS title,
            payload->>'customTitle' AS custom_title,
            payload->>'customPlatformIgdbId' AS custom_platform_igdb_id
     FROM games
     WHERE payload->>'listType' = 'collection'`
  );
  return result.rows.map((row) => {
    const customPlatform = Number.parseInt(row.custom_platform_igdb_id ?? '', 10);
    return {
      igdbGameId: row.igdb_game_id,
      platformIgdbId: row.platform_igdb_id,
      title: row.title ?? '',
      customTitle: row.custom_title,
      customPlatformIgdbId: Number.isInteger(customPlatform) ? customPlatform : null,
    };
  });
}

async function loadManualDecisions(pool: Pool): Promise<ManualDecisions> {
  const result = await pool.query<DecisionRow>(
    `SELECT igdb_game_id, platform_igdb_id, launchbox_game_id, state
     FROM launchbox_matches WHERE state IN ('confirmed', 'rejected')`
  );
  const decisions: ManualDecisions = { rejectedPairs: new Set(), confirmedGameKeys: new Set() };
  for (const row of result.rows) {
    if (row.state === 'rejected') {
      decisions.rejectedPairs.add(
        launchboxMatchPairKey(row.igdb_game_id, row.platform_igdb_id, row.launchbox_game_id)
      );
    } else {
      decisions.confirmedGameKeys.add(gameKey(row.igdb_game_id, row.platform_igdb_id));
    }
  }
  return decisions;
}

function gameKey(igdbGameId: string, platformIgdbId: number): string {
  return `${igdbGameId}::${String(platformIgdbId)}`;
}

async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function upsertEntries(
  client: PoolClient,
  entries: readonly ScannedEntry[],
  now: Date
): Promise<void> {
  for (let start = 0; start < entries.length; start += UPSERT_BATCH_SIZE) {
    const batch = entries.slice(start, start + UPSERT_BATCH_SIZE).map((entry) => ({
      id: entry.id,
      title: entry.title,
      alternate_names: entry.alternateNames,
      platform_name: entry.platformName,
      platform_igdb_ids: entry.platformIgdbIds,
      application_path: entry.applicationPath,
      path_kind: entry.pathKind,
      file_exists: entry.fileExists,
      installation_state: entry.installationState,
      source: entry.source,
      hidden: entry.hidden,
      broken: entry.broken,
      launchbox_db_id: entry.launchboxDbId,
      play_count: entry.playCount,
      play_time_seconds: entry.playTimeSeconds,
      last_played_at: entry.lastPlayedAt,
    }));

    await client.query(
      `
      INSERT INTO launchbox_entries (
        launchbox_game_id, title, alternate_names, platform_name, platform_igdb_ids,
        application_path, path_kind, file_exists, file_checked_at, installation_state, source,
        hidden, broken, launchbox_db_id, play_count, play_time_seconds, last_played_at,
        first_seen_at, last_seen_at, removed_at
      )
      SELECT
        r.id, r.title,
        ARRAY(SELECT jsonb_array_elements_text(r.alternate_names)),
        r.platform_name,
        ARRAY(SELECT jsonb_array_elements_text(r.platform_igdb_ids)::integer),
        r.application_path, r.path_kind, r.file_exists,
        CASE WHEN r.path_kind = 'nas' THEN $2::timestamptz ELSE NULL END,
        r.installation_state, r.source, r.hidden, r.broken, r.launchbox_db_id,
        r.play_count, r.play_time_seconds, r.last_played_at,
        $2::timestamptz, $2::timestamptz, NULL
      FROM jsonb_to_recordset($1::jsonb) AS r(
        id TEXT, title TEXT, alternate_names JSONB, platform_name TEXT, platform_igdb_ids JSONB,
        application_path TEXT, path_kind TEXT, file_exists BOOLEAN, installation_state TEXT,
        source TEXT, hidden BOOLEAN, broken BOOLEAN, launchbox_db_id INTEGER, play_count INTEGER,
        play_time_seconds INTEGER, last_played_at TIMESTAMPTZ
      )
      ON CONFLICT (launchbox_game_id) DO UPDATE SET
        title = EXCLUDED.title,
        alternate_names = EXCLUDED.alternate_names,
        platform_name = EXCLUDED.platform_name,
        platform_igdb_ids = EXCLUDED.platform_igdb_ids,
        application_path = EXCLUDED.application_path,
        path_kind = EXCLUDED.path_kind,
        file_exists = EXCLUDED.file_exists,
        file_checked_at = EXCLUDED.file_checked_at,
        installation_state = EXCLUDED.installation_state,
        source = EXCLUDED.source,
        hidden = EXCLUDED.hidden,
        broken = EXCLUDED.broken,
        launchbox_db_id = EXCLUDED.launchbox_db_id,
        play_count = EXCLUDED.play_count,
        play_time_seconds = EXCLUDED.play_time_seconds,
        last_played_at = EXCLUDED.last_played_at,
        last_seen_at = EXCLUDED.last_seen_at,
        removed_at = NULL
      `,
      [JSON.stringify(batch), now.toISOString()]
    );
  }
}

async function markRemovedEntries(
  client: PoolClient,
  activeIds: readonly string[],
  now: Date
): Promise<number> {
  const result = await client.query(
    `UPDATE launchbox_entries SET removed_at = $1
     WHERE removed_at IS NULL AND launchbox_game_id <> ALL($2::text[])`,
    [now.toISOString(), activeIds]
  );
  return result.rowCount ?? 0;
}

/** Replaces `auto` and `suggested` rows. Confirmed and rejected decisions are left alone. */
async function replaceAutomaticMatches(
  client: PoolClient,
  candidates: readonly LaunchboxMatchCandidate[],
  now: Date
): Promise<void> {
  await client.query(`DELETE FROM launchbox_matches WHERE state IN ('auto', 'suggested')`);

  for (let start = 0; start < candidates.length; start += UPSERT_BATCH_SIZE) {
    const batch = candidates.slice(start, start + UPSERT_BATCH_SIZE).map((candidate) => ({
      igdb_game_id: candidate.igdbGameId,
      platform_igdb_id: candidate.platformIgdbId,
      launchbox_game_id: candidate.launchboxGameId,
      state: candidate.tier === 'review' ? 'suggested' : 'auto',
      tier: candidate.tier,
      score: candidate.score,
      matched_via: candidate.matchedVia,
      matched_name: candidate.matchedName,
    }));

    await client.query(
      `
      INSERT INTO launchbox_matches (
        igdb_game_id, platform_igdb_id, launchbox_game_id, state, tier, score,
        matched_via, matched_name, matched_at
      )
      SELECT r.igdb_game_id, r.platform_igdb_id, r.launchbox_game_id, r.state, r.tier, r.score,
             r.matched_via, r.matched_name, $2::timestamptz
      FROM jsonb_to_recordset($1::jsonb) AS r(
        igdb_game_id TEXT, platform_igdb_id INTEGER, launchbox_game_id TEXT, state TEXT,
        tier TEXT, score NUMERIC, matched_via TEXT, matched_name TEXT
      )
      WHERE EXISTS (
        SELECT 1 FROM games g
        WHERE g.igdb_game_id = r.igdb_game_id AND g.platform_igdb_id = r.platform_igdb_id
      )
      ON CONFLICT (igdb_game_id, platform_igdb_id, launchbox_game_id) DO NOTHING
      `,
      [JSON.stringify(batch), now.toISOString()]
    );
  }
}

async function writeSuccessState(
  client: PoolClient,
  params: {
    now: Date;
    fingerprint: string;
    lastSourceChangeAt: Date;
    fileCount: number;
    activeEntryCount: number;
    matchedGameCount: number;
    unknownPlatformNames: string[];
  }
): Promise<void> {
  await client.query(
    `
    INSERT INTO launchbox_source_state (
      id, last_scan_at, last_scan_status, last_scan_error, last_full_scan_at, files_fingerprint,
      last_source_change_at, file_count, active_entry_count, matched_game_count,
      unknown_platform_names, updated_at
    ) VALUES (1, $1, 'success', NULL, $1, $2, $3, $4, $5, $6, $7, $1)
    ON CONFLICT (id) DO UPDATE SET
      last_scan_at = EXCLUDED.last_scan_at,
      last_scan_status = EXCLUDED.last_scan_status,
      last_scan_error = NULL,
      last_full_scan_at = EXCLUDED.last_full_scan_at,
      files_fingerprint = EXCLUDED.files_fingerprint,
      last_source_change_at = EXCLUDED.last_source_change_at,
      file_count = EXCLUDED.file_count,
      active_entry_count = EXCLUDED.active_entry_count,
      matched_game_count = EXCLUDED.matched_game_count,
      unknown_platform_names = EXCLUDED.unknown_platform_names,
      updated_at = EXCLUDED.updated_at
    `,
    [
      params.now.toISOString(),
      params.fingerprint,
      params.lastSourceChangeAt.toISOString(),
      params.fileCount,
      params.activeEntryCount,
      params.matchedGameCount,
      params.unknownPlatformNames,
    ]
  );
}

async function writeSkippedState(pool: Pool, now: Date): Promise<void> {
  await pool.query(
    `
    INSERT INTO launchbox_source_state (id, last_scan_at, last_scan_status, updated_at)
    VALUES (1, $1, 'skipped', $1)
    ON CONFLICT (id) DO UPDATE SET
      last_scan_at = EXCLUDED.last_scan_at,
      last_scan_status = 'skipped',
      last_scan_error = NULL,
      updated_at = EXCLUDED.updated_at
    `,
    [now.toISOString()]
  );
}

async function writeErrorState(pool: Pool, now: Date, error: unknown): Promise<void> {
  await pool.query(
    `
    INSERT INTO launchbox_source_state (id, last_scan_at, last_scan_status, last_scan_error, updated_at)
    VALUES (1, $1, 'error', $2, $1)
    ON CONFLICT (id) DO UPDATE SET
      last_scan_at = EXCLUDED.last_scan_at,
      last_scan_status = 'error',
      last_scan_error = EXCLUDED.last_scan_error,
      updated_at = EXCLUDED.updated_at
    `,
    [now.toISOString(), describeError(error).slice(0, 2000)]
  );
}

function summarizeMatches(
  candidates: readonly LaunchboxMatchCandidate[],
  confirmedGameKeys: ReadonlySet<string>
): Pick<LaunchboxScanSummary, 'matchedGameCount' | 'suggestedGameCount' | 'tiers'> {
  const bestTierByGame = new Map<string, LaunchboxMatchTier>();
  for (const candidate of candidates) {
    const key = gameKey(candidate.igdbGameId, candidate.platformIgdbId);
    const current = bestTierByGame.get(key);
    if (!current || TIER_ORDER.indexOf(candidate.tier) < TIER_ORDER.indexOf(current)) {
      bestTierByGame.set(key, candidate.tier);
    }
  }

  const tiers: Record<LaunchboxMatchTier, number> = {
    exact: 0,
    romanization: 0,
    strong: 0,
    review: 0,
  };
  let suggestedGameCount = 0;
  for (const [key, tier] of bestTierByGame) {
    tiers[tier] += 1;
    if (tier === 'review' && !confirmedGameKeys.has(key)) {
      suggestedGameCount += 1;
    }
  }
  const autoMatchedKeys = [...bestTierByGame].filter(([, tier]) => tier !== 'review');
  const matchedGameKeys = new Set([...autoMatchedKeys.map(([key]) => key), ...confirmedGameKeys]);

  return { matchedGameCount: matchedGameKeys.size, suggestedGameCount, tiers };
}

function countPathKinds(entries: readonly ScannedEntry[]): Record<LaunchboxPathKind, number> {
  const counts: Record<LaunchboxPathKind, number> = {
    nas: 0,
    unmapped: 0,
    store: 0,
    pc: 0,
    empty: 0,
  };
  for (const entry of entries) {
    counts[entry.pathKind] += 1;
  }
  return counts;
}

function emptySummary(fileCount: number): Omit<LaunchboxScanSummary, 'durationMs'> {
  return {
    status: 'skipped',
    fileCount,
    entryCount: 0,
    removedEntryCount: 0,
    duplicateEntryCount: 0,
    pathKinds: { nas: 0, unmapped: 0, store: 0, pc: 0, empty: 0 },
    nasFilesMissing: 0,
    unknownPlatformNames: [],
    collectionGameCount: 0,
    matchedGameCount: 0,
    suggestedGameCount: 0,
    tiers: { exact: 0, romanization: 0, strong: 0, review: 0 },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
