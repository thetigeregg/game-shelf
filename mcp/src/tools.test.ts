import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { TopRecommendationsResult } from './api-client.js';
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
  recommendationResult: TopRecommendationsResult = { status: 'QUEUED', message: 'queued' }
): Promise<{ client: Client; recommendationCalls: unknown[][] }> {
  const recommendationCalls: unknown[][] = [];
  const recommendations: RecommendationSource = {
    getTopRecommendations: (...args) => {
      recommendationCalls.push(args);
      return Promise.resolve(recommendationResult);
    },
  };
  const server = createGameShelfServer(new LibraryStore(pagedSource(changes, 10)), recommendations);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, recommendationCalls };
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
    'search_library',
  ]);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));
  assert.match(client.getInstructions() ?? '', /only given to completed games/);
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
    recentStatusChanges: { title: string; statusChangedAt: string }[];
  };

  assert.deepEqual(
    result.inProgress.map((game) => game.title),
    ['Hades']
  );
  assert.deepEqual(result.recentStatusChanges, [
    { ...result.recentStatusChanges[0], title: 'Hades', statusChangedAt: '2026-12-11T00:00:00Z' },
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
});

void test('get_recommendations uses defaults and reports a queued rebuild', async () => {
  const { client, recommendationCalls } = await connect();
  const { body } = await call(client, 'get_recommendations');

  assert.deepEqual(recommendationCalls, [['BACKLOG', 'NEUTRAL', 20]]);
  assert.deepEqual(body, { status: 'QUEUED', message: 'queued' });
});
