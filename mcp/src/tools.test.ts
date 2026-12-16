import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CatalogGame, SimilarGameItem, TopRecommendationsResult } from './api-client.js';
import { LibraryStore } from './library-store.js';
import { gameChange, pagedSource } from './test-fixtures.js';
import { createGameShelfServer, type RecommendationSource } from './tools.js';

const changes = [
  gameChange({ igdbGameId: '1', title: 'Celeste', status: 'wantToPlay', hltbMainHours: 8 }),
  gameChange({ igdbGameId: '2', title: 'Hades', status: 'completed', rating: 4 }),
  gameChange({ igdbGameId: '3', title: 'Hades II', listType: 'wishlist' }),
  gameChange({ igdbGameId: '4', title: 'Pool', listType: 'discovery' }),
  gameChange(
    { igdbGameId: '2', title: 'Hades', status: 'playing', rating: 4 },
    { at: '2026-12-11T00:00:00Z' }
  ),
];

async function connect(
  recommendationResult: TopRecommendationsResult = { status: 'QUEUED', message: 'queued' },
  catalog: Partial<Record<string, CatalogGame | Error>> = {},
  similar: SimilarGameItem[] | Error = [],
  now: () => number = Date.now
): Promise<{
  client: Client;
  recommendationCalls: unknown[][];
  catalogCalls: string[];
  similarCalls: unknown[][];
}> {
  const similarCalls: unknown[][] = [];
  const recommendationCalls: unknown[][] = [];
  const catalogCalls: string[] = [];
  const recommendations: RecommendationSource = {
    getTopRecommendations: (...args) => {
      recommendationCalls.push(args);
      return Promise.resolve(recommendationResult);
    },
    getCatalogGame: (igdbGameId) => {
      catalogCalls.push(igdbGameId);
      const found = catalog[igdbGameId];
      return found instanceof Error ? Promise.reject(found) : Promise.resolve(found ?? null);
    },
    getSimilarGames: (...args) => {
      similarCalls.push(args);
      return similar instanceof Error ? Promise.reject(similar) : Promise.resolve(similar);
    },
  };
  const server = createGameShelfServer(
    new LibraryStore(pagedSource(changes, 10)),
    recommendations,
    now
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, recommendationCalls, catalogCalls, similarCalls };
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<{ isError: boolean; body: unknown }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  const text = content[0]?.text ?? '';
  const isError = result.isError === true;
  return { isError, body: isError ? text : (JSON.parse(text) as unknown) };
}

void test('lists the read-only tools and sends usage instructions', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();

  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'get_game',
    'get_library_overview',
    'get_recent_activity',
    'get_recommendations',
    'get_similar_games',
    'search_library',
  ]);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));
  assert.match(client.getInstructions() ?? '', /only given to completed games/);
  assert.match(client.getInstructions() ?? '', /get_similar_games/);
});

void test('get_library_overview counts library games only', async () => {
  const { client } = await connect();
  const { body } = await call(client, 'get_library_overview');

  assert.deepEqual(body, {
    total: 3,
    byList: { collection: 2, wishlist: 1 },
    collectionByStatus: { wantToPlay: 1, playing: 1 },
    collectionByPlatform: { PC: 2 },
    ratings: { count: 1, average: 4 },
  });
});

void test('search_library returns an empty page when nothing matches', async () => {
  const { client } = await connect();
  const { body } = await call(client, 'search_library', { minRating: 5 });
  assert.equal((body as { total: number }).total, 0);
});

void test('search_library passes filters through', async () => {
  const { client } = await connect();
  const { body } = await call(client, 'search_library', { maxHltbHours: 10 });

  assert.deepEqual(
    (body as { games: { title: string }[] }).games.map((game) => game.title),
    ['Celeste']
  );
});

void test('get_game finds by id, by unique title, and lists ambiguous matches', async () => {
  const { client } = await connect();

  const byId = await call(client, 'get_game', { igdbGameId: '1', platformIgdbId: 6 });
  assert.equal((byId.body as { title: string }).title, 'Celeste');

  const byTitle = await call(client, 'get_game', { title: 'celeste' });
  assert.equal((byTitle.body as { title: string }).title, 'Celeste');

  const exact = await call(client, 'get_game', { title: 'Hades' });
  assert.equal((exact.body as { status: string }).status, 'playing');

  const ambiguous = await call(client, 'get_game', { title: 'ade' });
  assert.equal((ambiguous.body as { matches: unknown[] }).matches.length, 2);
});

void test('get_game reports missing games and missing arguments', async () => {
  const { client } = await connect();

  assert.equal(
    (await call(client, 'get_game', { igdbGameId: '9', platformIgdbId: 6 })).isError,
    true
  );
  assert.equal((await call(client, 'get_game', { title: 'Pool' })).isError, true);
  assert.equal((await call(client, 'get_game')).isError, true);
});

