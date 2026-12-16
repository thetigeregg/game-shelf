import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { registerSteamPricesRoute } from './steam-prices.js';

interface GameRow extends Record<string, unknown> {
  payload: Record<string, unknown>;
}

class GamePoolMock {
  private readonly rowsByIdentity = new Map<string, GameRow>();
  private syncEventInsertCount = 0;
  private notificationSettingsReadCount = 0;
  private notificationTokenReadCount = 0;
  private lastSyncedCheckTime: string | null = null;
  private syncedCheckTimeReadCount = 0;

  setLastSyncedCheckTime(value: string | null): void {
    this.lastSyncedCheckTime = value;
  }

  getSyncedCheckTimeReadCount(): number {
    return this.syncedCheckTimeReadCount;
  }

  seed(igdbGameId: string, platformIgdbId: number, payload: Record<string, unknown>): void {
    this.rowsByIdentity.set(`${igdbGameId}::${String(platformIgdbId)}`, { payload });
  }

  getPayload(igdbGameId: string, platformIgdbId: number): Record<string, unknown> | null {
    return this.rowsByIdentity.get(`${igdbGameId}::${String(platformIgdbId)}`)?.payload ?? null;
  }

  getSyncEventInsertCount(): number {
    return this.syncEventInsertCount;
  }

  getNotificationSettingsReadCount(): number {
    return this.notificationSettingsReadCount;
  }

  getNotificationTokenReadCount(): number {
    return this.notificationTokenReadCount;
  }

  query(
    sql: string,
    params: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

    if (
      normalized.startsWith(
        'select payload from games where igdb_game_id = $1 and platform_igdb_id = $2'
      )
    ) {
      const igdbGameId = typeof params[0] === 'string' ? params[0] : '';
      const platformIgdbId =
        typeof params[1] === 'number' && Number.isInteger(params[1]) ? params[1] : 0;
      const key = `${igdbGameId}::${String(platformIgdbId)}`;
      const row = this.rowsByIdentity.get(key);
      return Promise.resolve({ rows: row ? [row] : [] });
    }

    if (
      normalized.startsWith(
        'with current_row as ( select payload from games where igdb_game_id = $1'
      )
    ) {
      const igdbGameId = typeof params[0] === 'string' ? params[0] : '';
      const platformIgdbId =
        typeof params[1] === 'number' && Number.isInteger(params[1]) ? params[1] : 0;
      const payloadRaw = typeof params[2] === 'string' ? params[2] : '{}';
      const patch = JSON.parse(payloadRaw) as Record<string, unknown>;
      const key = `${igdbGameId}::${String(platformIgdbId)}`;
      const existing = this.rowsByIdentity.get(key)?.payload ?? {};
      const merged = { ...existing, ...patch };
      const changed = JSON.stringify(existing) !== JSON.stringify(merged);
      if (changed) {
        this.rowsByIdentity.set(key, { payload: merged });
        return Promise.resolve({
          rows: [{ previous_payload: existing, next_payload: merged }],
          rowCount: 1,
        });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    }

    if (normalized.startsWith('select payload->>$2 as checked_at from sync_events')) {
      this.syncedCheckTimeReadCount += 1;
      assert.equal(params[1], 'steamPriceFetchedAt');
      return Promise.resolve({
        rows: this.lastSyncedCheckTime === null ? [] : [{ checked_at: this.lastSyncedCheckTime }],
      });
    }

    if (
      normalized.startsWith(
        'insert into sync_events (entity_type, entity_key, operation, payload, server_timestamp)'
      )
    ) {
      this.syncEventInsertCount += 1;
      return Promise.resolve({ rows: [], rowCount: 1 });
    }

    if (normalized.startsWith('select setting_key, setting_value from settings')) {
      this.notificationSettingsReadCount += 1;
      return Promise.resolve({
        rows: [
          {
            setting_key: 'game-shelf:notifications:release:enabled',
            setting_value: 'true',
          },
          {
            setting_key: 'game-shelf:notifications:release:events',
            setting_value: JSON.stringify({ sale: true }),
          },
        ],
        rowCount: 2,
      });
    }

    if (
      normalized.startsWith(
        'select token from fcm_tokens where is_active = true order by token asc limit $1'
      )
    ) {
      this.notificationTokenReadCount += 1;
      return Promise.resolve({ rows: [], rowCount: 0 });
    }

    if (normalized.startsWith('insert into release_notification_log')) {
      return Promise.resolve({ rows: [{ inserted: 1 }], rowCount: 1 });
    }

    if (normalized.startsWith('update release_notification_log set payload = $1::jsonb')) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }

    if (
      normalized.startsWith(
        'delete from release_notification_log where event_key = $1 and sent_count = 0'
      )
    ) {
      return Promise.resolve({ rows: [], rowCount: 1 });
    }

    if (normalized.startsWith('update fcm_tokens set is_active = false, updated_at = now()')) {
      return Promise.resolve({ rows: [], rowCount: 0 });
    }

    throw new Error(`Unsupported SQL in GamePoolMock: ${sql}`);
  }
}

