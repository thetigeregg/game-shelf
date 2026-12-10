import type { Pool } from 'pg';
import { applyGamePayloadPatch } from '../game-payload-patch.js';
import { fileNameOf } from './matching.js';
import { LAUNCHBOX_SCAN_LOCK_KEY } from './scan.js';

export type LaunchboxCopyKind = 'nas' | 'pc' | 'store';
export type LaunchboxCopyStatus = 'present' | 'installed' | 'owned' | 'unverified' | 'fileMissing';

/** One matched LaunchBox entry, as stored on the game payload's server-owned `sourceCopies`. */
export interface LaunchboxSourceCopy {
  source: 'launchbox';
  /** The LaunchBox game id, so the app can reject this exact match ("not this copy"). */
  entryId: string;
  /** The LaunchBox title, which tells editions apart (e.g. a GOTY release). */
  title: string;
  kind: LaunchboxCopyKind;
  /** Where the copy is: "LaunchBox", a storefront such as "Steam", or "PC". */
  label: string;
  status: LaunchboxCopyStatus;
  /**
   * The file's name only (never the folder), which tells editions and dumps apart. Left out for
   * store links and empty paths.
   */
  fileName?: string;
}

export interface LaunchboxCopyEntryRow {
  launchbox_game_id: string;
  title: string;
  application_path: string | null;
  path_kind: string;
  file_exists: boolean | null;
  installation_state: string | null;
  source: string | null;
}

interface GameCopyRow extends Partial<LaunchboxCopyEntryRow> {
  igdb_game_id: string;
  platform_igdb_id: number;
  is_collection: boolean;
  current_copies: unknown;
}

export interface LaunchboxGameKey {
  igdbGameId: string;
  platformIgdbId: number;
}

export function buildLaunchboxSourceCopy(entry: LaunchboxCopyEntryRow): LaunchboxSourceCopy {
  const fileName = fileNameOf(entry.application_path ?? '');
  const base = {
    source: 'launchbox' as const,
    entryId: entry.launchbox_game_id,
    title: entry.title,
    ...(fileName ? { fileName } : {}),
  };
  switch (entry.path_kind) {
    case 'nas':
      return {
        ...base,
        kind: 'nas',
        label: 'LaunchBox',
        status:
          entry.file_exists === true
            ? 'present'
            : entry.file_exists === false
              ? 'fileMissing'
              : 'unverified',
      };
    case 'unmapped':
      return { ...base, kind: 'nas', label: 'LaunchBox', status: 'unverified' };
    case 'store':
      return {
        ...base,
        kind: 'store',
        label: entry.source?.trim() || 'Store',
        status:
          entry.installation_state?.trim().toLowerCase() === 'installed' ? 'installed' : 'owned',
      };
    default:
      // PC emulators and empty paths: the files live on the gaming PC and can't be checked.
      return { ...base, kind: 'pc', label: 'PC', status: 'unverified' };
  }
}

/**
 * Writes `sourceCopies` from the active automatic and confirmed matches. Collection games get
 * their copies (null when none); any other game that still carries copies is cleared. Only
 * changed games are patched, each with a sync event. Pass `game` to update a single game.
 * Returns the number of games patched.
 */
