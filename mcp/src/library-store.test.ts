import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SyncChange } from './api-client.js';
import { LibraryStore, RECENT_REPLAY_INTERVAL_MS } from './library-store.js';
import { gameChange, pagedSource, tagChange } from './test-fixtures.js';

void test('refresh replays every page, keeping the latest payload per game', async () => {
  const source = pagedSource([
    gameChange({ igdbGameId: '1', title: 'Old title', status: 'wantToPlay' }),
    gameChange({ igdbGameId: '2', title: 'Second' }),
    gameChange({ igdbGameId: '1', title: 'New title', status: 'wantToPlay' }),
  ]);
  const store = new LibraryStore(source);

  await store.refresh();

  assert.deepEqual(source.calls, ['0', '2', '3']);
  assert.deepEqual(
    store.allEntries().map(({ game }) => game.title),
    ['New title', 'Second']
  );
  assert.equal(store.find('1', 6)?.statusChangedAt, null);
  assert.equal(store.find('9', 6), null);
});

void test('refresh pulls only new events on later calls and shares a pull between callers', async () => {
  const changes: SyncChange[] = [gameChange({ igdbGameId: '1' })];
  const source = pagedSource(changes, 10);
  const store = new LibraryStore(source);

  await Promise.all([store.refresh(), store.refresh()]);
  assert.deepEqual(source.calls, ['0', '1']);

  changes.push(
    gameChange({ igdbGameId: '1', status: 'completed', rating: 4 }, { at: '2026-12-10T00:00:00Z' })
  );
  await store.refresh();

  assert.deepEqual(source.calls, ['0', '1', '1', '2']);
  assert.equal(store.find('1', 6)?.game.rating, 4);
  assert.equal(store.find('1', 6)?.statusChangedAt, '2026-12-10T00:00:00Z');
});

void test('refresh stops when the cursor does not advance', async () => {
  const calls: string[] = [];
  const store = new LibraryStore({
    pullSync: (cursor) => {
      calls.push(cursor);
      return Promise.resolve({ cursor: '7', changes: [gameChange({})] });
    },
  });

  await store.refresh();

  assert.deepEqual(calls, ['0', '7']);
});

void test('status change time is kept until the status changes again', async () => {
  const store = new LibraryStore(
    pagedSource(
      [
        gameChange({ status: 'playing' }, { at: '2026-12-01T00:00:00Z' }),
        gameChange({ status: 'completed' }, { at: '2026-12-05T00:00:00Z' }),
        gameChange({ status: 'completed', rating: 5 }, { at: '2026-12-06T00:00:00Z' }),
      ],
      10
    )
  );

  await store.refresh();

  assert.equal(store.find('1', 6)?.statusChangedAt, '2026-12-05T00:00:00Z');
});

void test('deletes remove games and tags; invalid payloads are skipped', async () => {
  const store = new LibraryStore(
    pagedSource(
      [
        gameChange({ igdbGameId: '1' }),
        gameChange({ igdbGameId: '2' }),
        gameChange({ igdbGameId: '1' }, { operation: 'delete' }),
        gameChange({ igdbGameId: '3', listType: 'unknown' }),
        gameChange({ igdbGameId: '', title: 'No id' }),
        {
          eventId: 'x',
          entityType: 'game',
          operation: 'upsert',
          payload: 'bad',
          serverTimestamp: '',
        },
        {
          eventId: 'y',
          entityType: 'setting',
          operation: 'upsert',
          payload: {},
          serverTimestamp: '',
        },
        tagChange({ id: 1, name: 'Co-op' }),
        tagChange({ id: 2, name: 'Cozy' }),
        tagChange({ id: 2 }, 'delete'),
        tagChange({ id: 3, name: '  ' }),
        tagChange({ name: 'No id' }),
        tagChange('bad' as unknown as Record<string, unknown>),
      ],
      20
    )
  );

  await store.refresh();

  assert.deepEqual(
    store.allEntries().map(({ game }) => game.igdbGameId),
    ['2']
  );
});

