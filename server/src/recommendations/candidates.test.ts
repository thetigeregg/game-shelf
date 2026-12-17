import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGroupingChoices, selectCandidates } from './candidates.js';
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
    // Breath of the Wild: completed on Switch, no status on Wii U.
    buildGame({ igdbGameId: 'botw', platformIgdbId: 130, status: 'completed' }),
    buildGame({ igdbGameId: 'botw', platformIgdbId: 41, status: null }),
    // Not finished anywhere.
    buildGame({ igdbGameId: 'playing', platformIgdbId: 6, status: 'playing' }),
    buildGame({ igdbGameId: 'playing', platformIgdbId: 130, status: null }),
    // Finished, but not in the Collection.
    buildGame({ igdbGameId: 'wished', platformIgdbId: 6, listType: 'wishlist', status: 'dropped' }),
    buildGame({ igdbGameId: 'wished', platformIgdbId: 130, status: null }),
  ];
  const ids = (ungrouped: string | null = null, primary: string | null = null) =>
    selectCandidates(games, 'BACKLOG', parseGroupingChoices(ungrouped, primary)).map(
      (game) => `${game.igdbGameId}:${String(game.platformIgdbId)}`
    );

  assert.deepEqual(ids(), ['hades:130', 'playing:130', 'wished:130']);
  assert.deepEqual(ids('["limbo"]'), ['limbo:12', 'hades:130', 'playing:130', 'wished:130']);
  // The platform picked as primary is the one to play next; picking the finished one isn't.
  assert.deepEqual(ids(null, '{"botw":41,"limbo":6}'), [
    'hades:130',
    'botw:41',
    'playing:130',
    'wished:130',
  ]);
});

void test('parseGroupingChoices reads the synced settings and ignores anything malformed', () => {
  const choices = parseGroupingChoices('["39488", " 23094 ", 7]', '{"113112":130,"1":"6"}');
  assert.deepEqual([...choices.ungroupedGameIds], ['39488', '23094']);
  assert.deepEqual([...choices.primaryPlatforms], [['113112', 130]]);

  for (const [ungrouped, primary] of [
    [null, null],
    ['{"39488":true}', '[1]'],
    ['not json', 'null'],
  ]) {
    const none = parseGroupingChoices(ungrouped, primary);
    assert.equal(none.ungroupedGameIds.size + none.primaryPlatforms.size, 0);
  }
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