export async function syncLaunchboxSourceCopies(
  pool: Pool,
  game?: LaunchboxGameKey
): Promise<number> {
  const params: unknown[] = [];
  let gameFilter = '';
  if (game) {
    params.push(game.igdbGameId, game.platformIgdbId);
    gameFilter = 'AND g.igdb_game_id = $1 AND g.platform_igdb_id = $2';
  }

  const result = await pool.query<GameCopyRow>(
    `
    SELECT g.igdb_game_id, g.platform_igdb_id,
           COALESCE(g.payload->>'listType' = 'collection', FALSE) AS is_collection,
           g.payload->'sourceCopies' AS current_copies,
           e.launchbox_game_id, e.title, e.application_path, e.path_kind, e.file_exists, e.installation_state, e.source
    FROM games g
    LEFT JOIN (
      launchbox_matches m
      JOIN launchbox_entries e
        ON e.launchbox_game_id = m.launchbox_game_id AND e.removed_at IS NULL
    )
      ON m.igdb_game_id = g.igdb_game_id
     AND m.platform_igdb_id = g.platform_igdb_id
     AND m.state IN ('auto', 'confirmed')
    WHERE (g.payload->>'listType' = 'collection' OR g.payload ? 'sourceCopies')
      ${gameFilter}
    ORDER BY g.igdb_game_id, g.platform_igdb_id, e.title, e.launchbox_game_id
    `,
    params
  );

  const games = new Map<
    string,
    { key: LaunchboxGameKey; current: unknown; copies: LaunchboxSourceCopy[] | null }
  >();
  for (const row of result.rows) {
    const mapKey = `${row.igdb_game_id}::${String(row.platform_igdb_id)}`;
    let entry = games.get(mapKey);
    if (!entry) {
      entry = {
        key: { igdbGameId: row.igdb_game_id, platformIgdbId: row.platform_igdb_id },
        current: row.current_copies ?? null,
        copies: row.is_collection ? [] : null,
      };
      games.set(mapKey, entry);
    }
    if (
      entry.copies &&
      row.launchbox_game_id != null &&
      row.title != null &&
      row.path_kind != null
    ) {
      entry.copies.push(
        buildLaunchboxSourceCopy({
          launchbox_game_id: row.launchbox_game_id,
          title: row.title,
          application_path: row.application_path ?? null,
          path_kind: row.path_kind,
          file_exists: row.file_exists ?? null,
          installation_state: row.installation_state ?? null,
          source: row.source ?? null,
        })
      );
    }
  }

  let patched = 0;
  for (const { key, current, copies } of games.values()) {
    const next = copies && copies.length > 0 ? copies : null;
    if (canonicalJson(current) === canonicalJson(next)) {
      continue;
    }
    await applyGamePayloadPatch(pool, key.igdbGameId, key.platformIgdbId, { sourceCopies: next });
    patched += 1;
  }
  return patched;
}

/**
 * Appends a sync event with the current payload of every game that has LaunchBox copies, without
 * changing any game. Builds before the app understood `sourceCopies` dropped the field from the
 * events they pulled, and the scan only writes a game again when its copies change, so upgraded
 * devices would never receive them. Run once after every device runs a build with the Copies
 * section. Returns the number of events appended.
 */
export async function resendLaunchboxSourceCopies(pool: Pool): Promise<number> {
  const result = await pool.query(
    `
    INSERT INTO sync_events (entity_type, entity_key, operation, payload, server_timestamp)
    SELECT 'game', igdb_game_id || '::' || platform_igdb_id::text, 'upsert', payload, NOW()
    FROM games
    WHERE jsonb_typeof(payload -> 'sourceCopies') = 'array'
    ORDER BY igdb_game_id, platform_igdb_id
    `
  );
  return result.rowCount ?? 0;
}

/** JSON with sorted object keys: jsonb doesn't keep key order, so plain stringify can't compare. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
        )
      : item
  );
}

/**
 * Runs `work` while holding the scan lock at session level on a dedicated connection. The work
 * itself uses other connections; scans and decisions wait for the lock, so a full copy rewrite
 * never writes match state that a decision or scan has replaced in the meantime.
 */
export async function withLaunchboxScanLock<T>(pool: Pool, work: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LAUNCHBOX_SCAN_LOCK_KEY]);
  } catch (error) {
    client.release(true);
    throw error;
  }
  let destroyClient = false;
  try {
    return await work();
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [LAUNCHBOX_SCAN_LOCK_KEY]);
    } catch {
      destroyClient = true;
    }
    client.release(destroyClient);
  }
}