void test('games are parsed with custom fields, tag names and copies', async () => {
  const store = new LibraryStore(
    pagedSource(
      [
        tagChange({ id: 10, name: 'Favorites' }),
        gameChange({
          igdbGameId: '5',
          platformIgdbId: '48',
          title: 'Original',
          customTitle: 'Custom',
          customPlatform: 'PS4 (Pro)',
          status: 'not-a-status',
          rating: '4.5',
          completedAt: '2026-12-02T12:00:00.000Z',
          releaseYear: 2020,
          genres: ['RPG', 3, ' '],
          tagIds: [10, 99, 'x'],
          reviewScore: null,
          metacriticScore: 88,
          copies: [
            { locationId: 'a', addedAt: '2026-01-01' },
            { locationId: 'a', addedAt: '2026-02-01' },
            { locationId: 'b' },
            'bad',
          ],
          sourceCopies: [{ label: 'NAS', status: 'present' }, { label: 'x' }, 'bad'],
          tags: [{ name: 'Embedded' }],
        }),
        gameChange({
          igdbGameId: '6',
          title: '  ',
          platform: undefined,
          tags: [{ name: 'Embedded' }, 'bad'],
          hltbMainHours: 'abc',
        }),
      ],
      10
    )
  );

  await store.refresh();
  const custom = store.find('5', 48)?.game;
  const fallback = store.find('6', 6)?.game;
  assert.ok(custom && fallback);

  assert.equal(custom.title, 'Custom');
  assert.equal(custom.platform, 'PS4 (Pro)');
  assert.equal(custom.status, null);
  assert.equal(custom.rating, 4.5);
  assert.equal(custom.completedAt, '2026-12-02T12:00:00.000Z');
  assert.deepEqual(custom.genres, ['RPG']);
  assert.deepEqual(custom.tagIds, [10, 99]);
  assert.deepEqual(custom.tagNames, ['Favorites']);
  assert.equal(custom.criticScore, 88);
  assert.equal(custom.manualCopyCount, 1);
  assert.deepEqual(custom.sourceCopies, [{ label: 'NAS', status: 'present' }]);

  assert.equal(fallback.title, 'Untitled');
  assert.equal(fallback.platform, 'Unknown');
  assert.deepEqual(fallback.tagNames, ['Embedded']);
  assert.equal(fallback.hltbMainHours, null);
  assert.equal(fallback.completedAt, null);
});

void test('owned follows the app: valid manual copies, present LaunchBox copies off manual-only platforms', async () => {
  const changes = [
    // LaunchBox copy on PC, present: owned.
    gameChange({ igdbGameId: '1', sourceCopies: [{ label: 'NAS', status: 'present' }] }),
    // Only a missing file: not owned.
    gameChange({ igdbGameId: '2', sourceCopies: [{ label: 'NAS', status: 'fileMissing' }] }),
    // New 3DS groups with 3DS, a default manual-only platform: LaunchBox copies don't count.
    gameChange({
      igdbGameId: '3',
      platformIgdbId: 137,
      sourceCopies: [{ label: 'NAS', status: 'present' }],
    }),
    // A manual copy always counts.
    gameChange({
      igdbGameId: '4',
      platformIgdbId: 37,
      copies: [{ locationId: 'nintendo-3ds', addedAt: '2026-01-01' }],
    }),
    // A custom platform decides the group.
    gameChange({
      igdbGameId: '5',
      customPlatformIgdbId: 20,
      sourceCopies: [{ label: 'NAS', status: 'installed' }],
    }),
  ];
  const store = new LibraryStore(pagedSource(changes, 20));
  await store.refresh();
  const owned = (id: string, platform: number) => store.find(id, platform)?.game.owned;

  assert.equal(owned('1', 6), true);
  assert.equal(owned('2', 6), false);
  assert.equal(owned('3', 137), false);
  assert.equal(owned('4', 37), true);
  assert.equal(owned('5', 6), false);

  // The synced setting replaces the default: PC becomes manual-only, 3DS doesn't.
  changes.push({
    eventId: 's1',
    entityType: 'setting',
    operation: 'upsert',
    payload: { key: 'game-shelf:copies:manual-only-platforms', value: '[6]' },
    serverTimestamp: '',
  });
  await store.refresh();
  assert.equal(owned('1', 6), false);
  assert.equal(owned('3', 137), true);
  assert.equal(owned('5', 6), true);

  // Other settings are ignored; deleting the setting restores the default.
  changes.push(
    {
      eventId: 's2',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: 'game-shelf:other', value: '[]' },
      serverTimestamp: '',
    },
    {
      eventId: 's3',
      entityType: 'setting',
      operation: 'upsert',
      payload: 'bad',
      serverTimestamp: '',
    },
    {
      eventId: 's4',
      entityType: 'setting',
      operation: 'delete',
      payload: { key: 'game-shelf:copies:manual-only-platforms' },
      serverTimestamp: '',
    }
  );
  await store.refresh();
  assert.equal(owned('1', 6), true);
  assert.equal(owned('3', 137), false);
});

void test('re-pulls recent events once a day to catch events that committed late', async () => {
  // Index 1 stands in for an event id that was still uncommitted during the first pull.
  const changes = [
    gameChange({ igdbGameId: '1', title: 'Celeste', status: 'playing' }),
    tagChange({ id: 9, name: 'Placeholder' }),
    gameChange({ igdbGameId: '2', title: 'Hades' }),
  ];
  const source = pagedSource(changes, 10);
  let now = 1_000_000;
  const store = new LibraryStore(source, () => now);
  await store.refresh();
  changes[1] = gameChange({ igdbGameId: '1', title: 'Celeste', status: 'completed' });

  now += RECENT_REPLAY_INTERVAL_MS - 1;
  await store.refresh();
  assert.equal(store.find('1', 6)?.game.status, 'playing');

  now += 1;
  await store.refresh();
  assert.equal(store.find('1', 6)?.game.status, 'completed');
  assert.equal(store.find('2', 6)?.game.title, 'Hades');
  assert.deepEqual(source.calls, ['0', '3', '3', '0', '3']);

  // The next replay waits another day.
  await store.refresh();
  assert.deepEqual(source.calls.slice(5), ['3']);
});
