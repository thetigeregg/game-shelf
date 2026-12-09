import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Pool } from 'pg';
import { parseLaunchboxPathMap } from './paths.js';
import {
  buildLaunchboxFilesFingerprint,
  checkPathExists,
  isLaunchboxPlatformXmlFile,
  LaunchboxScanAbortedError,
  runLaunchboxScan,
  type LaunchboxScanOptions,
} from './scan.js';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

interface FakeState {
  files_fingerprint: string | null;
  last_full_scan_at: Date | string | null;
  active_entry_count: number | null;
}

class FakePool {
  readonly queries: RecordedQuery[] = [];
  state: FakeState | null = null;
  games: Array<Record<string, unknown>> = [];
  decisions: Array<Record<string, unknown>> = [];
  storedEntries: Array<Record<string, unknown>> = [];
  storedMatches: Array<Record<string, unknown>> = [];
  failOn: RegExp | null = null;
  released = 0;

  query(sql: string, params: unknown[] = []) {
    this.queries.push({ sql, params });
    if (this.failOn?.test(sql)) {
      return Promise.reject(new Error('query failed'));
    }
    if (sql.includes('FROM launchbox_source_state')) {
      return Promise.resolve({ rows: this.state ? [this.state] : [], rowCount: 0 });
    }
    if (sql.includes('FROM games')) {
      return Promise.resolve({ rows: this.games, rowCount: this.games.length });
    }
    if (sql.includes('FROM launchbox_entries WHERE removed_at IS NULL')) {
      return Promise.resolve({ rows: this.storedEntries, rowCount: this.storedEntries.length });
    }
    if (sql.trim().startsWith('SELECT') && sql.includes("state IN ('auto', 'suggested')")) {
      return Promise.resolve({ rows: this.storedMatches, rowCount: this.storedMatches.length });
    }
    if (sql.includes("state IN ('confirmed', 'rejected')")) {
      return Promise.resolve({ rows: this.decisions, rowCount: this.decisions.length });
    }
    if (sql.includes('SET removed_at')) {
      return Promise.resolve({ rows: [], rowCount: 2 });
    }
    return Promise.resolve({ rows: [], rowCount: 0 });
  }

  connect() {
    return Promise.resolve({
      query: (sql: string, params?: unknown[]) => this.query(sql, params),
      release: () => {
        this.released += 1;
      },
    });
  }

  sqlMatching(pattern: RegExp): RecordedQuery[] {
    return this.queries.filter((query) => pattern.test(query.sql));
  }
}

