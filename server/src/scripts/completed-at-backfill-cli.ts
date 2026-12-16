import { createInterface } from 'node:readline';
import {
  extractCompletionArchive,
  planCompletedAtBackfill,
  type CompletionArchive,
  type CurrentGame,
} from '../completed-at-backfill.js';

// One-time backfill of completedAt from the pre-compaction archive, run in the API container.
// The archive lives in the backup container, so the dump is piped between the two (on the NAS):
//
//   1. Extract the dates (reads the dump on stdin, writes JSON to stdout):
//        docker exec <backup container> zcat <archive>/postgres.sql.gz \
//          | docker exec -i <api container> npm run --silent completed-at:backfill -- extract \
//          > completed-at.json
//   2. Dry run against the current library, then apply:
//        docker exec -i <api container> npm run --silent completed-at:backfill -- plan \
//          < completed-at.json
//        ... -- plan --apply < completed-at.json
//
// Only Completed or Replay games without a date get one, and only when the archive shows the
// status change; everything else is reported and left alone.

function readLines(): AsyncIterable<string> {
  return createInterface({ input: process.stdin, crlfDelay: Infinity });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function extract(): Promise<void> {
  const archive = await extractCompletionArchive(readLines());
  const dated = Object.values(archive.games).filter((game) => game.completedAt !== null).length;
  console.error('[completed-at] extracted', {
    maxEventId: archive.maxEventId,
    games: Object.keys(archive.games).length,
    withCompletionDate: dated,
  });
  process.stdout.write(`${JSON.stringify(archive)}\n`);
}

async function plan(apply: boolean): Promise<void> {
  const input = (await readStdin()).trim();
  if (!input) {
    // Usually `docker exec` without -i, which passes no stdin.
    throw new Error('No extract on stdin: pipe in the extract output (docker exec needs -i).');
  }
  const archive = JSON.parse(input) as CompletionArchive;
  // Loaded here so extract runs without database settings.
  const [{ config }, { createPool }, { applyGamePayloadPatch }] = await Promise.all([
    import('../config.js'),
    import('../db.js'),
    import('../game-payload-patch.js'),
  ]);
  const pool = await createPool(config.postgresUrl, { migrate: false });

  try {
    const { rows } = await pool.query<{
      igdb_game_id: string;
      platform_igdb_id: number;
      payload: Record<string, unknown>;
    }>(
      `SELECT igdb_game_id, platform_igdb_id, payload FROM games
       WHERE payload->>'status' IN ('completed', 'replay')`
    );
    const games: CurrentGame[] = rows.map((row) => ({
      igdbGameId: row.igdb_game_id,
      platformIgdbId: row.platform_igdb_id,
      payload: row.payload,
    }));
    const result = planCompletedAtBackfill(archive, games);

    console.info('[completed-at] plan', {
      toDate: result.updates.length,
      ...Object.fromEntries(
        Object.entries(result.skipped).map(([reason, skipped]) => [reason, skipped.length])
      ),
    });
    for (const update of result.updates) {
      console.info(`  date ${update.completedAt.slice(0, 10)}  ${update.title}`);
    }
    for (const { title, status } of result.skipped.statusChangedSinceArchive) {
      console.info(`  no date (status changed since the archive, now ${status})  ${title}`);
    }

    if (!apply) {
      console.info('[completed-at] dry run: nothing written. Re-run with --apply to backfill.');
      return;
    }
    for (const update of result.updates) {
      await applyGamePayloadPatch(pool, update.igdbGameId, update.platformIgdbId, {
        completedAt: update.completedAt,
      });
    }
    console.info(`[completed-at] dated ${String(result.updates.length)} games.`);
  } finally {
    await pool.end();
  }
}

const [command, ...flags] = process.argv.slice(2);
if (command === 'extract') {
  await extract();
} else if (command === 'plan') {
  await plan(flags.includes('--apply'));
} else {
  console.error('Usage: completed-at:backfill -- extract | plan [--apply]');
  process.exitCode = 1;
}
