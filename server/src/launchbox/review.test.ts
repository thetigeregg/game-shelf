import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { config } from '../config.js';
import {
  listLaunchboxCandidateEntries,
  listLaunchboxCandidateGames,
  listLaunchboxFileMissing,
  listLaunchboxSuggestions,
  listLaunchboxUnmatchedEntries,
  loadLaunchboxSourceStatus,
} from './review.js';

interface Call {
  sql: string;
  params: unknown[];
}

function fakePool(...responses: Record<string, unknown>[][]): { pool: Pool; calls: Call[] } {
  const calls: Call[] = [];
  const pool = {
    query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      return Promise.resolve({ rows: responses.shift() ?? [] });
    },
  } as unknown as Pool;
  return { pool, calls };
}

const ENTRY_ROW = {
  launchbox_game_id: 'lb-1',
  entry_title: 'Brain Lord',
  platform_name: 'Super Nintendo Entertainment System',
  application_path: '\\\\nas\\roms\\snes\\Brain Lord (USA).sfc',
  path_kind: 'nas',
  file_exists: false,
  installation_state: null,
  source: null,
  hidden: false,
};

const GAME_ROW = {
  igdb_game_id: '42',
  platform_igdb_id: 19,
  game_title: 'Brain Lord',
  custom_title: null,
  game_platform: 'Super Nintendo Entertainment System',
};

void test('loadLaunchboxSourceStatus returns null before the first scan', async () => {
  const { pool } = fakePool([]);
  assert.equal(await loadLaunchboxSourceStatus(pool), null);
});

void test('loadLaunchboxSourceStatus flags a source that stopped changing', async () => {
  const original = config.launchboxStaleAfterDays;
  config.launchboxStaleAfterDays = 7;
  try {
    const scanAt = new Date('2026-12-09T10:00:00.000Z');
    const row = {
      last_scan_at: scanAt,
      last_scan_status: 'success',
      last_scan_error: null,
      last_full_scan_at: null,
      last_source_change_at: new Date(Date.now() - 8 * 86_400_000),
      file_count: 40,
      active_entry_count: 1200,
      matched_game_count: 900,
      unknown_platform_names: null,
    };
    const { pool } = fakePool([row]);
    const status = await loadLaunchboxSourceStatus(pool);
    assert.equal(status?.stale, true);
    assert.equal(status.lastScanAt, scanAt.toISOString());
    assert.equal(status.lastFullScanAt, null);
    assert.deepEqual(status.unknownPlatformNames, []);

    const fresh = fakePool([{ ...row, last_source_change_at: new Date() }]);
    assert.equal((await loadLaunchboxSourceStatus(fresh.pool))?.stale, false);
    const never = fakePool([{ ...row, last_source_change_at: null }]);
    assert.equal((await loadLaunchboxSourceStatus(never.pool))?.stale, false);
  } finally {
    config.launchboxStaleAfterDays = original;
  }
});

void test('listLaunchboxSuggestions maps rows and passes the limit and excluded platforms', async () => {
  const { pool, calls } = fakePool([
    {
      ...GAME_ROW,
      ...ENTRY_ROW,
      custom_title: 'Brain Lord (custom)',
      file_exists: true,
      score: '0.72',
      matched_via: 'title',
      matched_name: 'Brain Lord',
      total: '3',
    },
  ]);
  const result = await listLaunchboxSuggestions(pool, { limit: 10, excludePlatformIds: [46, 58] });

  // A manual-only platform also leaves out its equivalents: Super Famicom (58) brings SNES (19).
  assert.equal(calls[0].params[0], 10);
  assert.deepEqual(new Set(calls[0].params[1] as number[]), new Set([46, 58, 19]));
  // An entry already matched to a Collection game isn't suggested for another one.
  assert.match(calls[0].sql, /om\.state IN \('auto', 'confirmed'\)/);
  assert.equal(result.total, 3);
  assert.deepEqual(result.items[0], {
    game: {
      igdbGameId: '42',
      platformIgdbId: 19,
      title: 'Brain Lord (custom)',
      platform: 'Super Nintendo Entertainment System',
    },
    entry: {
      id: 'lb-1',
      title: 'Brain Lord',
      platformName: 'Super Nintendo Entertainment System',
      kind: 'nas',
      label: 'LaunchBox',
      status: 'present',
      fileName: 'Brain Lord (USA).sfc',
      hidden: false,
    },
    score: 0.72,
    matchedVia: 'title',
    matchedName: 'Brain Lord',
  });
});