function parseJsonRecord(responseBody: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(responseBody);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object response body');
  }
  return parsed as Record<string, unknown>;
}

void test('Steam route returns unsupported_platform for non-Windows IGDB platform', async () => {
  const app = Fastify();
  let fetchCalls = 0;
  const pool = new GamePoolMock();

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(new Response('{}', { status: 200 }));
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=1&platformIgdbId=48',
  });

  assert.equal(response.statusCode, 200);
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'unsupported_platform');
  assert.equal(fetchCalls, 0);

  await app.close();
});

void test('Steam route returns missing_steam_app_id when payload is not enriched', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('960', 6, { title: 'GTA IV' });

  await registerSteamPricesRoute(app, pool as unknown as Pool);

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6',
  });

  assert.equal(response.statusCode, 200);
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'missing_steam_app_id');
  assert.equal(body['steamAppId'], null);

  await app.close();
});

void test('Steam route accepts query steamAppId when game row is not present', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  let fetchCalls = 0;

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            '570': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'CHF',
                  initial: 2999,
                  final: 1999,
                  discount_percent: 33,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6&steamAppId=570&cc=CH',
  });

  assert.equal(response.statusCode, 200);
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'ok');
  assert.equal(body['steamAppId'], 570);
  assert.equal(body['cached'], false);
  assert.equal(fetchCalls, 1);
  assert.equal(pool.getPayload('960', 6), null);

  await app.close();
});

void test('Steam route fetches appdetails with cc and persists normalized price fields', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('960', 6, {
    title: 'Grand Theft Auto IV',
    steamAppId: 204100,
    psPricesUrl: 'https://psprices.com/us/game/gta-iv',
    psPricesTitle: 'Grand Theft Auto IV',
    psPricesPlatform: 'PS3',
  });

  const requests: string[] = [];

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: (input) => {
      const url =
        input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
      requests.push(url.href);

      if (url.pathname === '/api/appdetails') {
        assert.equal(url.searchParams.get('appids'), '204100');
        assert.equal(url.searchParams.get('cc'), 'ch');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              '204100': {
                success: true,
                data: {
                  is_free: false,
                  price_overview: {
                    currency: 'CHF',
                    initial: 6999,
                    final: 4999,
                    discount_percent: 29,
                  },
                },
              },
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          )
        );
      }

      return Promise.resolve(new Response('{}', { status: 404 }));
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6&cc=CH',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'MISS');
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'ok');
  assert.equal(body['steamAppId'], 204100);
  assert.equal(body['cached'], false);

  const bestPrice = body['bestPrice'] as Record<string, unknown>;
  assert.equal(bestPrice['amount'], 49.99);
  assert.equal(bestPrice['initialAmount'], 69.99);
  assert.equal(bestPrice['discountPercent'], 29);
  assert.equal(bestPrice['currency'], 'CHF');

  const persisted = pool.getPayload('960', 6);
  assert.ok(persisted);
  assert.equal(persisted['steamPriceCountry'], 'CH');
  assert.equal(persisted['steamPriceAmount'], 49.99);
  assert.equal(persisted['steamPriceInitialAmount'], 69.99);
  assert.equal(persisted['steamPriceCurrency'], 'CHF');
  assert.equal(persisted['steamPriceDiscountPercent'], 29);
  assert.equal(persisted['steamPriceSource'], 'steam_store');
  assert.equal(persisted['priceSource'], 'steam_store');
  assert.equal(persisted['priceAmount'], 49.99);
  assert.equal(persisted['priceRegularAmount'], 69.99);
  assert.equal(persisted['priceCurrency'], 'CHF');
  assert.equal(persisted['priceDiscountPercent'], 29);
  assert.equal(persisted['priceIsFree'], false);
  assert.equal(persisted['priceUrl'], 'https://store.steampowered.com/app/204100');
  assert.equal(pool.getSyncEventInsertCount(), 1);
  assert.equal(Array.isArray(requests), true);
  assert.equal(requests.length, 1);

  await app.close();
});

