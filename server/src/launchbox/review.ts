import type { Pool } from 'pg';
import { config } from '../config.js';
import { buildEquivalentPlatformIds } from '../platform-groups.js';
import { scoreRomTitleMatch } from '../roms.js';
import { buildLaunchboxSourceCopy, type LaunchboxSourceCopy } from './copies.js';

/** A LaunchBox entry as the review page shows it: the copy it makes plus where it lives. */
export interface LaunchboxReviewEntry {
  id: string;
  title: string;
  platformName: string;
  kind: LaunchboxSourceCopy['kind'];
  label: string;
  status: LaunchboxSourceCopy['status'];
  /** File name only (never the folder), or null for store links and empty paths. */
  fileName: string | null;
  hidden: boolean;
}

export interface LaunchboxReviewGame {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  platform: string | null;
}

export interface LaunchboxSuggestion {
  game: LaunchboxReviewGame;
  entry: LaunchboxReviewEntry;
  score: number | null;
  matchedVia: string | null;
  matchedName: string | null;
}

export interface LaunchboxFileMissingItem {
  game: LaunchboxReviewGame;
  entry: LaunchboxReviewEntry;
}

export interface LaunchboxCandidateGame extends LaunchboxReviewGame {
  score: number;
  /** The pair was rejected before; confirming replaces that decision. */
  rejected: boolean;
}

/** A LaunchBox entry a game could be matched to by hand, from the game's page. */
export interface LaunchboxCandidateEntry extends LaunchboxReviewEntry {
  score: number;
  /** The pair was rejected before; confirming replaces that decision. */
  rejected: boolean;
  /** Other Collection games the entry already counts as a copy of (bundles can be several). */
  matchedTo: LaunchboxReviewGame[];
}

export interface LaunchboxReviewList<T> {
  total: number;
  items: T[];
}

export interface LaunchboxSourceStatus {
  lastScanAt: string | null;
  lastScanStatus: string | null;
  lastScanError: string | null;
  lastFullScanAt: string | null;
  lastSourceChangeAt: string | null;
  stale: boolean;
  staleAfterDays: number;
  fileCount: number | null;
  activeEntryCount: number | null;
  matchedGameCount: number | null;
  unknownPlatformNames: string[];
}

export interface LaunchboxListOptions {
  limit: number;
  /**
   * Manual-only platforms, left out because their LaunchBox copies don't count. Equivalent
   * platforms are left out too, as the app compares platform groups.
   */
  excludePlatformIds: readonly number[];
}

export interface LaunchboxEntrySearchOptions extends LaunchboxListOptions {
  search: string;
}

interface EntryColumns {
  launchbox_game_id: string;
  entry_title: string;
  platform_name: string;
  application_path: string;
  path_kind: string;
  file_exists: boolean | null;
  installation_state: string | null;
  source: string | null;
  hidden: boolean;
}

interface GameColumns {
  igdb_game_id: string;
  platform_igdb_id: number;
  game_title: string | null;
  custom_title: string | null;
  game_platform: string | null;
}

interface CountColumn {
  total: string;
}

const ENTRY_COLUMNS = `
  e.launchbox_game_id, e.title AS entry_title, e.platform_name, e.application_path, e.path_kind,
  e.file_exists, e.installation_state, e.source, e.hidden`;

const GAME_COLUMNS = `
  g.igdb_game_id, g.platform_igdb_id, g.payload->>'title' AS game_title,
  g.payload->>'customTitle' AS custom_title, g.payload->>'platform' AS game_platform`;

/** The platform a game counts on: its custom platform when set, as the app's copy rules use. */
const GAME_EFFECTIVE_PLATFORM = `
  COALESCE(
    CASE WHEN g.payload->>'customPlatformIgdbId' ~ '^[0-9]{1,9}$'
         THEN (g.payload->>'customPlatformIgdbId')::int END,
    g.platform_igdb_id
  )`;

