import type { Pool } from 'pg';
import { config } from '../config.js';
import { createPool } from '../db.js';
import {
  clearLaunchboxMatchDecision,
  setLaunchboxMatchDecision,
  type LaunchboxMatchPair,
} from '../launchbox/decisions.js';
import { resendLaunchboxSourceCopies } from '../launchbox/copies.js';
import { runConfiguredLaunchboxScan } from '../launchbox/job.js';

type Flags = Record<string, string | undefined>;

const LIST_VIEWS = ['unmatched', 'review', 'launchboxOnly', 'fileMissing'] as const;
type ListView = (typeof LIST_VIEWS)[number];

function parseArgs(argv: string[]): { command: string; flags: Flags } {
  const flags: Flags = {};
  for (const arg of argv.slice(1)) {
    const match = /^--([a-zA-Z0-9]+)(?:=(.*))?$/.exec(arg);
    if (match) {
      flags[match[1]] = match.at(2) ?? 'true';
    }
  }
  return { command: argv[0] ?? '', flags };
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function runSummary(pool: Pool): Promise<void> {
  const state = await pool.query<Record<string, unknown>>(
    `SELECT last_scan_at, last_scan_status, last_scan_error, last_full_scan_at,
            last_source_change_at, file_count, active_entry_count, matched_game_count,
            unknown_platform_names
     FROM launchbox_source_state WHERE id = 1`
  );
  const row = state.rows.at(0);
  if (!row) {
    console.log('No LaunchBox scan has run yet.');
    return;
  }
  console.log('Source state:', row);

  const lastChange = row['last_source_change_at'];
  if (lastChange instanceof Date) {
    const ageDays = (Date.now() - lastChange.getTime()) / 86_400_000;
    if (ageDays > config.launchboxStaleAfterDays) {
      console.log(
        `WARNING: LaunchBox data last changed ${ageDays.toFixed(1)} days ago. Is Syncthing still syncing?`
      );
    }
  }

  const perPlatform = await pool.query<{
    platform_igdb_id: number;
    platform: string | null;
    total: string;
    auto: string;
    suggested: string;
  }>(
    `
    SELECT g.platform_igdb_id,
           MAX(g.payload->>'platform') AS platform,
           COUNT(*) AS total,
           COUNT(*) FILTER (WHERE m.has_auto) AS auto,
           COUNT(*) FILTER (WHERE NOT COALESCE(m.has_auto, FALSE) AND m.has_suggested) AS suggested
    FROM games g
    LEFT JOIN (
      SELECT igdb_game_id, platform_igdb_id,
             BOOL_OR(state IN ('auto', 'confirmed')) AS has_auto,
             BOOL_OR(state = 'suggested') AS has_suggested
      FROM launchbox_matches
      GROUP BY igdb_game_id, platform_igdb_id
    ) m ON m.igdb_game_id = g.igdb_game_id AND m.platform_igdb_id = g.platform_igdb_id
    WHERE g.payload->>'listType' = 'collection'
    GROUP BY g.platform_igdb_id
    ORDER BY COUNT(*) DESC
    `
  );

  console.log('\nCollection by platform (total | matched | review | unmatched):');
  let totals = { total: 0, auto: 0, suggested: 0 };
  for (const platform of perPlatform.rows) {
    const total = Number(platform.total);
    const auto = Number(platform.auto);
    const suggested = Number(platform.suggested);
    totals = {
      total: totals.total + total,
      auto: totals.auto + auto,
      suggested: totals.suggested + suggested,
    };
    console.log(
      `  ${(platform.platform ?? String(platform.platform_igdb_id)).padEnd(40)} ${String(total).padStart(5)} | ${String(auto).padStart(5)} | ${String(suggested).padStart(4)} | ${String(total - auto - suggested).padStart(4)}`
    );
  }
  console.log(
    `  ${'Total'.padEnd(40)} ${String(totals.total).padStart(5)} | ${String(totals.auto).padStart(5)} | ${String(totals.suggested).padStart(4)} | ${String(totals.total - totals.auto - totals.suggested).padStart(4)}`
  );
}

async function runScan(pool: Pool, flags: Flags): Promise<void> {
  const summary = await runConfiguredLaunchboxScan(pool, { force: flags['force'] === 'true' });
  console.log(JSON.stringify(summary, null, 2));
}

async function runList(pool: Pool, flags: Flags): Promise<void> {
  const view = (flags['view'] ?? 'unmatched') as ListView;
  if (!LIST_VIEWS.includes(view)) {
    throw new Error(`Unknown --view. Use one of: ${LIST_VIEWS.join(', ')}`);
  }
  const limit = parsePositiveInt(flags['limit'], 200);
  const platform = parsePositiveInt(flags['platform'], 0);

  const queries: Record<ListView, string> = {
    unmatched: `
      SELECT g.payload->>'platform' AS platform, g.payload->>'title' AS title,
             g.igdb_game_id, g.platform_igdb_id
      FROM games g
      WHERE g.payload->>'listType' = 'collection'
        AND ($2 = 0 OR g.platform_igdb_id = $2)
        AND NOT EXISTS (
          SELECT 1 FROM launchbox_matches m
          WHERE m.igdb_game_id = g.igdb_game_id AND m.platform_igdb_id = g.platform_igdb_id
            AND m.state IN ('auto', 'confirmed', 'suggested')
        )
      ORDER BY 1, 2
      LIMIT $1`,
    review: `
      SELECT g.payload->>'platform' AS platform, g.payload->>'title' AS title,
             e.title AS launchbox_title, e.platform_name AS launchbox_platform,
             m.score, m.matched_via, m.matched_name, m.igdb_game_id, m.platform_igdb_id,
             m.launchbox_game_id
      FROM launchbox_matches m
      JOIN games g ON g.igdb_game_id = m.igdb_game_id AND g.platform_igdb_id = m.platform_igdb_id
      LEFT JOIN launchbox_entries e ON e.launchbox_game_id = m.launchbox_game_id
      WHERE m.state = 'suggested' AND ($2 = 0 OR m.platform_igdb_id = $2)
      ORDER BY m.score DESC
      LIMIT $1`,
    launchboxOnly: `
      SELECT e.platform_name, e.title, e.source, e.path_kind, e.installation_state,
             e.launchbox_game_id
      FROM launchbox_entries e
      WHERE e.removed_at IS NULL
        AND ($2 = 0 OR $2 = ANY(e.platform_igdb_ids))
        AND NOT EXISTS (
          SELECT 1 FROM launchbox_matches m
          WHERE m.launchbox_game_id = e.launchbox_game_id
            AND m.state IN ('auto', 'confirmed', 'suggested')
        )
      ORDER BY 1, 2
      LIMIT $1`,
    fileMissing: `
      SELECT e.platform_name, e.title, e.application_path, e.file_checked_at, e.launchbox_game_id
      FROM launchbox_entries e
      WHERE e.removed_at IS NULL AND e.path_kind = 'nas' AND e.file_exists = FALSE
        AND ($2 = 0 OR $2 = ANY(e.platform_igdb_ids))
      ORDER BY 1, 2
      LIMIT $1`,
  };

  const result = await pool.query(queries[view], [limit, platform]);
  console.table(result.rows);
  console.log(`${String(result.rowCount ?? 0)} row(s), limit ${String(limit)}`);
}

function readPair(flags: Flags): LaunchboxMatchPair {
  const igdbGameId = flags['game'] ?? '';
  const platform = flags['platform'] ?? '';
  const platformIgdbId = /^\d+$/.test(platform) ? Number.parseInt(platform, 10) : 0;
  const launchboxGameId = flags['entry'] ?? '';
  if (!/^\d+$/.test(igdbGameId) || platformIgdbId === 0 || !launchboxGameId) {
    throw new Error(
      'Pass --game=<igdbGameId> --platform=<platformIgdbId> --entry=<launchboxGameId>'
    );
  }
  return { igdbGameId, platformIgdbId, launchboxGameId };
}

async function runDecision(
  pool: Pool,
  flags: Flags,
  decision: 'confirmed' | 'rejected'
): Promise<void> {
  const pair = readPair(flags);
  const target = await setLaunchboxMatchDecision(pool, pair, decision);
  console.log(
    `Marked ${decision}: "${target.gameTitle}" ↔ "${target.entryTitle}" (${target.entryPlatformName}). The game's copies are updated; counts update on the next scan (run \`scan\` to update them now).`
  );
}

async function runClear(pool: Pool, flags: Flags): Promise<void> {
  const cleared = await clearLaunchboxMatchDecision(pool, readPair(flags));
  console.log(
    cleared
      ? "Decision removed. The game's copies are updated; the next scan matches this pair automatically again."
      : 'No confirmed or rejected decision for that pair.'
  );
}

async function runMatches(pool: Pool, flags: Flags): Promise<void> {
  const igdbGameId = flags['game'] ?? '';
  if (!/^\d+$/.test(igdbGameId)) {
    throw new Error('Pass --game=<igdbGameId> [--platform=<platformIgdbId>]');
  }
  const platform = parsePositiveInt(flags['platform'], 0);
  const result = await pool.query(
    `
    SELECT m.platform_igdb_id, m.state, m.tier, m.score, m.matched_via,
           e.title AS launchbox_title, e.platform_name AS launchbox_platform,
           CASE WHEN e.launchbox_game_id IS NULL THEN 'missing'
                WHEN e.removed_at IS NOT NULL THEN 'removed'
                ELSE 'active' END AS entry_status,
           m.launchbox_game_id
    FROM launchbox_matches m
    LEFT JOIN launchbox_entries e ON e.launchbox_game_id = m.launchbox_game_id
    WHERE m.igdb_game_id = $1 AND ($2 = 0 OR m.platform_igdb_id = $2)
    ORDER BY m.platform_igdb_id, m.state, e.title
    `,
    [igdbGameId, platform]
  );
  console.table(result.rows);
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  // The worker this runs in has already migrated; migrating again waits ~a minute on its locks.
  const pool = await createPool(config.postgresUrl, { migrate: false });

  try {
    switch (command) {
      case 'summary':
        await runSummary(pool);
        break;
      case 'scan':
        await runScan(pool, flags);
        break;
      case 'list':
        await runList(pool, flags);
        break;
      case 'matches':
        await runMatches(pool, flags);
        break;
      case 'confirm':
        await runDecision(pool, flags, 'confirmed');
        break;
      case 'reject':
        await runDecision(pool, flags, 'rejected');
        break;
      case 'clear':
        await runClear(pool, flags);
        break;
      case 'resend-copies':
        console.log(
          `Sent LaunchBox copies again for ${String(await resendLaunchboxSourceCopies(pool))} games.`
        );
        break;
      default:
        console.error(
          [
            'Usage: launchbox:report <command>',
            '  summary',
            '  scan [--force]',
            '  list [--view=unmatched|review|launchboxOnly|fileMissing] [--platform=<igdbId>] [--limit=<n>]',
            '  matches --game=<igdbGameId> [--platform=<igdbId>]',
            '  confirm|reject|clear --game=<igdbGameId> --platform=<igdbId> --entry=<launchboxGameId>',
            '  resend-copies   (once, after every device runs a build with the Copies section)',
          ].join('\n')
        );
        process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