void test('Steam route suppresses sync event writes for discovery rows', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('960', 6, {
    listType: 'discovery',
    title: 'Grand Theft Auto IV',
    steamAppId: 204100,
  });

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            '204100': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'CHF',
                  initial: 6999,
                  final: 4999,
                  discount_percent: 29,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      ),
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6&cc=CH',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(pool.getSyncEventInsertCount(), 0);

  await app.close();
});

void test('Steam route uses cached value when fresh for matching cc', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('1520', 6, {
    steamAppId: 570,
    steamPriceCountry: 'CH',
    steamPriceFetchedAt: '2026-03-10T08:00:00.000Z',
    steamPriceAmount: 19.99,
    steamPriceInitialAmount: 39.99,
    steamPriceCurrency: 'CHF',
    steamPriceDiscountPercent: 50,
    steamPriceIsFree: false,
    steamPriceUrl: 'https://store.steampowered.com/app/570',
  });

  let fetchCalls = 0;
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    nowProvider: () => Date.parse('2026-03-10T12:00:00.000Z'),
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(new Response('{}', { status: 200 }));
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=1520&platformIgdbId=6&cc=ch',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'HIT_FRESH');
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'ok');
  assert.equal(body['cached'], true);
  assert.equal(fetchCalls, 0);

  await app.close();
});

void test('Steam route bypasses cache when query steamAppId differs from persisted steamAppId', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('1520', 6, {
    steamAppId: 570,
    steamPriceCountry: 'CH',
    steamPriceFetchedAt: '2026-03-10T08:00:00.000Z',
    steamPriceAmount: 19.99,
    steamPriceInitialAmount: 39.99,
    steamPriceCurrency: 'CHF',
    steamPriceDiscountPercent: 50,
    steamPriceIsFree: false,
    steamPriceUrl: 'https://store.steampowered.com/app/570',
  });

  let fetchCalls = 0;
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    nowProvider: () => Date.parse('2026-03-10T12:00:00.000Z'),
    fetchImpl: (input) => {
      fetchCalls += 1;
      const url =
        input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
      assert.equal(url.searchParams.get('appids'), '730');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            '730': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'CHF',
                  initial: 1599,
                  final: 999,
                  discount_percent: 37,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=1520&platformIgdbId=6&cc=CH&steamAppId=730',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'MISS');
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'ok');
  assert.equal(body['cached'], false);
  assert.equal(body['steamAppId'], 730);
  assert.equal(fetchCalls, 1);

  await app.close();
});