function xmlFile(games: string, alternates = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n<LaunchBox>${games}${alternates}</LaunchBox>`;
}

function gameXml(fields: Record<string, string>): string {
  return `<Game>${Object.entries(fields)
    .map(([key, value]) => `<${key}>${value}</${key}>`)
    .join('')}</Game>`;
}

async function makeFixture(): Promise<{
  root: string;
  platformsDir: string;
  romsDir: string;
  options: LaunchboxScanOptions;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'launchbox-scan-'));
  const platformsDir = path.join(root, 'Platforms');
  const romsDir = path.join(root, 'roms');
  await fs.mkdir(platformsDir);
  await fs.mkdir(path.join(romsDir, 'snes__pid-19'), { recursive: true });
  await fs.writeFile(path.join(romsDir, 'snes__pid-19', 'Brain Lord (USA).sfc'), 'rom');

  await fs.writeFile(
    path.join(platformsDir, 'Super Nintendo Entertainment System.xml'),
    '﻿' +
      xmlFile(
        gameXml({
          ID: 'snes-1',
          Title: 'Brain Lord',
          Platform: 'Super Nintendo Entertainment System',
          ApplicationPath: '\\\\nas-host\\share\\roms\\snes__pid-19\\Brain Lord (USA).sfc',
        }) +
          gameXml({
            ID: 'snes-2',
            Title: 'Missing Game',
            Platform: 'Super Nintendo Entertainment System',
            ApplicationPath: '\\\\nas-host\\share\\roms\\snes__pid-19\\Missing (USA).sfc',
          })
      )
  );
  await fs.writeFile(
    path.join(platformsDir, 'Windows.xml'),
    xmlFile(
      gameXml({
        ID: 'win-1',
        Title: 'Half-Life 2',
        Platform: 'Windows',
        ApplicationPath: 'steam://rungameid/220',
        Source: 'Steam',
      }) +
        gameXml({ ID: 'snes-1', Title: 'Duplicate id', Platform: 'Windows' }) +
        gameXml({ ID: 'odd-1', Title: 'Odd', Platform: 'Odd Console', ApplicationPath: '' })
    )
  );
  // Syncthing artifacts must be ignored.
  await fs.writeFile(path.join(platformsDir, 'Windows.sync-conflict-20261208-1.xml'), 'broken');
  await fs.writeFile(path.join(platformsDir, '.syncthing.Windows.xml.tmp'), 'broken');
  await fs.writeFile(path.join(platformsDir, 'notes.txt'), 'ignored');

  return {
    root,
    platformsDir,
    romsDir,
    options: {
      platformsDir,
      pathMappings: parseLaunchboxPathMap(`\\\\nas-host\\share\\roms=${romsDir}`),
      maxEntryDropRatio: 0.5,
      now: new Date('2026-12-08T12:00:00Z'),
    },
  };
}

function collectionGames(): Array<Record<string, unknown>> {
  return [
    {
      igdb_game_id: '100',
      platform_igdb_id: 58,
      title: 'Brain Lord',
      custom_title: null,
      custom_platform_igdb_id: null,
    },
    {
      igdb_game_id: '200',
      platform_igdb_id: 6,
      title: 'Half-Life 2',
      custom_title: null,
      custom_platform_igdb_id: null,
    },
    {
      igdb_game_id: '300',
      platform_igdb_id: 8,
      title: 'Not In LaunchBox',
      custom_title: null,
      custom_platform_igdb_id: '8',
    },
  ];
}

void test('isLaunchboxPlatformXmlFile skips Syncthing artifacts and non-XML files', () => {
  assert.equal(isLaunchboxPlatformXmlFile('Sony Playstation 2.xml'), true);
  assert.equal(isLaunchboxPlatformXmlFile('Windows.XML'), true);
  assert.equal(isLaunchboxPlatformXmlFile('Windows.sync-conflict-20261208-123456-ABC.xml'), false);
  assert.equal(isLaunchboxPlatformXmlFile('.syncthing.Windows.xml.tmp'), false);
  assert.equal(isLaunchboxPlatformXmlFile('~syncthing~Windows.xml'), false);
  assert.equal(isLaunchboxPlatformXmlFile('Windows.xml.bak'), false);
});

void test('buildLaunchboxFilesFingerprint ignores order and changes with size or mtime', () => {
  const a = { name: 'a.xml', size: 1, mtimeMs: 10.7 };
  const b = { name: 'b.xml', size: 2, mtimeMs: 20 };
  assert.equal(buildLaunchboxFilesFingerprint([a, b]), buildLaunchboxFilesFingerprint([b, a]));
  assert.notEqual(
    buildLaunchboxFilesFingerprint([a, b]),
    buildLaunchboxFilesFingerprint([a, { ...b, size: 3 }])
  );
  assert.notEqual(
    buildLaunchboxFilesFingerprint([a, b]),
    buildLaunchboxFilesFingerprint([a, { ...b, mtimeMs: 21 }])
  );
});

void test('checkPathExists reports existing and missing paths', async () => {
  const { root } = await makeFixture();
  assert.equal(await checkPathExists(root), true);
  assert.equal(await checkPathExists(path.join(root, 'nope')), false);
  assert.equal(await checkPathExists(path.join(root, 'Platforms', 'Windows.xml', 'child')), false);
});

void test('checkPathExists ignores case like the SMB share LaunchBox reads from', async () => {
  const { romsDir } = await makeFixture();
  assert.equal(
    await checkPathExists(path.join(romsDir, 'SNES__PID-19', 'brain lord (usa).SFC')),
    true
  );
  assert.equal(await checkPathExists(path.join(romsDir, 'SNES__PID-19', 'Other (USA).sfc')), false);
});

void test('runLaunchboxScan snapshots entries, checks files, and stores matches', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.games = collectionGames();

  const summary = await runLaunchboxScan(pool as unknown as Pool, options);

  assert.equal(summary.status, 'success');
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.entryCount, 4);
  assert.equal(summary.duplicateEntryCount, 1);
  assert.equal(summary.removedEntryCount, 2);
  assert.deepEqual(summary.pathKinds, { nas: 2, unmapped: 0, store: 1, pc: 0, empty: 1 });
  assert.equal(summary.nasFilesMissing, 1);
  assert.deepEqual(summary.unknownPlatformNames, ['Odd Console']);
  assert.equal(summary.collectionGameCount, 3);
  assert.equal(summary.matchedGameCount, 2);
  assert.equal(summary.suggestedGameCount, 0);
  assert.deepEqual(summary.tiers, { exact: 2, romanization: 0, strong: 0, review: 0 });

  const transaction = pool.queries.map((query) => query.sql.trim().split(/\s+/)[0]);
  assert.ok(transaction.includes('BEGIN'));
  assert.equal(pool.sqlMatching(/pg_advisory_xact_lock/).length, 1);
  const lockIndex = pool.queries.findIndex((query) => query.sql.includes('pg_advisory_xact_lock'));
  const decisionsIndex = pool.queries.findIndex((query) =>
    query.sql.includes("state IN ('confirmed', 'rejected')")
  );
  assert.ok(decisionsIndex > lockIndex, 'decisions are read under the scan lock');
  assert.ok(transaction.includes('COMMIT'));
  assert.equal(pool.released, 1);

  const [upsert] = pool.sqlMatching(/INSERT INTO launchbox_entries/);
  const upserted = JSON.parse(String(upsert.params[0])) as Array<Record<string, unknown>>;
  const byId = new Map(upserted.map((row) => [row['id'], row]));
  assert.equal(byId.get('snes-1')?.['file_exists'], true);
  assert.equal(byId.get('snes-1')?.['title'], 'Brain Lord');
  assert.deepEqual(byId.get('snes-1')?.['platform_igdb_ids'], [19]);
  assert.equal(byId.get('snes-2')?.['file_exists'], false);
  assert.equal(byId.get('win-1')?.['path_kind'], 'store');
  assert.equal(byId.get('win-1')?.['file_exists'], null);
  assert.match(upsert.sql, /CASE WHEN r\.file_exists IS NOT NULL/);

  assert.equal(pool.sqlMatching(/DELETE FROM launchbox_matches/).length, 1);
  const [matchInsert] = pool.sqlMatching(/INSERT INTO launchbox_matches/);
  const matches = JSON.parse(String(matchInsert.params[0])) as Array<Record<string, unknown>>;
  assert.deepEqual(
    matches.map((row) => [row['igdb_game_id'], row['launchbox_game_id'], row['state']]).sort(),
    [
      ['100', 'snes-1', 'auto'],
      ['200', 'win-1', 'auto'],
    ]
  );

  const [success] = pool.sqlMatching(/'success'/);
  assert.equal(success.params[3], 2); // file_count
  assert.equal(success.params[4], 4); // active_entry_count
  assert.equal(success.params[5], 2); // matched_game_count
  assert.deepEqual(success.params[6], ['Odd Console']);
});

void test('runLaunchboxScan skips unchanged files until file checks are due, unless forced', async () => {
  const { options } = await makeFixture();
  const first = new FakePool();
  await runLaunchboxScan(first as unknown as Pool, options);
  const fingerprint = String(first.sqlMatching(/'success'/)[0].params[1]);

  const fresh = new FakePool();
  fresh.state = {
    files_fingerprint: fingerprint,
    last_full_scan_at: new Date('2026-12-08T06:00:00Z'),
    active_entry_count: 4,
  };
  const skipped = await runLaunchboxScan(fresh as unknown as Pool, options);
  assert.equal(skipped.status, 'skipped');
  assert.equal(fresh.sqlMatching(/INSERT INTO launchbox_entries/).length, 0);
  assert.equal(fresh.sqlMatching(/'skipped'/).length, 1);

  const forced = new FakePool();
  forced.state = fresh.state;
  assert.equal(
    (await runLaunchboxScan(forced as unknown as Pool, { ...options, force: true })).status,
    'success'
  );

  const due = new FakePool();
  due.state = { ...fresh.state, last_full_scan_at: '2026-12-07T11:00:00Z' };
  assert.equal((await runLaunchboxScan(due as unknown as Pool, options)).status, 'success');
});

async function assertAborted(
  pool: FakePool,
  options: LaunchboxScanOptions,
  message: RegExp
): Promise<void> {
  await assert.rejects(runLaunchboxScan(pool as unknown as Pool, options), (error: unknown) => {
    assert.ok(error instanceof LaunchboxScanAbortedError);
    assert.match(error.message, message);
    return true;
  });
  const [errorState] = pool.sqlMatching(/'error'/);
  assert.ok(errorState, 'error state is recorded');
  assert.match(String(errorState.params[1]), message);
  assert.equal(pool.sqlMatching(/INSERT INTO launchbox_entries/).length, 0);
}

void test('runLaunchboxScan aborts when the folder is missing or has no platform files', async () => {
  const { root, options } = await makeFixture();
  await assertAborted(
    new FakePool(),
    { ...options, platformsDir: path.join(root, 'missing') },
    /not readable/
  );

  const emptyDir = path.join(root, 'empty');
  await fs.mkdir(emptyDir);
  await assertAborted(
    new FakePool(),
    { ...options, platformsDir: emptyDir },
    /No LaunchBox platform XML/
  );
});

void test('runLaunchboxScan aborts on malformed XML or a library with no games', async () => {
  const { platformsDir, options } = await makeFixture();
  await fs.writeFile(path.join(platformsDir, 'Broken.xml'), '<LaunchBox><Game></LaunchBox>');
  await assertAborted(new FakePool(), options, /Failed to parse Broken\.xml/);

  const { platformsDir: otherDir, options: otherOptions } = await makeFixture();
  for (const name of await fs.readdir(otherDir)) {
    await fs.rm(path.join(otherDir, name));
  }
  await fs.writeFile(path.join(otherDir, 'Empty.xml'), '<LaunchBox></LaunchBox>');
  await assertAborted(new FakePool(), otherOptions, /contain no games/);
});

void test('runLaunchboxScan aborts when the entry count drops too far', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.state = { files_fingerprint: 'old', last_full_scan_at: null, active_entry_count: 100 };
  await assertAborted(pool, options, /dropped from 100 to 4/);
});

void test('runLaunchboxScan aborts when a mapped folder is missing or empty', async () => {
  const { root, romsDir, options } = await makeFixture();
  await assertAborted(
    new FakePool(),
    {
      ...options,
      pathMappings: parseLaunchboxPathMap(`\\\\nas-host\\share\\roms=${path.join(root, 'gone')}`),
    },
    /is not readable/
  );

  await fs.rm(romsDir, { recursive: true });
  await fs.mkdir(romsDir);
  await assertAborted(new FakePool(), options, /is empty/);
});

void test('runLaunchboxScan rolls back when a write fails', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.games = collectionGames();
  pool.failOn = /INSERT INTO launchbox_matches/;

  await assert.rejects(runLaunchboxScan(pool as unknown as Pool, options), /query failed/);
  assert.equal(pool.sqlMatching(/^ROLLBACK$/).length, 1);
  assert.equal(pool.sqlMatching(/^COMMIT$/).length, 0);
  assert.equal(pool.released, 1);
  assert.equal(pool.sqlMatching(/'error'/).length, 1);
});

void test('runLaunchboxScan excludes rejected pairs from the stored matches', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.games = collectionGames();
  pool.decisions = [
    { igdb_game_id: '200', platform_igdb_id: 6, launchbox_game_id: 'win-1', state: 'rejected' },
  ];

  const summary = await runLaunchboxScan(pool as unknown as Pool, options);
  assert.equal(summary.matchedGameCount, 1);
  const [matchInsert] = pool.sqlMatching(/INSERT INTO launchbox_matches/);
  const matches = JSON.parse(String(matchInsert.params[0])) as Array<Record<string, unknown>>;
  assert.deepEqual(
    matches.map((row) => row['launchbox_game_id']),
    ['snes-1']
  );
});

void test('runLaunchboxScan counts games with a confirmed match as matched', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.games = collectionGames();
  pool.decisions = [
    { igdb_game_id: '300', platform_igdb_id: 8, launchbox_game_id: 'odd-1', state: 'confirmed' },
  ];

  const summary = await runLaunchboxScan(pool as unknown as Pool, options);
  assert.equal(summary.matchedGameCount, 3);
  assert.equal(summary.suggestedGameCount, 0);
});

void test('runLaunchboxScan rematches the stored snapshot when the files are unchanged', async () => {
  const { options } = await makeFixture();
  const first = new FakePool();
  await runLaunchboxScan(first as unknown as Pool, options);
  const fingerprint = String(first.sqlMatching(/'success'/)[0].params[1]);

  const pool = new FakePool();
  pool.state = {
    files_fingerprint: fingerprint,
    last_full_scan_at: new Date('2026-12-08T06:00:00Z'),
    active_entry_count: 1,
  };
  pool.storedEntries = [
    {
      launchbox_game_id: 'snes-1',
      title: 'Brain Lord',
      alternate_names: [],
      platform_igdb_ids: [19],
      application_path: '',
      path_kind: 'nas',
      file_exists: false,
      hidden: false,
    },
  ];
  // A game added to the Collection since the last full scan gets matched without new XML.
  pool.games = collectionGames();

  const summary = await runLaunchboxScan(pool as unknown as Pool, options);
  assert.equal(summary.status, 'skipped');
  assert.equal(summary.entryCount, 1);
  assert.equal(summary.nasFilesMissing, 1);
  assert.equal(summary.matchedGameCount, 1);
  assert.equal(summary.matchesChanged, true);
  assert.equal(pool.sqlMatching(/DELETE FROM launchbox_matches/).length, 1);
  assert.equal(pool.sqlMatching(/'skipped'/)[0].params[1], 1);

  // Same matches already stored: nothing is rewritten.
  const unchanged = new FakePool();
  unchanged.state = pool.state;
  unchanged.storedEntries = pool.storedEntries;
  unchanged.games = pool.games;
  unchanged.storedMatches = [
    {
      igdb_game_id: '100',
      platform_igdb_id: 58,
      launchbox_game_id: 'snes-1',
      state: 'auto',
      tier: 'exact',
      score: '1',
      matched_via: 'title',
      matched_name: 'Brain Lord',
    },
  ];
  const again = await runLaunchboxScan(unchanged as unknown as Pool, options);
  assert.equal(again.matchesChanged, false);
  assert.equal(unchanged.sqlMatching(/DELETE FROM launchbox_matches/).length, 0);
});

void test('runLaunchboxScan leaves hidden discs of a visible playlist out of matching', async () => {
  const { options } = await makeFixture();
  const first = new FakePool();
  await runLaunchboxScan(first as unknown as Pool, options);
  const fingerprint = String(first.sqlMatching(/'success'/)[0].params[1]);

  const pool = new FakePool();
  pool.state = {
    files_fingerprint: fingerprint,
    last_full_scan_at: new Date('2026-12-08T06:00:00Z'),
    active_entry_count: 3,
  };
  const stored = (id: string, title: string, file: string, hidden: boolean) => ({
    launchbox_game_id: id,
    title,
    alternate_names: [],
    platform_igdb_ids: [19],
    application_path: `\\\\nas\\Games\\roms\\snes\\Brain Lord\\${file}`,
    path_kind: 'nas',
    file_exists: true,
    hidden,
  });
  pool.storedEntries = [
    stored('playlist', 'Brain Lord', 'Brain Lord.m3u', false),
    stored('disc-1', 'Brain Lord (Disc 1)', 'Brain Lord (Disc 1).chd', true),
    stored('disc-2', 'Brain Lord', 'Brain Lord (Disc 2).chd', true),
  ];
  pool.games = collectionGames();

  await runLaunchboxScan(pool as unknown as Pool, options);
  const [matchInsert] = pool.sqlMatching(/INSERT INTO launchbox_matches/);
  const matches = JSON.parse(String(matchInsert.params[0])) as Array<Record<string, unknown>>;
  assert.deepEqual(
    matches.map((row) => row['launchbox_game_id']),
    ['playlist']
  );
  assert.match(
    pool.sqlMatching(/FROM launchbox_entries WHERE removed_at IS NULL/)[0].sql,
    /hidden/
  );
});

void test('confirmed matches are not duplicated and only count while the game and entry exist', async () => {
  const { options } = await makeFixture();
  const pool = new FakePool();
  pool.games = collectionGames();
  pool.decisions = [
    { igdb_game_id: '100', platform_igdb_id: 58, launchbox_game_id: 'snes-1', state: 'confirmed' },
    // Game no longer in the Collection, and an entry no longer in LaunchBox.
    { igdb_game_id: '999', platform_igdb_id: 8, launchbox_game_id: 'odd-1', state: 'confirmed' },
    { igdb_game_id: '300', platform_igdb_id: 8, launchbox_game_id: 'gone', state: 'confirmed' },
  ];

  const summary = await runLaunchboxScan(pool as unknown as Pool, options);
  assert.equal(summary.matchedGameCount, 2);
  const [matchInsert] = pool.sqlMatching(/INSERT INTO launchbox_matches/);
  const matches = JSON.parse(String(matchInsert.params[0])) as Array<Record<string, unknown>>;
  assert.deepEqual(
    matches.map((row) => row['launchbox_game_id']),
    ['win-1']
  );
});