void test('listLaunchboxSuggestions handles an empty list and a missing score', async () => {
  const empty = fakePool([]);
  assert.deepEqual(
    await listLaunchboxSuggestions(empty.pool, { limit: 5, excludePlatformIds: [] }),
    {
      total: 0,
      items: [],
    }
  );

  const noScore = fakePool([
    { ...GAME_ROW, ...ENTRY_ROW, score: null, matched_via: null, matched_name: null, total: '1' },
  ]);
  const result = await listLaunchboxSuggestions(noScore.pool, { limit: 5, excludePlatformIds: [] });
  assert.equal(result.items[0].score, null);
});

void test('listLaunchboxFileMissing returns the game and its missing entry', async () => {
  const { pool, calls } = fakePool([{ ...GAME_ROW, ...ENTRY_ROW, total: '1' }]);
  const result = await listLaunchboxFileMissing(pool, { limit: 50, excludePlatformIds: [] });

  assert.match(calls[0].sql, /file_exists IS FALSE/);
  assert.deepEqual(calls[0].params, [50, []]);
  assert.equal(result.total, 1);
  assert.equal(result.items[0].game.title, 'Brain Lord');
  assert.equal(result.items[0].entry.status, 'fileMissing');
});

void test('listLaunchboxUnmatchedEntries escapes LIKE wildcards in the search', async () => {
  const store = {
    ...ENTRY_ROW,
    application_path: 'steam://rungameid/597170',
    path_kind: 'store',
    source: 'Steam',
    installation_state: 'Installed',
    total: '1',
  };
  const { pool, calls } = fakePool([store], []);
  const result = await listLaunchboxUnmatchedEntries(pool, {
    limit: 20,
    excludePlatformIds: [],
    search: ' 100%_done ',
  });

  assert.deepEqual(calls[0].params, [20, [], '%100\\%\\_done%']);
  // Only matches to Collection games count; unknown-platform entries ('{}' <@ anything) drop out.
  assert.match(calls[0].sql, /JOIN games g[\s\S]*listType' = 'collection'/);
  assert.match(calls[0].sql, /AND NOT \(e\.platform_igdb_ids <@ \$2::int\[\]\)/);
  assert.doesNotMatch(calls[0].sql, /cardinality/);
  assert.deepEqual(result.items[0], {
    id: 'lb-1',
    title: 'Brain Lord',
    platformName: 'Super Nintendo Entertainment System',
    kind: 'store',
    label: 'Steam',
    status: 'installed',
    fileName: null,
    hidden: false,
  });

  await listLaunchboxUnmatchedEntries(pool, { limit: 20, excludePlatformIds: [], search: '  ' });
  assert.equal(calls[1].params[2], '');
});

void test('listLaunchboxCandidateGames returns null for an inactive entry', async () => {
  const { pool, calls } = fakePool([]);
  assert.equal(await listLaunchboxCandidateGames(pool, 'gone', { search: '', limit: 10 }), null);
  assert.equal(calls.length, 1);
});

void test('listLaunchboxCandidateGames ranks games by title and searches in SQL', async () => {
  const { pool, calls } = fakePool(
    [{ ...ENTRY_ROW, platform_igdb_ids: [19] }],
    [
      { ...GAME_ROW, igdb_game_id: '1', game_title: 'Lufia' },
      { ...GAME_ROW, igdb_game_id: '2', game_title: 'Brain Lord' },
      { ...GAME_ROW, igdb_game_id: '3', game_title: 'Aardvark', custom_title: 'Brain Lords' },
      { ...GAME_ROW, igdb_game_id: '4', game_title: null },
    ]
  );
  const result = await listLaunchboxCandidateGames(pool, 'lb-1', { search: '', limit: 4 });

  // The entry's platform group is expanded: Super Famicom (58) sits with SNES (19).
  assert.deepEqual(new Set(calls[1].params[0] as number[]), new Set([19, 58]));
  assert.equal(calls[1].params[1], 'lb-1');
  assert.deepEqual(
    result?.items.map((item) => item.igdbGameId),
    // Equal scores sort by title; a game with no title falls back to its id.
    ['2', '3', '4', '1']
  );
  assert.equal(result.items[0].score, 1);
  assert.equal(result.entry.id, 'lb-1');

  const searched = fakePool(
    [{ ...ENTRY_ROW, platform_igdb_ids: [19] }],
    [
      { ...GAME_ROW, igdb_game_id: '1', game_title: 'Lufia' },
      { ...GAME_ROW, igdb_game_id: '3', game_title: 'Aardvark', custom_title: 'Brain Lords' },
    ]
  );
  await listLaunchboxCandidateGames(searched.pool, 'lb-1', { search: ' 50%_off ', limit: 10 });
  // The search runs in SQL, on both titles, with LIKE wildcards escaped.
  assert.match(searched.calls[1].sql, /payload->>'customTitle' ILIKE \$3/);
  assert.equal(searched.calls[1].params[2], '%50\\%\\_off%');
  assert.equal(calls[1].params[2], '');
});

void test('listLaunchboxCandidateGames flags pairs that were rejected before', async () => {
  const { pool, calls } = fakePool(
    [{ ...ENTRY_ROW, platform_igdb_ids: [19] }],
    [{ ...GAME_ROW, rejected: true }]
  );
  const result = await listLaunchboxCandidateGames(pool, 'lb-1', { search: '', limit: 5 });
  assert.equal(result?.items[0].rejected, true);
  assert.match(calls[1].sql, /r\.state = 'rejected'/);
});

void test('listLaunchboxCandidateEntries returns null for a game outside the Collection', async () => {
  const { pool, calls } = fakePool([]);
  assert.equal(
    await listLaunchboxCandidateEntries(
      pool,
      { igdbGameId: '42', platformIgdbId: 19 },
      { search: '', limit: 10 }
    ),
    null
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ['42', 19]);
  assert.match(calls[0].sql, /listType' = 'collection'/);
});

void test('listLaunchboxCandidateEntries ranks entries by any name and lists other matches', async () => {
  const { pool, calls } = fakePool(
    [{ ...GAME_ROW, effective_platform_igdb_id: 80 }],
    [
      {
        ...ENTRY_ROW,
        launchbox_game_id: 'lb-far',
        entry_title: 'Lufia',
        alternate_names: null,
        rejected: false,
      },
      {
        ...ENTRY_ROW,
        launchbox_game_id: 'lb-alt',
        entry_title: 'Something Else',
        alternate_names: ['Brain Lord'],
        rejected: true,
      },
    ],
    [
      {
        launchbox_game_id: 'lb-alt',
        igdb_game_id: '7',
        platform_igdb_id: 19,
        game_title: 'Brain Lord Deluxe',
        custom_title: null,
        game_platform: 'Super Nintendo Entertainment System',
      },
    ]
  );
  const result = await listLaunchboxCandidateEntries(
    pool,
    { igdbGameId: '42', platformIgdbId: 19 },
    { search: ' 50%_off ', limit: 10 }
  );

  // Both the stored and the custom platform are expanded to their groups.
  assert.deepEqual(new Set(calls[1].params[0] as number[]), new Set([19, 58, 80, 79]));
  assert.deepEqual(calls[1].params.slice(1), ['42', 19, '%50\\%\\_off%']);
  assert.match(calls[1].sql, /NOT e\.hidden/);
  assert.equal(result?.game.title, 'Brain Lord');
  assert.deepEqual(
    result.items.map((item) => item.id),
    ['lb-alt', 'lb-far']
  );
  assert.equal(result.items[0].score, 1);
  assert.equal(result.items[0].rejected, true);
  assert.equal(result.items[0].fileName, 'Brain Lord (USA).sfc');
  assert.deepEqual(result.items[0].matchedTo, [
    {
      igdbGameId: '7',
      platformIgdbId: 19,
      title: 'Brain Lord Deluxe',
      platform: 'Super Nintendo Entertainment System',
    },
  ]);
  assert.deepEqual(result.items[1].matchedTo, []);
  // Other matches are looked up only for the entries kept, in one query.
  assert.deepEqual(calls[2].params, [['lb-alt', 'lb-far']]);
  assert.equal(calls.length, 3);

  const none = fakePool([{ ...GAME_ROW, effective_platform_igdb_id: 19 }], []);
  const empty = await listLaunchboxCandidateEntries(
    none.pool,
    { igdbGameId: '42', platformIgdbId: 19 },
    { search: '', limit: 10 }
  );
  assert.deepEqual(empty?.items, []);
  assert.equal(none.calls.length, 2);
});