void test('Steam route serves stale cache and schedules revalidation', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('77', 6, {
    steamAppId: 730,
    steamPriceCountry: 'DE',
    steamPriceFetchedAt: '2026-03-08T08:00:00.000Z',
    steamPriceAmount: 9.99,
    steamPriceCurrency: 'EUR',
  });

  const queuedPayloads: Record<string, unknown>[] = [];
  let fetchCalls = 0;
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    nowProvider: () => Date.parse('2026-03-10T12:00:00.000Z'),
    enqueueRevalidationJob: (payload) => {
      queuedPayloads.push(payload);
    },
    fetchImpl: (input) => {
      fetchCalls += 1;
      const url =
        input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
      assert.equal(url.searchParams.get('cc'), 'de');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            '730': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'EUR',
                  initial: 1299,
                  final: 999,
                  discount_percent: 23,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=77&platformIgdbId=6&cc=de',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'HIT_STALE');
  assert.equal(response.headers['x-gameshelf-steam-price-revalidate'], 'scheduled');
  const body = parseJsonRecord(response.body);
  assert.equal(body['cached'], true);
  assert.equal(fetchCalls, 0);
  assert.equal(queuedPayloads.length, 1);

  await app.close();
});

void test('Steam route refetches when cache country differs', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('77', 6, {
    steamAppId: 730,
    steamPriceCountry: 'CH',
    steamPriceFetchedAt: '2026-03-10T11:00:00.000Z',
    steamPriceAmount: 5,
    steamPriceCurrency: 'CHF',
  });

  let fetchCalls = 0;
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    nowProvider: () => Date.parse('2026-03-10T12:00:00.000Z'),
    fetchImpl: (input) => {
      fetchCalls += 1;
      const url =
        input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
      assert.equal(url.searchParams.get('cc'), 'de');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            '730': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'EUR',
                  initial: 1299,
                  final: 999,
                  discount_percent: 23,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      );
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=77&platformIgdbId=6&cc=de',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'MISS');
  const body = parseJsonRecord(response.body);
  assert.equal(body['cached'], false);
  assert.equal(fetchCalls, 1);
  await app.close();
});

void test('Steam route returns cached unavailable snapshot without upstream fetch', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('100', 6, {
    steamAppId: 1000,
    steamPriceCountry: 'CH',
    steamPriceFetchedAt: '2026-03-10T09:00:00.000Z',
    steamPriceAmount: null,
    steamPriceCurrency: null,
    steamPriceIsFree: null,
  });

  let fetchCalls = 0;
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    nowProvider: () => Date.parse('2026-03-10T12:00:00.000Z'),
    fetchImpl: () => {
      fetchCalls += 1;
      return Promise.resolve(new Response('{}', { status: 200 }));
    },
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=100&platformIgdbId=6&cc=ch',
  });

  assert.equal(response.statusCode, 200);
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'unavailable');
  assert.equal(body['cached'], true);
  assert.equal(fetchCalls, 0);

  await app.close();
});

void test('Steam route preserves existing unified fields when upstream is unavailable', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('77', 6, {
    steamAppId: 730,
    priceSource: 'steam_store',
    priceAmount: 9.99,
    priceCurrency: 'EUR',
    priceRegularAmount: 12.99,
    priceDiscountPercent: 23,
    priceIsFree: false,
    priceUrl: 'https://store.steampowered.com/app/730',
    steamPriceAmount: 9.99,
    steamPriceCurrency: 'EUR',
  });

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            '730': {
              success: false,
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      ),
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=77&platformIgdbId=6',
  });

  assert.equal(response.statusCode, 200);
  const body = parseJsonRecord(response.body);
  assert.equal(body['status'], 'unavailable');

  const persisted = pool.getPayload('77', 6);
  assert.ok(persisted);
  assert.equal(persisted['priceSource'], 'steam_store');
  assert.equal(persisted['priceAmount'], 9.99);
  assert.equal(persisted['priceCurrency'], 'EUR');
  assert.equal(persisted['priceRegularAmount'], 12.99);
  assert.equal(persisted['priceFetchedAt'], undefined);
  assert.equal(typeof persisted['steamPriceFetchedAt'], 'string');

  await app.close();
});

