import assert from 'node:assert/strict';
import test from 'node:test';
import { parseUngroupedGameIds, selectCandidates } from './candidates.js';
import { NormalizedGameRecord } from './types.js';

function buildGame(overrides: Partial<NormalizedGameRecord>): NormalizedGameRecord {
  return {
    igdbGameId: '1',
    platformIgdbId: 1,
    title: 'Game',
    listType: 'collection',
    status: null,
    rating: null,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    releaseYear: 2020,
    runtimeHours: null,
    summary: null,
    storyline: null,
    reviewScore: null,
    reviewSource: null,
    metacriticScore: null,
    mobyScore: null,
    genres: [],
    developers: [],
    publishers: [],
    franchises: [],
    collections: [],
    themes: [],
    keywords: [],
    similarGameIgdbIds: [],
    ...overrides,
  };
}

void test('BACKLOG candidates include only null and wantToPlay statuses', () => {
  const games: NormalizedGameRecord[] = [
    buildGame({ igdbGameId: '1', status: null }),
    buildGame({ igdbGameId: '2', status: 'wantToPlay' }),
    buildGame({ igdbGameId: '3', status: 'playing' }),
    buildGame({ igdbGameId: '4', status: 'paused' }),
    buildGame({ igdbGameId: '5', status: 'replay' }),
    buildGame({ igdbGameId: '6', status: 'completed' }),
    buildGame({ igdbGameId: '7', status: 'dropped' }),
    buildGame({ igdbGameId: '8', listType: 'wishlist', status: 'wantToPlay' }),
  ];

  const result = selectCandidates(games, 'BACKLOG');

  assert.deepEqual(
    result.map((game) => game.igdbGameId),
    ['1', '2']
  );
});

void test('BACKLOG leaves out a no-status platform of a game finished on another platform', () => {
  const games: NormalizedGameRecord[] = [
    // Limbo: completed on PC, no status on Xbox 360.
    buildGame({ igdbGameId: 'limbo', platformIgdbId: 6, status: 'completed' }),
    buildGame({ igdbGameId: 'limbo', platformIgdbId: 12, status: null }),
    buildGame({ igdbGameId: 'dropped', platformIgdbId: 6, status: 'dropped' }),
    buildGame({ igdbGameId: 'dropped', platformIgdbId: 12, status: null }),
    // Hades: completed on PC, Want to Play on Switch.
    buildGame({ igdbGameId: 'hades', platformIgdbId: 6, status: 'completed' }),
    buildGame({ igdbGameId: 'hades', platformIgdbId: 130, status: 'wantToPlay' }),
    // Not finished anywhere.
    buildGame({ igdbGameId: 'playing', platformIgdbId: 6, status: 'playing' }),
    buildGame({ igdbGameId: 'playing', platformIgdbId: 130, status: null }),
    // Finished, but not in the Collection.
    buildGame({ igdbGameId: 'wished', platformIgdbId: 6, listType: 'wishlist', status: 'dropped' }),
    buildGame({ igdbGameId: 'wished', platformIgdbId: 130, status: null }),
  ];
  const ids = (ungrouped?: ReadonlySet<string>) =>
    selectCandidates(games, 'BACKLOG', ungrouped).map(
      (game) => `${game.igdbGameId}:${String(game.platformIgdbId)}`
    );

  assert.deepEqual(ids(), ['hades:130', 'playing:130', 'wished:130']);
  assert.deepEqual(ids(new Set(['limbo'])), ['limbo:12', 'hades:130', 'playing:130', 'wished:130']);
});

void test('parseUngroupedGameIds reads the synced list and ignores anything malformed', () => {
  assert.deepEqual([...parseUngroupedGameIds('["39488", " 23094 ", 7]')], ['39488', '23094']);
  assert.equal(parseUngroupedGameIds(null).size, 0);
  assert.equal(parseUngroupedGameIds('{"39488":true}').size, 0);
  assert.equal(parseUngroupedGameIds('not json').size, 0);
});

void test('WISHLIST candidates exclude completed and dropped', () => {
  const games: NormalizedGameRecord[] = [
    buildGame({ igdbGameId: '1', listType: 'wishlist', status: null }),
    buildGame({ igdbGameId: '2', listType: 'wishlist', status: 'wantToPlay' }),
    buildGame({ igdbGameId: '3', listType: 'wishlist', status: 'paused' }),
    buildGame({ igdbGameId: '4', listType: 'wishlist', status: 'completed' }),
    buildGame({ igdbGameId: '5', listType: 'wishlist', status: 'dropped' }),
    buildGame({ igdbGameId: '6', listType: 'collection', status: null }),
  ];

  const result = selectCandidates(games, 'WISHLIST');

  assert.deepEqual(
    result.map((game) => game.igdbGameId),
    ['1', '2', '3']
  );
});

void test('DISCOVERY candidates include discovery list and exclude active/completed states', () => {
  const games: NormalizedGameRecord[] = [
    buildGame({ igdbGameId: '1', listType: 'discovery', status: null }),
    buildGame({ igdbGameId: '2', listType: 'discovery', status: 'wantToPlay' }),
    buildGame({ igdbGameId: '3', listType: 'discovery', status: 'playing' }),
    buildGame({ igdbGameId: '4', listType: 'discovery', status: 'paused' }),
    buildGame({ igdbGameId: '5', listType: 'discovery', status: 'replay' }),
    buildGame({ igdbGameId: '6', listType: 'discovery', status: 'completed' }),
    buildGame({ igdbGameId: '7', listType: 'discovery', status: 'dropped' }),
    buildGame({ igdbGameId: '8', listType: 'collection', status: null }),
  ];

  const result = selectCandidates(games, 'DISCOVERY');

  assert.deepEqual(
    result.map((game) => game.igdbGameId),
    ['1', '2']
  );
});