/** A match that gives the game a counted LaunchBox copy (an active entry whose file isn't missing). */
const COUNTED_MATCH_EXISTS = `
  EXISTS (
    SELECT 1 FROM launchbox_matches cm
    JOIN launchbox_entries ce
      ON ce.launchbox_game_id = cm.launchbox_game_id AND ce.removed_at IS NULL
    WHERE cm.igdb_game_id = g.igdb_game_id AND cm.platform_igdb_id = g.platform_igdb_id
      AND cm.state IN ('auto', 'confirmed')
      AND NOT (ce.path_kind = 'nas' AND ce.file_exists IS FALSE)
  )`;

/** The game is in the Collection (the only list LaunchBox copies are counted on). */
const IN_COLLECTION = `g.payload->>'listType' = 'collection'`;

export async function loadLaunchboxSourceStatus(pool: Pool): Promise<LaunchboxSourceStatus | null> {
  const result = await pool.query<{
    last_scan_at: Date | null;
    last_scan_status: string | null;
    last_scan_error: string | null;
    last_full_scan_at: Date | null;
    last_source_change_at: Date | null;
    file_count: number | null;
    active_entry_count: number | null;
    matched_game_count: number | null;
    unknown_platform_names: string[] | null;
  }>(
    `SELECT last_scan_at, last_scan_status, last_scan_error, last_full_scan_at,
            last_source_change_at, file_count, active_entry_count, matched_game_count,
            unknown_platform_names
     FROM launchbox_source_state WHERE id = 1`
  );
  const row = result.rows.at(0);
  if (!row) {
    return null;
  }
  const staleAfterDays = config.launchboxStaleAfterDays;
  const lastChange = row.last_source_change_at;
  return {
    lastScanAt: toIso(row.last_scan_at),
    lastScanStatus: row.last_scan_status,
    lastScanError: row.last_scan_error,
    lastFullScanAt: toIso(row.last_full_scan_at),
    lastSourceChangeAt: toIso(lastChange),
    stale: lastChange !== null && Date.now() - lastChange.getTime() > staleAfterDays * 86_400_000,
    staleAfterDays,
    fileCount: row.file_count,
    activeEntryCount: row.active_entry_count,
    matchedGameCount: row.matched_game_count,
    unknownPlatformNames: row.unknown_platform_names ?? [],
  };
}

/** Suggested matches on Collection games, best score first. */
export async function listLaunchboxSuggestions(
  pool: Pool,
  options: LaunchboxListOptions
): Promise<LaunchboxReviewList<LaunchboxSuggestion>> {
  const result = await pool.query<
    EntryColumns &
      GameColumns &
      CountColumn & {
        score: string | null;
        matched_via: string | null;
        matched_name: string | null;
      }
  >(
    `
    SELECT ${GAME_COLUMNS}, ${ENTRY_COLUMNS},
           m.score, m.matched_via, m.matched_name, COUNT(*) OVER () AS total
    FROM launchbox_matches m
    JOIN games g ON g.igdb_game_id = m.igdb_game_id AND g.platform_igdb_id = m.platform_igdb_id
    JOIN launchbox_entries e
      ON e.launchbox_game_id = m.launchbox_game_id AND e.removed_at IS NULL
    WHERE m.state = 'suggested'
      AND ${IN_COLLECTION}
      AND NOT (${GAME_EFFECTIVE_PLATFORM} = ANY($2::int[]))
      AND NOT EXISTS (
        SELECT 1 FROM launchbox_matches om
        JOIN games og ON og.igdb_game_id = om.igdb_game_id
          AND og.platform_igdb_id = om.platform_igdb_id
        WHERE om.launchbox_game_id = m.launchbox_game_id AND om.state IN ('auto', 'confirmed')
          AND og.payload->>'listType' = 'collection'
      )
    ORDER BY m.score DESC NULLS LAST, g.payload->>'title', e.title
    LIMIT $1
    `,
    [options.limit, expandPlatformGroups(options.excludePlatformIds)]
  );
  return {
    total: totalOf(result.rows),
    items: result.rows.map((row) => ({
      game: toGame(row),
      entry: toEntry(row),
      score: row.score === null ? null : Number(row.score),
      matchedVia: row.matched_via,
      matchedName: row.matched_name,
    })),
  };
}