void test('Steam route reaches wishlist sale notification checks during discount transition', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('960', 6, {
    title: 'Grand Theft Auto IV',
    listType: 'wishlist',
    steamAppId: 204100,
    priceAmount: 69.99,
    priceRegularAmount: 69.99,
    priceDiscountPercent: 0,
    priceIsFree: false,
  });

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            '204100': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'USD',
                  initial: 6999,
                  final: 3999,
                  discount_percent: 43,
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        )
      ),
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6',
  });

  assert.equal(response.statusCode, 200);
  assert.equal(pool.getNotificationSettingsReadCount(), 1);
  assert.equal(pool.getNotificationTokenReadCount(), 1);

  await app.close();
});

void test('Steam route returns 502 on Steam upstream failure', async () => {
  const app = Fastify();
  const pool = new GamePoolMock();
  pool.seed('960', 6, { steamAppId: 204100 });

  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () => Promise.resolve(new Response('bad gateway', { status: 502 })),
  });

  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6',
  });

  assert.equal(response.statusCode, 502);
  const body = parseJsonRecord(response.body);
  assert.equal(body['error'], 'Unable to fetch Steam prices.');

  await app.close();
});

// The state a previous check of the appdetails response below left, minus its check times.
const UNCHANGED_STEAM_PRICE_PAYLOAD: Record<string, unknown> = {
  title: 'Grand Theft Auto IV',
  listType: 'wishlist',
  steamAppId: 204100,
  steamPriceCountry: 'CH',
  steamPriceSource: 'steam_store',
  steamPriceUrl: 'https://store.steampowered.com/app/204100',
  steamPriceAmount: 49.99,
  steamPriceCurrency: 'CHF',
  steamPriceInitialAmount: 69.99,
  steamPriceDiscountPercent: 29,
  steamPriceIsFree: false,
  priceSource: 'steam_store',
  priceAmount: 49.99,
  priceCurrency: 'CHF',
  priceRegularAmount: 69.99,
  priceDiscountPercent: 29,
  priceIsFree: false,
  priceUrl: 'https://store.steampowered.com/app/204100',
};

async function checkUnchangedSteamPrice(pool: GamePoolMock): Promise<void> {
  const app = Fastify();
  await registerSteamPricesRoute(app, pool as unknown as Pool, {
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            '204100': {
              success: true,
              data: {
                is_free: false,
                price_overview: {
                  currency: 'CHF',
                  initial: 6999,
                  final: 4999,
                  discount_percent: 29,
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      ),
  });
  const response = await app.inject({
    method: 'GET',
    url: '/v1/steam/prices?igdbGameId=960&platformIgdbId=6&cc=CH',
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['x-gameshelf-steam-price-cache'], 'MISS');
  await app.close();
}

void test('Steam check that only changes the check time skips the sync event while devices are recent', async () => {
  const pool = new GamePoolMock();
  pool.seed('960', 6, { ...UNCHANGED_STEAM_PRICE_PAYLOAD });
  pool.setLastSyncedCheckTime(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());

  await checkUnchangedSteamPrice(pool);

  const persisted = pool.getPayload('960', 6);
  assert.ok(persisted);
  assert.equal(typeof persisted['steamPriceFetchedAt'], 'string');
  assert.equal(pool.getSyncedCheckTimeReadCount(), 1);
  assert.equal(pool.getSyncEventInsertCount(), 0);
});

void test('Steam check that only changes the check time syncs once the devices copy is a week old', async () => {
  const pool = new GamePoolMock();
  pool.seed('960', 6, { ...UNCHANGED_STEAM_PRICE_PAYLOAD });
  pool.setLastSyncedCheckTime(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString());

  await checkUnchangedSteamPrice(pool);

  assert.equal(pool.getSyncedCheckTimeReadCount(), 1);
  assert.equal(pool.getSyncEventInsertCount(), 1);
});