void test('get_recent_activity returns games in progress and status changes', async () => {
  const { client } = await connect();
  const { body } = await call(client, 'get_recent_activity', { limit: 5 });
  const result = body as {
    inProgress: { title: string }[];
    recentChanges: { title: string; changedAt: string }[];
  };

  assert.deepEqual(
    result.inProgress.map((game) => game.title),
    ['Hades']
  );
  assert.deepEqual(result.recentChanges, [
    { ...result.recentChanges[0], title: 'Hades', changedAt: '2026-12-11T00:00:00Z' },
  ]);
});

void test('get_recommendations joins the ranking with library titles', async () => {
  const { client, recommendationCalls } = await connect({
    status: 'READY',
    target: 'BACKLOG',
    runtimeMode: 'SHORT',
    generatedAt: '2026-12-15T00:00:00Z',
    items: [
      {
        igdbGameId: '1',
        platformIgdbId: 6,
        rank: 1,
        scoreTotal: 1.23456,
        explanations: {
          headline: 'Matches your taste',
          bullets: [
            { type: 'taste', label: 'Similar genres', evidence: ['Platform'], delta: 1 },
            { type: 'runtime', label: 'Short', evidence: [], delta: 0.2 },
          ],
        },
      },
      {
        igdbGameId: '99',
        platformIgdbId: 6,
        rank: 2,
        scoreTotal: 1,
        explanations: { headline: 'Unknown', bullets: [] },
      },
    ],
  });

  const { body } = await call(client, 'get_recommendations', { runtimeMode: 'SHORT', limit: 2 });
  const result = body as { items: Record<string, unknown>[] };

  assert.deepEqual(recommendationCalls, [['BACKLOG', 'SHORT', 2]]);
  assert.equal(result.items[0]?.['title'], 'Celeste');
  assert.equal(result.items[0]?.['score'], 1.235);
  assert.deepEqual(result.items[0]?.['reasons'], ['Similar genres: Platform', 'Short']);
  assert.equal(result.items[1]?.['title'], null);
  assert.match(String(result.items[1]?.['note']), /do not guess/);
});

void test('get_recommendations looks up games outside the library in the catalog', async () => {
  const item = (igdbGameId: string, rank: number, platformIgdbId = 130) => ({
    igdbGameId,
    platformIgdbId,
    rank,
    scoreTotal: 1,
    explanations: { headline: 'New to you', bullets: [] },
  });
  const { client, catalogCalls } = await connect(
    {
      status: 'READY',
      target: 'DISCOVERY',
      runtimeMode: 'NEUTRAL',
      generatedAt: null,
      items: [item('500', 1), item('501', 2), item('500', 3), item('502', 4), item('4', 5, 6)],
    },
    {
      '500': {
        igdbGameId: '500',
        title: 'Tunic',
        platforms: [
          { id: 6, name: 'PC (Microsoft Windows)' },
          { id: 130, name: 'Nintendo Switch' },
        ],
        releaseYear: 2022,
        genres: ['Adventure'],
        themes: ['Fantasy'],
        summary: 'x'.repeat(400),
      },
      '501': new Error('upstream down'),
      '502': {
        igdbGameId: '502',
        title: 'Short Hike',
        platforms: [],
        releaseYear: null,
        genres: [],
        themes: [],
        summary: null,
      },
    }
  );

  const { body } = await call(client, 'get_recommendations', { target: 'DISCOVERY' });
  const items = (body as { items: Record<string, unknown>[] }).items;

  // Each missing id is looked up once; the discovery row from the sync log needs no lookup.
  assert.deepEqual(catalogCalls.sort(), ['500', '501', '502']);
  assert.equal(items[0]?.['title'], 'Tunic');
  assert.equal(items[0]?.['platform'], 'Nintendo Switch');
  assert.equal(items[0]?.['list'], 'not in library');
  assert.equal((items[0]?.['summary'] as string).length, 300);
  assert.equal(items[1]?.['title'], null);
  assert.equal(items[2]?.['title'], 'Tunic');
  assert.equal(items[3]?.['platform'], null);
  assert.equal(items[3]?.['summary'], null);
  assert.equal(items[4]?.['title'], 'Pool');
});

void test('get_recommendations uses defaults and reports a queued rebuild', async () => {
  const { client, recommendationCalls } = await connect();
  const { body } = await call(client, 'get_recommendations');

  assert.deepEqual(recommendationCalls, [['BACKLOG', 'NEUTRAL', 20]]);
  assert.deepEqual(body, { status: 'QUEUED', message: 'queued' });
});