/**
 * Matches to missing NAS files on Collection games that have no other counted LaunchBox copy,
 * so the game has lost its only automatic copy.
 */
export async function listLaunchboxFileMissing(
  pool: Pool,
  options: LaunchboxListOptions
): Promise<LaunchboxReviewList<LaunchboxFileMissingItem>> {
  const result = await pool.query<EntryColumns & GameColumns & CountColumn>(
    `
    SELECT ${GAME_COLUMNS}, ${ENTRY_COLUMNS}, COUNT(*) OVER () AS total
    FROM launchbox_matches m
    JOIN games g ON g.igdb_game_id = m.igdb_game_id AND g.platform_igdb_id = m.platform_igdb_id
    JOIN launchbox_entries e
      ON e.launchbox_game_id = m.launchbox_game_id AND e.removed_at IS NULL
    WHERE m.state IN ('auto', 'confirmed')
      AND e.path_kind = 'nas' AND e.file_exists IS FALSE
      AND ${IN_COLLECTION}
      AND NOT (${GAME_EFFECTIVE_PLATFORM} = ANY($2::int[]))
      AND NOT ${COUNTED_MATCH_EXISTS}
    ORDER BY g.payload->>'platform', g.payload->>'title', e.title
    LIMIT $1
    `,
    [options.limit, expandPlatformGroups(options.excludePlatformIds)]
  );
  return {
    total: totalOf(result.rows),
    items: result.rows.map((row) => ({ game: toGame(row), entry: toEntry(row) })),
  };
}

/**
 * Active entries matched to no Collection game, not even as a suggestion. Hidden entries are
 * left out: they are mostly discs of a playlist, which are never matched on their own. So are
 * entries on unknown platforms, which can't be matched to a game (the Source status lists those
 * platforms).
 */
export async function listLaunchboxUnmatchedEntries(
  pool: Pool,
  options: LaunchboxEntrySearchOptions
): Promise<LaunchboxReviewList<LaunchboxReviewEntry>> {
  const result = await pool.query<EntryColumns & CountColumn>(
    `
    SELECT ${ENTRY_COLUMNS}, COUNT(*) OVER () AS total
    FROM launchbox_entries e
    WHERE e.removed_at IS NULL AND NOT e.hidden
      AND NOT (e.platform_igdb_ids <@ $2::int[])
      AND ($3 = '' OR e.title ILIKE $3 OR EXISTS (
        SELECT 1 FROM unnest(e.alternate_names) AS alt(name) WHERE alt.name ILIKE $3
      ))
      AND NOT EXISTS (
        SELECT 1 FROM launchbox_matches m
        JOIN games g ON g.igdb_game_id = m.igdb_game_id AND g.platform_igdb_id = m.platform_igdb_id
        WHERE m.launchbox_game_id = e.launchbox_game_id
          AND m.state IN ('auto', 'confirmed', 'suggested')
          AND ${IN_COLLECTION}
      )
    ORDER BY e.platform_name, e.title
    LIMIT $1
    `,
    [
      options.limit,
      expandPlatformGroups(options.excludePlatformIds),
      toIlikePattern(options.search),
    ]
  );
  return { total: totalOf(result.rows), items: result.rows.map(toEntry) };
}

/**
 * Collection games an entry could be matched to by hand: those on the entry's platform group
 * (custom platform included) not already matched to it, closest title first. Null when the
 * entry isn't active.
 */
