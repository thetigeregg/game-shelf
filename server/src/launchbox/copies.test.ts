import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  buildLaunchboxSourceCopy,
  canonicalJson,
  resendLaunchboxSourceCopies,
  syncLaunchboxSourceCopies,
  withLaunchboxScanLock,
  type LaunchboxCopyEntryRow,
} from './copies.js';

function entry(overrides: Partial<LaunchboxCopyEntryRow> = {}): LaunchboxCopyEntryRow {
  return {
    launchbox_game_id: 'lb-1',
    title: 'Fallout 3',
    application_path: null,
    path_kind: 'nas',
    file_exists: true,
    installation_state: null,
    source: null,
    ...overrides,
  };
}

void test('buildLaunchboxSourceCopy maps each path kind to a kind, label and status', () => {
  const base = { source: 'launchbox', entryId: 'lb-1', title: 'Fallout 3' };
  assert.deepEqual(buildLaunchboxSourceCopy(entry()), {
    ...base,
    kind: 'nas',
    label: 'LaunchBox',
    status: 'present',
  });
  assert.equal(buildLaunchboxSourceCopy(entry({ file_exists: false })).status, 'fileMissing');
  // A failed check (permissions, I/O) is unknown, never "missing".
  assert.equal(buildLaunchboxSourceCopy(entry({ file_exists: null })).status, 'unverified');
  assert.deepEqual(buildLaunchboxSourceCopy(entry({ path_kind: 'unmapped', file_exists: null })), {
    ...base,
    kind: 'nas',
    label: 'LaunchBox',
    status: 'unverified',
  });
  assert.deepEqual(
    buildLaunchboxSourceCopy(
      entry({ path_kind: 'store', source: 'Steam', installation_state: 'Installed' })
    ),
    { ...base, kind: 'store', label: 'Steam', status: 'installed' }
  );
  assert.deepEqual(
    buildLaunchboxSourceCopy(entry({ path_kind: 'store', source: ' ', installation_state: null })),
    { ...base, kind: 'store', label: 'Store', status: 'owned' }
  );
  // The file name only, never the folder; store links have none.
  assert.equal(
    buildLaunchboxSourceCopy(entry({ application_path: '\\\\nas\\roms\\pc\\Fallout 3.iso' }))
      .fileName,
    'Fallout 3.iso'
  );
  assert.equal(
    'fileName' in
      buildLaunchboxSourceCopy(
        entry({ path_kind: 'store', application_path: 'steam://rungameid/22300' })
      ),
    false
  );
  for (const pathKind of ['pc', 'empty']) {
    assert.deepEqual(buildLaunchboxSourceCopy(entry({ path_kind: pathKind })), {
      ...base,
      kind: 'pc',
      label: 'PC',
      status: 'unverified',
    });
  }
});

void test('canonicalJson ignores object key order but not array order', () => {
  assert.equal(
    canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }),
    canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 })
  );
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  assert.equal(canonicalJson(null), 'null');
});

interface Row {
  igdb_game_id: string;
  platform_igdb_id: number;
  is_collection: boolean;
  current_copies: unknown;
  launchbox_game_id?: string | null;
  title?: string | null;
  application_path?: string | null;
  path_kind?: string | null;
  file_exists?: boolean | null;
  installation_state?: string | null;
  source?: string | null;
}

class FakePool {
  readonly selects: Array<{ sql: string; params: unknown[] }> = [];
  readonly patches: Array<{ params: unknown[] }> = [];
  readonly syncEvents: unknown[][] = [];

  constructor(private readonly rows: Row[]) {}

  query(sql: string, params: unknown[] = []) {
    this.selects.push({ sql, params });
    return Promise.resolve({ rows: this.rows });
  }

  connect() {
    return Promise.resolve({
      query: (sql: string, params: unknown[] = []) => {
        if (sql.includes('UPDATE games')) {
          this.patches.push({ params });
          return Promise.resolve({ rows: [{ payload: { patched: true } }] });
        }
        if (sql.includes('INSERT INTO sync_events')) {
          this.syncEvents.push(params);
        }
        return Promise.resolve({ rows: [] });
      },
      release: () => undefined,
    });
  }
}

const STORED_COPY = {
  // jsonb returns keys in its own order: the comparison must not depend on it.
  kind: 'nas',
  label: 'LaunchBox',
  title: 'Fallout 3',
  source: 'launchbox',
  status: 'present',
  entryId: 'lb-1',
};

