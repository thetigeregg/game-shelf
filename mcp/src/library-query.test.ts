import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampLimit,
  findByTitle,
  recentActivity,
  searchLibrary,
  toDetails,
  type LibraryFilter,
} from './library-query.js';
import type { LibraryEntry, LibraryGame } from './library-store.js';

function entry(game: Partial<LibraryGame>, statusChangedAt: string | null = null): LibraryEntry {
  return {
    statusChangedAt,
    game: {
      igdbGameId: '1',
      platformIgdbId: 6,
      title: 'Game',
      platform: 'PC',
      effectivePlatformIgdbId: 6,
      listType: 'collection',
      status: null,
      rating: null,
      priority: null,
      releaseYear: null,
      releaseDate: null,
      summary: null,
      notes: null,
      genres: [],
      themes: [],
      keywords: [],
      developers: [],
      publishers: [],
      franchises: [],
      series: [],
      tagIds: [],
      tagNames: [],
      gameType: null,
      hltbMainHours: null,
      hltbMainExtraHours: null,
      hltbCompletionistHours: null,
      criticScore: null,
      compatStatus: null,
      manualCopyCount: 0,
      sourceCopies: [],
      owned: false,
      enteredCollectionAt: null,
      completedAt: null,
      createdAt: null,
      updatedAt: null,
      ...game,
    },
  };
}

const library: LibraryEntry[] = [
  entry(
    {
      igdbGameId: '1',
      title: 'Pokémon Emerald',
      platform: 'Game Boy Advance',
      status: 'completed',
      completedAt: '2026-12-02T12:00:00.000Z',
      rating: 4.5,
      genres: ['RPG'],
      hltbMainHours: 30,
      releaseYear: 2004,
      tagNames: ['Favorites'],
      manualCopyCount: 1,
      owned: true,
    },
    '2026-12-01T00:00:00Z'
  ),
  entry({
    igdbGameId: '2',
    updatedAt: '2026-12-11T00:00:00Z',
    title: 'Celeste',
    platform: 'Nintendo Switch',
    status: 'wantToPlay',
    genres: ['Platform'],
    hltbMainHours: 8,
    releaseYear: 2018,
    sourceCopies: [{ label: 'NAS', status: 'present' }],
    owned: true,
  }),
  entry(
    {
      igdbGameId: '3',
      title: 'Hades',
      platform: 'PC (Microsoft Windows)',
      status: 'dropped',
      rating: null,
      genres: ['Roguelike'],
      releaseYear: 2020,
    },
    '2026-12-10T00:00:00Z'
  ),
  entry({
    igdbGameId: '4',
    title: 'Elden Ring',
    platform: 'PC (Microsoft Windows)',
    listType: 'wishlist',
    hltbMainHours: 55,
  }),
  entry({ igdbGameId: '5', title: 'Pool Game', listType: 'discovery' }),
  entry(
    { igdbGameId: '6', title: 'Outer Wilds', status: 'playing', rating: 5 },
    '2026-12-12T00:00:00Z'
  ),
];

function titles(filter: LibraryFilter): string[] {
  return searchLibrary(library, filter).games.map((game) => game.title);
}

void test('searchLibrary excludes discovery rows and sorts by title by default', () => {
  const result = searchLibrary(library, {});
  assert.equal(result.total, 5);
  assert.deepEqual(
    result.games.map((game) => game.title),
    ['Celeste', 'Elden Ring', 'Hades', 'Outer Wilds', 'Pokémon Emerald']
  );
});

void test('searchLibrary filters combine', () => {
  assert.deepEqual(titles({ query: 'pokemon' }), ['Pokémon Emerald']);
  assert.deepEqual(titles({ list: 'wishlist' }), ['Elden Ring']);
  assert.deepEqual(titles({ statuses: ['none'] }), ['Elden Ring']);
  assert.deepEqual(titles({ statuses: ['completed', 'dropped'] }), ['Hades', 'Pokémon Emerald']);
  assert.deepEqual(titles({ platform: 'switch' }), ['Celeste']);
  assert.deepEqual(titles({ genre: 'rogue' }), ['Hades']);
  assert.deepEqual(titles({ tag: 'favorites' }), ['Pokémon Emerald']);
  assert.deepEqual(titles({ minRating: 4.5 }), ['Outer Wilds', 'Pokémon Emerald']);
  assert.deepEqual(titles({ maxHltbHours: 10 }), ['Celeste']);
  assert.deepEqual(titles({ owned: true }), ['Celeste', 'Pokémon Emerald']);
  assert.deepEqual(titles({ owned: false, list: 'collection', platform: 'pc' }), [
    'Hades',
    'Outer Wilds',
  ]);
});