export async function listLaunchboxCandidateGames(
  pool: Pool,
  launchboxGameId: string,
  options: { search: string; limit: number }
): Promise<{ entry: LaunchboxReviewEntry; items: LaunchboxCandidateGame[] } | null> {
  const entryResult = await pool.query<EntryColumns & { platform_igdb_ids: number[] }>(
    `SELECT ${ENTRY_COLUMNS}, e.platform_igdb_ids
     FROM launchbox_entries e WHERE e.launchbox_game_id = $1 AND e.removed_at IS NULL`,
    [launchboxGameId]
  );
  const entryRow = entryResult.rows.at(0);
  if (!entryRow) {
    return null;
  }

  // The search runs in SQL so every game on the platform is searched; ranking by title
  // similarity needs the JS scorer, so it runs on the rows that pass.
  const games = await pool.query<GameColumns & { rejected: boolean }>(
    `
    SELECT ${GAME_COLUMNS},
           EXISTS (
             SELECT 1 FROM launchbox_matches r
             WHERE r.igdb_game_id = g.igdb_game_id AND r.platform_igdb_id = g.platform_igdb_id
               AND r.launchbox_game_id = $2 AND r.state = 'rejected'
           ) AS rejected
    FROM games g
    WHERE ${IN_COLLECTION}
      AND (g.platform_igdb_id = ANY($1::int[]) OR ${GAME_EFFECTIVE_PLATFORM} = ANY($1::int[]))
      AND ($3 = '' OR g.payload->>'title' ILIKE $3 OR g.payload->>'customTitle' ILIKE $3)
      AND NOT EXISTS (
        SELECT 1 FROM launchbox_matches m
        WHERE m.igdb_game_id = g.igdb_game_id AND m.platform_igdb_id = g.platform_igdb_id
          AND m.launchbox_game_id = $2 AND m.state IN ('auto', 'confirmed')
      )
    `,
    [
      expandPlatformGroups(entryRow.platform_igdb_ids),
      launchboxGameId,
      toIlikePattern(options.search),
    ]
  );

  const items = games.rows
    .map((row) => ({
      ...toGame(row),
      score: Math.max(
        ...[row.game_title, row.custom_title]
          .filter((title): title is string => Boolean(title))
          .map((title) => scoreRomTitleMatch(entryRow.entry_title, title)),
        0
      ),
      rejected: row.rejected,
    }))
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, options.limit);

  return { entry: toEntry(entryRow), items };
}

/**
 * LaunchBox entries a Collection game could be matched to by hand, from the game's page: active,
 * visible entries on the game's platform group (custom platform included) that don't already
 * count for it, closest name first (title or alternate name). Entries that already count for
 * other games are offered too, with those games listed, since one entry can hold a bundle.
 * Hidden entries are left out, as on the Unmatched list (they are mostly playlist discs).
 * Null when the game isn't in the Collection.
 */
