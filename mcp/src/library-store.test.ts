import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SyncChange } from './api-client.js';
import { LibraryStore } from './library-store.js';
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
          releaseYear: 2020,
          genres: ['RPG', 3, ' '],
          tagIds: [10, 99, 'x'],
          reviewScore: null,
          metacriticScore: 88,
          copies: [{ locationId: 'a' }],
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
});