void test('searchLibrary sorts by rating, hltb, release year, status change and completion', () => {
  assert.deepEqual(titles({ sort: 'rating' }).slice(0, 2), ['Outer Wilds', 'Pokémon Emerald']);
  assert.deepEqual(titles({ sort: 'hltb' }), [
    'Celeste',
    'Pokémon Emerald',
    'Elden Ring',
    'Hades',
    'Outer Wilds',
  ]);
  assert.deepEqual(titles({ sort: 'releaseYear' }).slice(0, 3), [
    'Hades',
    'Celeste',
    'Pokémon Emerald',
  ]);
  assert.deepEqual(titles({ sort: 'recentlyChanged' }).slice(0, 3), [
    'Outer Wilds',
    'Celeste',
    'Hades',
  ]);
  assert.deepEqual(titles({ sort: 'recentlyCompleted' }), [
    'Pokémon Emerald',
    'Celeste',
    'Elden Ring',
    'Hades',
    'Outer Wilds',
  ]);
});

void test('searchLibrary applies the limit and reports the total', () => {
  const result = searchLibrary(library, { limit: 2 });
  assert.equal(result.total, 5);
  assert.equal(result.returned, 2);
});

void test('clampLimit defaults, floors and caps', () => {
  assert.equal(clampLimit(undefined), 50);
  assert.equal(clampLimit(0), 50);
  assert.equal(clampLimit(Number.NaN), 50);
  assert.equal(clampLimit(7.9), 7);
  assert.equal(clampLimit(999), 200);
});

void test('findByTitle prefers exact matches, then substrings, and skips discovery rows', () => {
  assert.deepEqual(
    findByTitle(library, 'HADES').map(({ game }) => game.igdbGameId),
    ['3']
  );
  assert.deepEqual(findByTitle(library, 'e').length, 5);
  assert.deepEqual(findByTitle(library, 'pool game'), []);
});

void test('toDetails truncates long summaries and caps keywords', () => {
  const details = toDetails(
    entry({
      summary: 'x'.repeat(2000),
      keywords: Array.from({ length: 30 }, (_, i) => `k${String(i)}`),
    })
  );
  assert.equal((details['summary'] as string).length, 1200);
  assert.equal((details['keywords'] as string[]).length, 20);
  assert.equal(toDetails(entry({ summary: 'short' }))['summary'], 'short');
});

void test('recentActivity lists games in progress and recent changes, falling back to updatedAt', () => {
  const result = recentActivity(library, 3);
  assert.deepEqual(
    result.inProgress.map((game) => game.title),
    ['Outer Wilds']
  );
  assert.deepEqual(
    result.recentChanges.map((game) => [game.title, game.changedAt]),
    [
      ['Outer Wilds', '2026-12-12T00:00:00Z'],
      ['Celeste', '2026-12-11T00:00:00Z'],
      ['Hades', '2026-12-10T00:00:00Z'],
    ]
  );
  // Elden Ring has no status, so it isn't a change worth listing.
  assert.equal(recentActivity(library, undefined).recentChanges.length, 4);
});

void test('title matching ignores punctuation and spacing', () => {
  const entries = [
    entry({ igdbGameId: '10', title: '428: Shibuya Scramble' }),
    entry({ igdbGameId: '11', title: 'Steins;Gate' }),
  ];
  assert.deepEqual(
    findByTitle(entries, '428 Shibuya Scramble').map(({ game }) => game.title),
    ['428: Shibuya Scramble']
  );
  assert.deepEqual(
    findByTitle(entries, 'steins gate').map(({ game }) => game.title),
    ['Steins;Gate']
  );
  assert.deepEqual(findByTitle(entries, ' : '), []);
  assert.deepEqual(
    searchLibrary(entries, { query: 'shibuya-scramble' }).games.map((game) => game.title),
    ['428: Shibuya Scramble']
  );
});