export async function listLaunchboxCandidateEntries(
  pool: Pool,
  game: { igdbGameId: string; platformIgdbId: number },
  options: { search: string; limit: number }
): Promise<{ game: LaunchboxReviewGame; items: LaunchboxCandidateEntry[] } | null> {
  const gameResult = await pool.query<GameColumns & { effective_platform_igdb_id: number }>(
    `SELECT ${GAME_COLUMNS}, ${GAME_EFFECTIVE_PLATFORM} AS effective_platform_igdb_id
     FROM games g
     WHERE g.igdb_game_id = $1 AND g.platform_igdb_id = $2 AND ${IN_COLLECTION}`,
    [game.igdbGameId, game.platformIgdbId]
  );
  const gameRow = gameResult.rows.at(0);
  if (!gameRow) {
    return null;
  }

  // Scoring needs the JS scorer, so every entry on the platform group that passes the search is
  // read; the other games an entry counts for are looked up only for the entries kept.
  const entries = await pool.query<
    EntryColumns & { alternate_names: string[] | null; rejected: boolean }
  >(
    `
    SELECT ${ENTRY_COLUMNS}, e.alternate_names,
           EXISTS (
             SELECT 1 FROM launchbox_matches r
             WHERE r.launchbox_game_id = e.launchbox_game_id
               AND r.igdb_game_id = $2 AND r.platform_igdb_id = $3 AND r.state = 'rejected'
           ) AS rejected
    FROM launchbox_entries e
    WHERE e.removed_at IS NULL AND NOT e.hidden
      AND e.platform_igdb_ids && $1::int[]
      AND ($4 = '' OR e.title ILIKE $4 OR EXISTS (
        SELECT 1 FROM unnest(e.alternate_names) AS alt(name) WHERE alt.name ILIKE $4
      ))
      AND NOT EXISTS (
        SELECT 1 FROM launchbox_matches m
        WHERE m.launchbox_game_id = e.launchbox_game_id
          AND m.igdb_game_id = $2 AND m.platform_igdb_id = $3
          AND m.state IN ('auto', 'confirmed')
      )
    `,
    [
      expandPlatformGroups([gameRow.platform_igdb_id, gameRow.effective_platform_igdb_id]),
      game.igdbGameId,
      game.platformIgdbId,
      toIlikePattern(options.search),
    ]
  );

  const gameTitles = [gameRow.game_title, gameRow.custom_title].filter((title): title is string =>
    Boolean(title)
  );
  const ranked = entries.rows
    .map((row) => {
      const names = [row.entry_title, ...(row.alternate_names ?? [])];
      return {
        row,
        score: Math.max(
          ...names.flatMap((name) => gameTitles.map((title) => scoreRomTitleMatch(name, title))),
          0
        ),
      };
    })
    .sort((a, b) => b.score - a.score || a.row.entry_title.localeCompare(b.row.entry_title))
    .slice(0, options.limit);

  const matchedTo = new Map<string, LaunchboxReviewGame[]>();
  if (ranked.length > 0) {
    const others = await pool.query<GameColumns & { launchbox_game_id: string }>(
      `
      SELECT om.launchbox_game_id, ${GAME_COLUMNS}
      FROM launchbox_matches om
      JOIN games g ON g.igdb_game_id = om.igdb_game_id AND g.platform_igdb_id = om.platform_igdb_id
      WHERE om.launchbox_game_id = ANY($1::text[])
        AND om.state IN ('auto', 'confirmed') AND ${IN_COLLECTION}
      ORDER BY g.payload->>'title', g.igdb_game_id
      `,
      [ranked.map(({ row }) => row.launchbox_game_id)]
    );
    for (const other of others.rows) {
      const list = matchedTo.get(other.launchbox_game_id) ?? [];
      list.push(toGame(other));
      matchedTo.set(other.launchbox_game_id, list);
    }
  }

  const items = ranked.map(({ row, score }) => ({
    ...toEntry(row),
    score,
    rejected: row.rejected,
    matchedTo: matchedTo.get(row.launchbox_game_id) ?? [],
  }));

  return { game: toGame(gameRow), items };
}

function toEntry(row: EntryColumns): LaunchboxReviewEntry {
  const copy = buildLaunchboxSourceCopy({
    launchbox_game_id: row.launchbox_game_id,
    title: row.entry_title,
    application_path: row.application_path,
    path_kind: row.path_kind,
    file_exists: row.file_exists,
    installation_state: row.installation_state,
    source: row.source,
  });
  return {
    id: row.launchbox_game_id,
    title: row.entry_title,
    platformName: row.platform_name,
    kind: copy.kind,
    label: copy.label,
    status: copy.status,
    fileName: copy.fileName ?? null,
    hidden: row.hidden,
  };
}

function toGame(row: GameColumns): LaunchboxReviewGame {
  return {
    igdbGameId: row.igdb_game_id,
    platformIgdbId: row.platform_igdb_id,
    title: row.custom_title?.trim() || row.game_title || row.igdb_game_id,
    platform: row.game_platform,
  };
}

/** The ids plus every platform equivalent to one of them. */
function expandPlatformGroups(platformIds: readonly number[]): number[] {
  return [...new Set(platformIds.flatMap((id) => [...buildEquivalentPlatformIds(id)]))];
}

function totalOf(rows: readonly CountColumn[]): number {
  return rows.length > 0 ? Number(rows[0].total) : 0;
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** A case-insensitive "contains" pattern with LIKE wildcards escaped, or '' for no search. */
function toIlikePattern(search: string): string {
  const trimmed = search.trim();
  return trimmed ? `%${trimmed.replace(/[\\%_]/g, (char) => `\\${char}`)}%` : '';
}