void test('get_similar_games resolves the source by title and describes the matches', async () => {
  const shared = { genres: ['Adventure'], themes: [], keywords: ['flowchart'] };
  const { client, similarCalls } = await connect(
    undefined,
    {
      '700': {
        igdbGameId: '700',
        title: '999',
        platforms: [{ id: 20, name: 'Nintendo DS' }],
        releaseYear: 2009,
        genres: ['Adventure'],
        themes: [],
        summary: null,
      },
    },
    [
      {
        igdbGameId: '1',
        platformIgdbId: 6,
        similarity: 0.81234,
        reasons: { summary: 'Shared genres', sharedTokens: shared },
      },
      {
        igdbGameId: '700',
        platformIgdbId: 20,
        similarity: 0.7,
        reasons: { summary: 'Same series', sharedTokens: {} },
      },
    ]
  );

  const { body } = await call(client, 'get_similar_games', {
    title: 'had',
    target: 'DISCOVERY',
    limit: 5,
  });
  // 'had' matches Hades and Hades II, so the tool asks to disambiguate first.
  assert.match(JSON.stringify(body), /Several games match/);
  assert.deepEqual(similarCalls, []);

  const exact = await call(client, 'get_similar_games', { igdbGameId: '2', platformIgdbId: 6 });
  const result = exact.body as {
    source: { title: string };
    target: string;
    items: Record<string, unknown>[];
  };
  assert.deepEqual(similarCalls, [['2', 6, 'BACKLOG', 15]]);
  assert.equal(result.source.title, 'Hades');
  assert.equal(result.target, 'BACKLOG');
  assert.equal(result.items[0]?.['title'], 'Celeste');
  assert.equal(result.items[0]?.['similarity'], 0.812);
  assert.deepEqual(result.items[0]?.['shared'], { genres: ['Adventure'], keywords: ['flowchart'] });
  assert.equal(result.items[1]?.['title'], '999');
  assert.equal(result.items[1]?.['why'], 'Same series');

  const byTitle = await call(client, 'get_similar_games', { title: 'Celeste', target: 'WISHLIST' });
  assert.equal((byTitle.body as { source: { title: string } }).source.title, 'Celeste');
  assert.deepEqual(similarCalls[1], ['1', 6, 'WISHLIST', 15]);
});

void test('get_similar_games rejects missing input and games outside the library', async () => {
  const { client } = await connect();
  const none = await call(client, 'get_similar_games');
  assert.equal(none.isError, true);
  assert.match(String(none.body), /igdbGameId and platformIgdbId, or a title/);

  const unknown = await call(client, 'get_similar_games', { title: 'Tunic' });
  assert.equal(unknown.isError, true);
  assert.match(String(unknown.body), /No library game matches that title/);

  const byId = await call(client, 'get_similar_games', { igdbGameId: '999', platformIgdbId: 6 });
  assert.equal(byId.isError, true);
});

void test('get_similar_games explains an empty ranking and a failed lookup', async () => {
  const empty = await connect();
  const none = await call(empty.client, 'get_similar_games', { title: 'Celeste' });
  assert.equal(none.isError, false);
  assert.match(JSON.stringify(none.body), /newer than the last recommendation rebuild/);

  const failing = await connect(undefined, {}, new Error('The game-shelf API returned 429.'));
  const failed = await call(failing.client, 'get_similar_games', { title: 'Celeste' });
  assert.equal(failed.isError, true);
  assert.match(String(failed.body), /unavailable right now \(The game-shelf API returned 429\.\)/);

  const odd = await connect(undefined, {}, Object.assign(new Error(), { message: '' }));
  assert.equal((await call(odd.client, 'get_similar_games', { title: 'Celeste' })).isError, true);
});

void test('catalog lookups are cached across calls, retried after failures and capped per call', async () => {
  const ids = Array.from({ length: 25 }, (_, index) => String(600 + index));
  const catalog: Partial<Record<string, CatalogGame | Error>> = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        igdbGameId: id,
        title: `Game ${id}`,
        platforms: [],
        releaseYear: null,
        genres: [],
        themes: [],
        summary: null,
      },
    ])
  );
  catalog['600'] = new Error('429');
  delete catalog['601'];
  let now = 0;
  const { client, catalogCalls } = await connect(
    {
      status: 'READY',
      target: 'DISCOVERY',
      runtimeMode: 'NEUTRAL',
      generatedAt: null,
      items: ids.map((igdbGameId, index) => ({
        igdbGameId,
        platformIgdbId: 6,
        rank: index + 1,
        scoreTotal: 1,
        explanations: { headline: '', bullets: [] },
      })),
    },
    catalog,
    [],
    () => now
  );
  const titles = async (): Promise<unknown[]> => {
    const { body } = await call(client, 'get_recommendations', { target: 'DISCOVERY', limit: 25 });
    return (body as { items: Record<string, unknown>[] }).items.map((item) => item['title']);
  };

  // First call: 20 lookups; the failed one (600), the missing one (601) and the 5 past the cap have no title.
  const first = await titles();
  assert.equal(catalogCalls.length, 20);
  assert.equal(first.filter((title) => title === null).length, 7);

  // Second call: only the failed lookup and the 5 skipped ones are fetched.
  catalog['600'] = { ...(catalog['602'] as CatalogGame), igdbGameId: '600', title: 'Game 600' };
  const second = await titles();
  assert.deepEqual(catalogCalls.slice(20).sort(), ['600', '620', '621', '622', '623', '624']);
  assert.deepEqual(second.filter((title) => title === null).length, 1);

  // A missing game is asked again after an hour; found games stay cached for a day.
  now += 60 * 60 * 1000;
  await titles();
  assert.deepEqual(catalogCalls.slice(26), ['601']);
  now += 24 * 60 * 60 * 1000;
  await titles();
  assert.equal(catalogCalls.length, 27 + 20);
});