void test('syncLaunchboxSourceCopies patches only games whose copies changed', async () => {
  const pool = new FakePool([
    // Unchanged: stored copy equals the derived one.
    {
      igdb_game_id: '1',
      platform_igdb_id: 6,
      is_collection: true,
      current_copies: [STORED_COPY],
      ...entry(),
    },
    // New match: two entries, collected in query order.
    {
      igdb_game_id: '2',
      platform_igdb_id: 6,
      is_collection: true,
      current_copies: null,
      ...entry({
        launchbox_game_id: 'lb-2',
        title: 'Half-Life 2',
        application_path: 'C:\\Games\\Half-Life 2\\hl2.exe',
      }),
    },
    {
      igdb_game_id: '2',
      platform_igdb_id: 6,
      is_collection: true,
      current_copies: null,
      ...entry({
        launchbox_game_id: 'lb-3',
        title: 'Half-Life 2',
        path_kind: 'store',
        source: 'Steam',
      }),
    },
    // Collection game whose match went away: cleared to null.
    {
      igdb_game_id: '3',
      platform_igdb_id: 19,
      is_collection: true,
      current_copies: [STORED_COPY],
      launchbox_game_id: null,
    },
    // Collection game with no copies and no stored value: nothing to write.
    { igdb_game_id: '4', platform_igdb_id: 19, is_collection: true, current_copies: null },
    // Moved to the Wishlist: its copies are cleared even though a match row joined.
    {
      igdb_game_id: '5',
      platform_igdb_id: 19,
      is_collection: false,
      current_copies: [STORED_COPY],
      ...entry(),
    },
    // Stored before copies carried file names: rewritten once to add it.
    {
      igdb_game_id: '6',
      platform_igdb_id: 6,
      is_collection: true,
      current_copies: [STORED_COPY],
      ...entry({ application_path: '\\\\nas\\roms\\pc\\Fallout 3.iso' }),
    },
  ]);

  const patched = await syncLaunchboxSourceCopies(pool as unknown as Pool);

  assert.equal(patched, 4);
  assert.deepEqual(
    pool.patches.map(({ params }) => [
      params[0],
      params[1],
      JSON.parse(params[2] as string) as unknown,
    ]),
    [
      [
        '2',
        6,
        {
          sourceCopies: [
            {
              source: 'launchbox',
              entryId: 'lb-2',
              title: 'Half-Life 2',
              kind: 'nas',
              label: 'LaunchBox',
              status: 'present',
              fileName: 'hl2.exe',
            },
            {
              source: 'launchbox',
              entryId: 'lb-3',
              title: 'Half-Life 2',
              kind: 'store',
              label: 'Steam',
              status: 'owned',
            },
          ],
        },
      ],
      ['3', 19, { sourceCopies: null }],
      ['5', 19, { sourceCopies: null }],
      ['6', 6, { sourceCopies: [{ ...STORED_COPY, fileName: 'Fallout 3.iso' }] }],
    ]
  );
  assert.equal(pool.syncEvents.length, 4);
  assert.deepEqual(pool.selects[0]?.params, []);
  assert.match(pool.selects[0]?.sql ?? '', /m\.state IN \('auto', 'confirmed'\)/);
  assert.match(pool.selects[0]?.sql ?? '', /e\.removed_at IS NULL/);
});

void test('syncLaunchboxSourceCopies can target one game', async () => {
  const pool = new FakePool([]);
  assert.equal(
    await syncLaunchboxSourceCopies(pool as unknown as Pool, {
      igdbGameId: '15',
      platformIgdbId: 6,
    }),
    0
  );
  assert.deepEqual(pool.selects[0]?.params, ['15', 6]);
  assert.match(pool.selects[0]?.sql ?? '', /g\.igdb_game_id = \$1 AND g\.platform_igdb_id = \$2/);
});

void test('resendLaunchboxSourceCopies appends one event per game with copies, changing nothing', async () => {
  const queries: string[] = [];
  const pool = {
    query: (sql: string) => {
      queries.push(sql.replace(/\s+/g, ' '));
      return Promise.resolve({ rows: [], rowCount: 3 });
    },
  };
  assert.equal(await resendLaunchboxSourceCopies(pool as unknown as Pool), 3);
  assert.equal(queries.length, 1);
  assert.match(
    queries[0] ?? '',
    /^ INSERT INTO sync_events .* SELECT 'game', igdb_game_id \|\| '::' \|\| platform_igdb_id::text, 'upsert', payload, NOW\(\) FROM games WHERE jsonb_typeof\(payload -> 'sourceCopies'\) = 'array'/
  );
  assert.doesNotMatch(queries[0] ?? '', /UPDATE games/);
});

class LockPool {
  readonly log: string[] = [];
  failLock = false;
  failUnlock = false;
  destroyed: boolean[] = [];

  connect() {
    return Promise.resolve({
      query: (sql: string) => {
        this.log.push(sql);
        if (
          (this.failLock && sql.includes('pg_advisory_lock(')) ||
          (this.failUnlock && sql.includes('unlock'))
        ) {
          return Promise.reject(new Error('lock_error'));
        }
        return Promise.resolve({ rows: [] });
      },
      release: (destroy?: boolean) => {
        this.destroyed.push(destroy ?? false);
      },
    });
  }
}

void test('withLaunchboxScanLock holds the session lock around the work, even when it fails', async () => {
  const pool = new LockPool();
  assert.equal(
    await withLaunchboxScanLock(pool as unknown as Pool, () => {
      pool.log.push('work');
      return Promise.resolve(7);
    }),
    7
  );
  assert.deepEqual(
    pool.log.map((sql) => sql.replace(/\(.*/, '')),
    ['SELECT pg_advisory_lock', 'work', 'SELECT pg_advisory_unlock']
  );

  await assert.rejects(
    withLaunchboxScanLock(pool as unknown as Pool, () => Promise.reject(new Error('work_failed'))),
    /work_failed/
  );
  assert.equal(pool.log.at(-1)?.startsWith('SELECT pg_advisory_unlock'), true);
  assert.deepEqual(pool.destroyed, [false, false]);
});

void test('withLaunchboxScanLock drops the connection when locking or unlocking fails', async () => {
  const noLock = new LockPool();
  noLock.failLock = true;
  await assert.rejects(withLaunchboxScanLock(noLock as unknown as Pool, () => Promise.resolve(1)));
  assert.deepEqual(noLock.destroyed, [true]);

  const noUnlock = new LockPool();
  noUnlock.failUnlock = true;
  assert.equal(
    await withLaunchboxScanLock(noUnlock as unknown as Pool, () => Promise.resolve(2)),
    2
  );
  assert.deepEqual(noUnlock.destroyed, [true]);
});
