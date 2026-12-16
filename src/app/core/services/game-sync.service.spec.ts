import 'fake-indexeddb/auto';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Observable, of } from 'rxjs';
import { AppDb } from '../data/app-db';
import { DexieStorageEngine } from '../data/dexie-storage-engine';
import { STORAGE_ENGINE } from '../data/storage-engine';
import { DISCOVERY_POLLUTION_REMEDIATION_META_KEY, GameSyncService } from './game-sync.service';
import { SyncBootstrapProgressService } from './sync-bootstrap-progress.service';
import { DebugLogService } from './debug-log.service';
import { SyncEventsService } from './sync-events.service';
import { PLATFORM_ORDER_STORAGE_KEY, PlatformOrderService } from './platform-order.service';
import {
  PLATFORM_DISPLAY_NAMES_STORAGE_KEY,
  PlatformCustomizationService,
} from './platform-customization.service';
import { ClientSyncOperation, GameEntry, SyncChangeEvent } from '../models/game.models';
import { NetworkConnectivityService } from './network-connectivity.service';
import { RuntimeAvailabilityService } from './runtime-availability.service';

const networkConnectivityMock = {
  initialize: vi.fn(),
  isConnected: vi.fn(() => true),
  onConnectedChange: vi.fn(() => () => {}),
};

const runtimeAvailabilityStatus = signal<'online' | 'offline' | 'service-unreachable' | 'checking'>(
  'online'
);
const runtimeAvailabilityMock = {
  status: runtimeAvailabilityStatus.asReadonly(),
  onStatusChange: vi.fn(() => () => {}),
};

type GameSyncServicePrivate = {
  applyPulledChanges(changes: SyncChangeEvent[]): Promise<void>;
  applyGameChange(
    change: SyncChangeEvent,
    pendingGameOutboxKeys?: ReadonlySet<string>,
    identityCache?: Map<string, GameEntry>
  ): Promise<void>;
  prepareGameUpsertFromChange(
    change: SyncChangeEvent,
    pendingGameOutboxKeys: ReadonlySet<string> | undefined,
    identityCache: Map<string, GameEntry> | undefined
  ): Promise<GameEntry | null>;
  applyTagChange(change: SyncChangeEvent, identityCache?: Map<string, GameEntry>): Promise<void>;
  applyViewChange(change: SyncChangeEvent): Promise<void>;
  applySettingChange(change: SyncChangeEvent): Promise<void>;
  buildPushOperationBatches(
    operations: ClientSyncOperation[],
    maxBatchBytes: number
  ): ClientSyncOperation[][];
  normalizeOptionalPlatformIgdbId(value: unknown): number | null;
  normalizeBaseUrl(value: string): string;
  normalizeNotes(value: unknown): string | null;
  normalizeCustomTitle(custom: unknown, title: string): string | null;
  normalizeCustomPlatform(
    custom: unknown,
    customPlatformIgdbId: number | null,
    platform: string
  ): string | null;
  normalizeCustomPlatformIgdbId(
    customPlatformIgdbId: number | null,
    customPlatform: string | null,
    platformIgdbId: number,
    platform: string
  ): number | null;
  isOnline(): boolean;
  generateOperationId(): string;
  syncNow(): Promise<void>;
  startSyncNowIfPossible(): Promise<boolean>;
  resetLocalSyncStatePromise: Promise<boolean> | null;
  pushOutbox(): Promise<void>;
  pullChanges(): Promise<void>;
  replayRecentChangesIfDue(): Promise<void>;
  runDiscoveryPollutionRemediationIfNeeded(): Promise<void>;
  requestPersistentStorage(): Promise<void>;
  activeSyncPromise: Promise<void> | null;
  syncInFlight: boolean;
  initialized: boolean;
  baseUrl: string;
  httpClient: {
    post: (url: string, body: unknown) => Observable<unknown>;
  };
  syncEvents: {
    emitChanged: () => void;
  };
};

describe('GameSyncService', () => {
  let db: AppDb;
  let service: GameSyncService;
  let servicePrivate: GameSyncServicePrivate;
  let platformOrderService: PlatformOrderService;
  let platformCustomizationService: PlatformCustomizationService;
  let syncBootstrapProgress: SyncBootstrapProgressService;

  function createBaseGame(
    overrides: Partial<Record<string, unknown>> = {}
  ): Record<string, unknown> {
    return {
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Game',
      platform: 'Switch',
      listType: 'collection',
      coverSource: 'igdb',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  beforeEach(async () => {
    TestBed.resetTestingModule();
    networkConnectivityMock.initialize.mockReset();
    networkConnectivityMock.isConnected.mockReset();
    networkConnectivityMock.onConnectedChange.mockReset();
    networkConnectivityMock.isConnected.mockReturnValue(true);
    networkConnectivityMock.onConnectedChange.mockReturnValue(() => {});
    runtimeAvailabilityStatus.set('online');
    runtimeAvailabilityMock.onStatusChange.mockReset();
    runtimeAvailabilityMock.onStatusChange.mockReturnValue(() => {});

    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        AppDb,
        { provide: STORAGE_ENGINE, useExisting: DexieStorageEngine },
        GameSyncService,
        SyncEventsService,
        SyncBootstrapProgressService,
        PlatformOrderService,
        PlatformCustomizationService,
        DebugLogService,
        { provide: NetworkConnectivityService, useValue: networkConnectivityMock },
        { provide: RuntimeAvailabilityService, useValue: runtimeAvailabilityMock },
      ],
    });

    db = TestBed.inject(AppDb);
    await db.syncMeta.put({ key: 'bootstrapV1', value: 'done' });
    service = TestBed.inject(GameSyncService);
    servicePrivate = service as unknown as GameSyncServicePrivate;
    platformOrderService = TestBed.inject(PlatformOrderService);
    platformCustomizationService = TestBed.inject(PlatformCustomizationService);
    syncBootstrapProgress = TestBed.inject(SyncBootstrapProgressService);
  });

  afterEach(async () => {
    if (servicePrivate.activeSyncPromise) {
      await servicePrivate.activeSyncPromise;
    }
    await db.delete();
  });

  it('normalizes pulled game notes line endings to LF', async () => {
    const change: SyncChangeEvent = {
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: {
        igdbGameId: '123',
        platformIgdbId: 130,
        title: 'Game',
        platform: 'Switch',
        listType: 'collection',
        notes: 'Line 1\r\nLine 2',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    };

    await servicePrivate.applyGameChange(change);

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.notes).toBe('Line 1\nLine 2');
  });

  it('normalizes empty pulled notes to null', async () => {
    const change: SyncChangeEvent = {
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: {
        igdbGameId: '123',
        platformIgdbId: 130,
        title: 'Game',
        platform: 'Switch',
        listType: 'collection',
        notes: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    };

    await servicePrivate.applyGameChange(change);

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.notes).toBeNull();
  });

  it('normalizes pulled placeholder notes to null', async () => {
    const change: SyncChangeEvent = {
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ notes: '  <p><br></p>  ' }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    };

    await servicePrivate.applyGameChange(change);
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.notes).toBeNull();
  });

  it('preserves missing enteredCollectionAt on sync pulls and accepts explicit null', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ updatedAt: '2026-02-01T00:00:00.000Z' }),
      serverTimestamp: '2026-02-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBe('2025-08-05T00:00:00.000Z');

    await servicePrivate.applyGameChange({
      eventId: '2',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        updatedAt: '2026-03-01T00:00:00.000Z',
        enteredCollectionAt: null,
      }),
      serverTimestamp: '2026-03-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBeNull();
  });

  it('reads completedAt from sync pulls and keeps the local date when the payload omits it', async () => {
    const read = async (): Promise<string | null | undefined> =>
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.completedAt;
    const pull = (eventId: string, payload: Record<string, unknown>) =>
      servicePrivate.applyGameChange({
        eventId,
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({ updatedAt: '2026-02-01T00:00:00.000Z', ...payload }),
        serverTimestamp: '2026-02-01T00:00:00.000Z',
      });

    await pull('1', { status: 'completed', completedAt: '2025-05-05T12:00:00.000Z' });
    expect(await read()).toBe('2025-05-05T12:00:00.000Z');

    // Payloads from versions without the field keep the date while it still applies.
    await pull('2', { status: 'replay' });
    expect(await read()).toBe('2025-05-05T12:00:00.000Z');
    await pull('3', { status: 'playing' });
    expect(await read()).toBeNull();

    await pull('4', { status: 'completed', completedAt: 'not a date' });
    expect(await read()).toBeNull();
  });

  it('treats invalid enteredCollectionAt values on sync pulls as null instead of coercing them to now', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '3',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        updatedAt: '2026-04-01T00:00:00.000Z',
        enteredCollectionAt: 'not-a-real-timestamp',
      }),
      serverTimestamp: '2026-04-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBeNull();
  });

  it('treats non-string enteredCollectionAt values on sync pulls as null instead of coercing them to now', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        updatedAt: '2026-05-01T00:00:00.000Z',
        enteredCollectionAt: 1711929600000,
      }),
      serverTimestamp: '2026-05-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBeNull();
  });

  it('clears enteredCollectionAt on wishlist sync pulls when the payload omits it', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        listType: 'wishlist',
        updatedAt: '2026-02-01T00:00:00.000Z',
      }),
      serverTimestamp: '2026-02-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.listType).toBe('wishlist');
    expect(stored?.enteredCollectionAt).toBeNull();
  });

  it('trims wishlist listType values on sync pulls before clearing enteredCollectionAt', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '2',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        listType: ' wishlist ',
        updatedAt: '2026-02-02T00:00:00.000Z',
      }),
      serverTimestamp: '2026-02-02T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.listType).toBe('wishlist');
    expect(stored?.enteredCollectionAt).toBeNull();
  });

  it('backfills missing enteredCollectionAt from createdAt on pulled collection games', async () => {
    await servicePrivate.applyGameChange({
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      }),
      serverTimestamp: '2026-02-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBe('2024-01-01T00:00:00.000Z');

    await db.games.update(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.id as number,
      {
        enteredCollectionAt: null,
        createdAt: '2023-12-15T00:00:00.000Z',
      }
    );

    await servicePrivate.applyGameChange({
      eventId: '2',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        createdAt: '2024-06-01T00:00:00.000Z',
        updatedAt: '2024-06-02T00:00:00.000Z',
      }),
      serverTimestamp: '2026-03-01T00:00:00.000Z',
    });

    expect(
      (await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first())
        ?.enteredCollectionAt
    ).toBe('2023-12-15T00:00:00.000Z');
  });

  it('normalizes pulled repeated empty paragraph placeholders to null', async () => {
    const change: SyncChangeEvent = {
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ notes: '<p></p><p></p>' }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    };

    await servicePrivate.applyGameChange(change);
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.notes).toBeNull();
  });

  it('sanitizes pulled notes HTML and preserves meaningful whitespace', async () => {
    const change: SyncChangeEvent = {
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ notes: '  hello<script>alert(1)</script>  ' }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    };

    await servicePrivate.applyGameChange(change);
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.notes).toBe('  hello  ');
  });

  it('applies game delete changes for existing records and ignores invalid identity', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '2',
      entityType: 'game',
      operation: 'delete',
      payload: { igdbGameId: '123', platformIgdbId: 130 },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const removed = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['123', 130])
      .first();
    expect(removed).toBeUndefined();

    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '3',
      entityType: 'game',
      operation: 'delete',
      payload: { igdbGameId: '123', platformIgdbId: 'invalid' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stillThere = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['123', 130])
      .first();
    expect(stillThere).toBeDefined();
  });

  it('normalizes game upsert fallbacks for title/platform/list type/cover source and tag ids', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        igdbGameId: '  777  ',
        platformIgdbId: '130',
        title: '  ',
        platform: '',
        listType: 'invalid',
        coverSource: 'invalid',
        tagIds: [1, 1, 2, -3, 'bad'],
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['777', 130]).first();
    expect(stored?.title).toBe('Unknown title');
    expect(stored?.platform).toBe('Unknown platform');
    expect(stored?.listType).toBe('collection');
    expect(stored?.coverSource).toBe('none');
    expect(stored?.tagIds).toEqual([1, 2]);
  });

  it('ignores pulled discovery game upserts', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4-discovery',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        igdbGameId: '194558',
        platformIgdbId: 6,
        listType: 'discovery',
        discoverySource: 'recent',
      }),
      serverTimestamp: '2026-03-05T14:15:00.000Z',
    });

    const stored = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['194558', 6])
      .first();
    expect(stored).toBeUndefined();
  });

  it('deletes existing local game when pulled discovery upsert arrives', async () => {
    await db.games.put({
      igdbGameId: '194558',
      platformIgdbId: 6,
      title: 'Arknights: Endfield',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PC',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-03-05T14:15:12.648Z',
      updatedAt: '2026-03-05T14:15:12.648Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4-discovery-delete-local',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        igdbGameId: '194558',
        platformIgdbId: 6,
        listType: 'discovery',
        discoverySource: 'recent',
      }),
      serverTimestamp: '2026-03-05T14:15:00.000Z',
    });

    const stored = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['194558', 6])
      .first();
    expect(stored).toBeUndefined();
  });

  it('keeps existing local game when discovery upsert matches pending local outbox write', async () => {
    const now = '2026-01-01T00:00:00.000Z';
    await db.games.put({
      igdbGameId: '194558',
      platformIgdbId: 6,
      title: 'Arknights: Endfield',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PC',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: now,
      updatedAt: now,
    });
    await db.outbox.put({
      opId: 'pending-194558-6',
      entityType: 'game',
      operation: 'upsert',
      payload: { igdbGameId: '194558', platformIgdbId: 6 },
      clientTimestamp: now,
      createdAt: now,
      attemptCount: 0,
      lastError: null,
    });

    await servicePrivate.applyGameChange({
      eventId: '4-discovery-keep-local',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        igdbGameId: '194558',
        platformIgdbId: 6,
        listType: 'discovery',
        discoverySource: 'recent',
      }),
      serverTimestamp: '2026-03-05T14:15:00.000Z',
    });

    const stored = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['194558', 6])
      .first();
    expect(stored?.listType).toBe('collection');
  });

  it('keeps local game on discovery pull via applyPulledChanges when matching outbox write exists', async () => {
    const now = '2026-01-01T00:00:00.000Z';
    await db.games.put({
      igdbGameId: '194558',
      platformIgdbId: 6,
      title: 'Arknights: Endfield',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PC',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: now,
      updatedAt: now,
    });
    await db.outbox.put({
      opId: 'pending-194558-6-2',
      entityType: 'game',
      operation: 'upsert',
      payload: { igdbGameId: '194558', platformIgdbId: 6 },
      clientTimestamp: now,
      createdAt: now,
      attemptCount: 0,
      lastError: null,
    });

    await servicePrivate.applyPulledChanges([
      {
        eventId: '4-discovery-keep-local-transactional',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          igdbGameId: '194558',
          platformIgdbId: 6,
          listType: 'discovery',
          discoverySource: 'recent',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const stored = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['194558', 6])
      .first();
    expect(stored?.listType).toBe('collection');
  });

  it('falls back to local auto id when pulled id collides with an unrelated local row', async () => {
    await db.games.put({
      id: 218,
      igdbGameId: '999',
      platformIgdbId: 48,
      title: 'Existing Local',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PlayStation 4',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4c-id-collision',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        id: 218,
        igdbGameId: '1234',
        platformIgdbId: 130,
        title: 'Pulled Game',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const localRow = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['999', 48])
      .first();
    const pulledRow = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['1234', 130])
      .first();

    expect(localRow?.id).toBe(218);
    expect(localRow?.title).toBe('Existing Local');
    expect(pulledRow).toBeDefined();
    expect(pulledRow?.title).toBe('Pulled Game');
    expect(pulledRow?.id).not.toBe(218);
  });

  it('strict-normalizes pulled metacritic/hltb and list metadata fields', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4b',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        hltbMainHours: -4,
        hltbMainExtraHours: 21.234,
        hltbCompletionistHours: 'not-a-number',
        metacriticScore: 777,
        metacriticUrl: 'https://www.metacritic.com/game/example/',
        collections: [' Series A ', 'Series A', '', 3],
        collectionIds: [12, 12, '340', '7.5', 'x'],
        genres: [' Action ', 'Action', ''],
        themes: [' Fantasy ', 'Fantasy', ''],
        themeIds: [1, 1, '2', '2.5', '10x', 'x'],
        keywords: [' Zelda ', 'Zelda', ''],
        keywordIds: [10, 10, '11', '11.8', '20x', 'x'],
        similarGameIgdbIds: ['123', '123', 'bad', 456],
        releaseYear: 1700,
        releaseDate: '',
        rating: '6',
        status: 'invalid',
        gameType: 'invalid',
        coverUrl: 'not-a-url',
        createdAt: 'not-a-date',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.hltbMainHours).toBeNull();
    expect(stored?.hltbMainExtraHours).toBe(21.2);
    expect(stored?.hltbCompletionistHours).toBeNull();
    expect(stored?.metacriticScore).toBeNull();
    expect(stored?.metacriticUrl).toBe('https://www.metacritic.com/game/example/');
    expect(stored?.collections).toEqual(['Series A']);
    expect(stored?.collectionIds).toEqual([12, 340]);
    expect(stored?.genres).toEqual(['Action']);
    expect(stored?.themes).toEqual(['Fantasy']);
    expect(stored?.themeIds).toEqual([1, 2]);
    expect(stored?.keywords).toEqual(['Zelda']);
    expect(stored?.keywordIds).toEqual([10, 11]);
    expect(stored?.similarGameIgdbIds).toEqual(['123', '456']);
    expect(stored?.releaseYear).toBeNull();
    expect(stored?.releaseDate).toBeNull();
    expect(stored?.rating).toBeNull();
    expect(stored?.status).toBeNull();
    expect(stored?.gameType).toBeNull();
    expect(stored?.coverUrl).toBeNull();
    expect(stored?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps series ids unset or stored when a pulled upsert has none or null', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4c-series-unknown',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ collectionIds: null }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const unknown = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['123', 130])
      .first();
    expect(unknown?.collectionIds).toBeUndefined();

    await servicePrivate.applyGameChange({
      eventId: '4c-series-known',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ collectionIds: [12] }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    await servicePrivate.applyGameChange({
      eventId: '4c-series-null-again',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ collectionIds: null }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.collectionIds).toEqual([12]);
  });

  it('preserves existing enriched arrays when a pulled upsert omits them', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      collectionIds: [12],
      themes: ['Action'],
      themeIds: [1],
      keywords: ['aliens'],
      keywordIds: [10],
      websites: [
        {
          provider: 'steam',
          providerLabel: 'Steam',
          url: 'https://store.steampowered.com/app/123',
          typeId: 13,
          typeName: 'Steam',
          trusted: true,
        },
      ],
      screenshots: [
        {
          id: 5673,
          imageId: 'hjnzngnrtwr82jzmmkef',
          url: 'https://images.igdb.com/igdb/image/upload/t_720p/hjnzngnrtwr82jzmmkef.jpg',
          width: 1280,
          height: 720,
        },
      ],
      videos: [
        {
          id: 3164,
          name: 'Next-gen Launch Trailer',
          videoId: 'PIF_fqFZEuk',
          url: 'https://www.youtube.com/watch?v=PIF_fqFZEuk',
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4c-preserve-enrichment-arrays',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        title: 'Updated Title',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.title).toBe('Updated Title');
    expect(stored?.collectionIds).toEqual([12]);
    expect(stored?.themes).toEqual(['Action']);
    expect(stored?.themeIds).toEqual([1]);
    expect(stored?.keywords).toEqual(['aliens']);
    expect(stored?.keywordIds).toEqual([10]);
    expect(stored?.websites).toEqual([
      {
        provider: 'steam',
        providerLabel: 'Steam',
        url: 'https://store.steampowered.com/app/123',
        typeId: 13,
        typeName: 'Steam',
        trusted: true,
      },
    ]);
    expect(stored?.screenshots).toHaveLength(1);
    expect(stored?.videos).toHaveLength(1);
  });

  it('preserves existing provider override query fields and lock flags when pulled upsert omits them', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      hltbMatchGameId: 7002,
      hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      hltbMatchQueryTitle: 'Stored HLTB',
      hltbMatchQueryReleaseYear: 2007,
      hltbMatchQueryPlatform: 'Wii',
      hltbMatchLocked: true,
      reviewMatchQueryTitle: 'Stored Review',
      reviewMatchQueryReleaseYear: 2008,
      reviewMatchQueryPlatform: 'Wii',
      reviewMatchPlatformIgdbId: 5,
      reviewMatchMobygamesGameId: 777,
      reviewMatchLocked: true,
      psPricesMatchLocked: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4c-preserve-provider-overrides',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        title: 'Updated Title',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.title).toBe('Updated Title');
    expect(stored?.hltbMatchGameId).toBe(7002);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7002');
    expect(stored?.hltbMatchQueryTitle).toBe('Stored HLTB');
    expect(stored?.hltbMatchQueryReleaseYear).toBe(2007);
    expect(stored?.hltbMatchQueryPlatform).toBe('Wii');
    expect(stored?.hltbMatchLocked).toBe(true);
    expect(stored?.reviewMatchQueryTitle).toBe('Stored Review');
    expect(stored?.reviewMatchQueryReleaseYear).toBe(2008);
    expect(stored?.reviewMatchQueryPlatform).toBe('Wii');
    expect(stored?.reviewMatchPlatformIgdbId).toBe(5);
    expect(stored?.reviewMatchMobygamesGameId).toBe(777);
    expect(stored?.reviewMatchLocked).toBe(true);
    expect(stored?.psPricesMatchLocked).toBe(true);
  });

  it('takes HLTB and review fetch dates from pulled payloads, keeping stored ones when omitted', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      hltbFetchedAt: '2026-10-01T00:00:00.000Z',
      reviewFetchedAt: '2026-10-02T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: 'fetched-at-pull',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ hltbFetchedAt: ' 2026-11-01T10:00:00.000Z ' }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.hltbFetchedAt).toBe('2026-11-01T10:00:00.000Z');
    expect(stored?.reviewFetchedAt).toBe('2026-10-02T00:00:00.000Z');
  });

  it('overwrites provider override query fields and lock flags when pulled upsert explicitly provides values', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      hltbMatchGameId: 7002,
      hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      hltbMatchQueryTitle: 'Stored HLTB',
      hltbMatchQueryReleaseYear: 2007,
      hltbMatchQueryPlatform: 'Wii',
      hltbMatchLocked: true,
      reviewMatchQueryTitle: 'Stored Review',
      reviewMatchQueryReleaseYear: 2008,
      reviewMatchQueryPlatform: 'Wii',
      reviewMatchPlatformIgdbId: 5,
      reviewMatchMobygamesGameId: 777,
      reviewMatchLocked: true,
      psPricesMatchLocked: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4d-overwrite-provider-overrides',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        hltbMatchGameId: 7003,
        hltbMatchUrl: '  https://howlongtobeat.com/game/7003  ',
        hltbMatchQueryTitle: '  New HLTB Query  ',
        hltbMatchQueryReleaseYear: null,
        hltbMatchQueryPlatform: '   ',
        hltbMatchLocked: false,
        reviewMatchQueryTitle: null,
        reviewMatchQueryReleaseYear: '2009',
        reviewMatchQueryPlatform: '  PS5  ',
        reviewMatchPlatformIgdbId: 167,
        reviewMatchMobygamesGameId: null,
        reviewMatchLocked: false,
        psPricesMatchLocked: false,
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.hltbMatchGameId).toBe(7003);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7003');
    expect(stored?.hltbMatchQueryTitle).toBe('New HLTB Query');
    expect(stored?.hltbMatchQueryReleaseYear).toBeNull();
    expect(stored?.hltbMatchQueryPlatform).toBeNull();
    expect(stored?.hltbMatchLocked).toBe(false);
    expect(stored?.reviewMatchQueryTitle).toBeNull();
    expect(stored?.reviewMatchQueryReleaseYear).toBe(2009);
    expect(stored?.reviewMatchQueryPlatform).toBe('PS5');
    expect(stored?.reviewMatchPlatformIgdbId).toBe(167);
    expect(stored?.reviewMatchMobygamesGameId).toBeNull();
    expect(stored?.reviewMatchLocked).toBe(false);
    expect(stored?.psPricesMatchLocked).toBe(false);
  });

  it('stores compatStatus from a pulled upsert', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4e1-compat-status',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        compatStatus: 'perfect',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.compatStatus).toBe('perfect');
  });

  it('preserves existing compatStatus when a pulled upsert omits it', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      compatStatus: 'playable',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4e2-preserve-compat-status',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        title: 'Updated Title',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.compatStatus).toBe('playable');
  });

  it('stores pulled copies and keeps local ones when a pulled upsert omits them', async () => {
    const sourceCopy = {
      source: 'launchbox',
      entryId: 'lb-1',
      title: 'Stored',
      kind: 'nas',
      label: 'LaunchBox',
      status: 'present',
    };
    await servicePrivate.applyGameChange({
      eventId: '4e2-copies',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        copies: [{ locationId: 'ps-vita', addedAt: '2026-12-09T00:00:00.000Z' }],
        sourceCopies: [sourceCopy],
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    const read = () => db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect((await read())?.copies).toEqual([
      { locationId: 'ps-vita', addedAt: '2026-12-09T00:00:00.000Z' },
    ]);
    expect((await read())?.sourceCopies).toEqual([sourceCopy]);

    // A device on an older build pushes the game without either field.
    await servicePrivate.applyGameChange({
      eventId: '4e2-copies-omitted',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ title: 'Updated Title' }),
      serverTimestamp: '2026-01-01T00:00:01.000Z',
    });
    expect((await read())?.copies).toHaveLength(1);
    expect((await read())?.sourceCopies).toEqual([sourceCopy]);

    // The server clears source copies explicitly; the user removed every manual copy.
    await servicePrivate.applyGameChange({
      eventId: '4e2-copies-cleared',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ copies: [], sourceCopies: null }),
      serverTimestamp: '2026-01-01T00:00:02.000Z',
    });
    expect((await read())?.copies).toEqual([]);
    expect((await read())?.sourceCopies).toBeNull();
  });

  it('leaves copies absent when neither side has them', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4e2-no-copies',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({}),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored && 'copies' in stored).toBe(false);
    expect(stored?.sourceCopies).toBeNull();
  });

  it('discards an invalid compatStatus from a pulled upsert', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4e3-invalid-compat-status',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        compatStatus: 'bogus',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.compatStatus).toBeNull();
  });

  it('normalizes scheme-less HLTB match urls from pulled upserts', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4e-normalize-hltb-url',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        hltbMatchGameId: 7003,
        hltbMatchUrl: '  //howlongtobeat.com/game/7003  ',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.hltbMatchGameId).toBe(7003);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7003');
  });

  it('preserves existing HLTB match identity when pulled upsert omits the new exact-match fields', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      hltbMatchGameId: 7002,
      hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4f-preserve-hltb-identity',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        title: 'Updated Title',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.title).toBe('Updated Title');
    expect(stored?.hltbMatchGameId).toBe(7002);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7002');
  });

  it('normalizes and replaces media arrays when pulled upsert includes media fields', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      screenshots: [{ id: 1, imageId: 'old', url: '', width: 1, height: 1 }],
      videos: [{ id: 1, name: 'Old', videoId: 'PIF_fqFZEuk', url: '' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4d-replace-media-arrays',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        screenshots: [
          { id: '2', image_id: 'new-image', width: '1280', height: '720' },
          { id: 2, image_id: 'new-image' },
        ],
        videos: [
          { id: '3', name: ' Trailer ', video_id: 'abc def' },
          { id: 3, name: 'Duplicate', video_id: 'abc def' },
        ],
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.screenshots).toEqual([
      {
        id: 2,
        imageId: 'new-image',
        url: 'https://images.igdb.com/igdb/image/upload/t_720p/new-image.jpg',
        width: 1280,
        height: 720,
      },
    ]);
    expect(stored?.videos).toEqual([
      {
        id: 3,
        name: 'Trailer',
        videoId: 'abc def',
        url: 'https://www.youtube.com/watch?v=abc%20def',
      },
    ]);
  });

  it('normalizes and replaces websites when pulled upsert includes websites', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      websites: [
        {
          provider: 'steam',
          providerLabel: 'Steam',
          url: 'https://store.steampowered.com/app/1',
          typeId: 13,
          typeName: 'Steam',
          trusted: true,
        },
      ],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange({
      eventId: '4d-replace-websites',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        websites: [
          {
            provider: 'xbox',
            providerLabel: ' Xbox ',
            url: '//www.xbox.com/en-us/games/store/test/9TEST',
            typeId: '22',
            typeName: ' Xbox ',
            trusted: false,
          },
          {
            provider: 'xbox',
            providerLabel: 'Duplicate',
            url: 'https://www.xbox.com/en-us/games/store/test/9TEST',
            typeId: '22',
            typeName: 'Xbox',
            trusted: true,
          },
          {
            provider: 'steam',
            providerLabel: 'Steam',
            url: 'https://user:pass@store.steampowered.com/app/620',
            typeId: '13',
            typeName: 'Steam',
            trusted: true,
          },
          {
            provider: 'bad-provider',
            providerLabel: 'Nintendo',
            url: 'https://www.nintendo.com/us/store/products/test/',
            typeId: '24',
            typeName: 'Nintendo',
            trusted: true,
          },
        ],
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.websites).toEqual([
      {
        provider: 'xbox',
        providerLabel: 'Xbox',
        url: 'https://www.xbox.com/en-us/games/store/test/9TEST',
        typeId: 22,
        typeName: 'Xbox',
        trusted: false,
      },
      {
        provider: null,
        providerLabel: 'Nintendo',
        url: 'https://www.nintendo.com/us/store/products/test/',
        typeId: 24,
        typeName: 'Nintendo',
        trusted: true,
      },
    ]);
  });

  it('accepts half-step ratings in pulled game payloads', async () => {
    await servicePrivate.applyGameChange({
      eventId: '4c',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        rating: '4.5',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.rating).toBe(4.5);
  });

  it('normalizes custom metadata in game upserts', async () => {
    await servicePrivate.applyGameChange({
      eventId: '5',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        customTitle: '  Custom Game  ',
        customPlatform: '  Custom Switch  ',
        customPlatformIgdbId: 999,
        customCoverUrl: '  data:image/png;base64,AAA  ',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.customTitle).toBe('Custom Game');
    expect(stored?.customPlatform).toBe('Custom Switch');
    expect(stored?.customPlatformIgdbId).toBe(999);
    expect(stored?.customCoverUrl).toBe('data:image/png;base64,AAA');
  });

  it('drops custom metadata when equivalent to defaults or invalid', async () => {
    await servicePrivate.applyGameChange({
      eventId: '6',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        title: 'Game',
        platform: 'Switch',
        customTitle: 'Game',
        customPlatform: 'Switch',
        customPlatformIgdbId: 130,
        customCoverUrl: 'ftp://not-allowed.example',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.customTitle).toBeNull();
    expect(stored?.customPlatform).toBeNull();
    expect(stored?.customPlatformIgdbId).toBeNull();
    expect(stored?.customCoverUrl).toBeNull();
  });

  it('accepts http/https custom cover urls in pulled game payloads', async () => {
    await servicePrivate.applyGameChange({
      eventId: '6b',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        customCoverUrl: ' https://images.example.com/custom-cover.jpg ',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.customCoverUrl).toBe('https://images.example.com/custom-cover.jpg');
  });

  it('accepts protocol-relative custom cover urls in pulled game payloads', async () => {
    await servicePrivate.applyGameChange({
      eventId: '6b-protocol-relative',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        customCoverUrl: ' //images.example.com/custom-cover.jpg ',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.customCoverUrl).toBe('https://images.example.com/custom-cover.jpg');
  });

  it('rejects credentialed http/https custom cover urls in pulled game payloads', async () => {
    await servicePrivate.applyGameChange({
      eventId: '6b-credentials',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        customCoverUrl: 'https://user:pass@images.example.com/custom-cover.jpg',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.customCoverUrl).toBeNull();
  });

  it('preserves local cover fields for collection games when a pending outbox write exists', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: 'https://local.example.com/cover.jpg',
      customCoverUrl: 'https://local.example.com/custom-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange(
      {
        eventId: '6c',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          title: 'Server Title',
          coverUrl: 'https://server.example.com/cover.jpg',
          customCoverUrl: 'https://server.example.com/custom-cover.jpg',
          coverSource: 'igdb',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
      new Set(['123::130'])
    );

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.title).toBe('Server Title');
    expect(stored?.coverUrl).toBe('https://local.example.com/cover.jpg');
    expect(stored?.customCoverUrl).toBe('https://local.example.com/custom-cover.jpg');
    expect(stored?.coverSource).toBe('thegamesdb');
  });

  it('preserves intentional local cover clears when a pending outbox write exists', async () => {
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      customCoverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyGameChange(
      {
        eventId: '6c-null-clear',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          title: 'Server Title',
          coverUrl: 'https://server.example.com/cover.jpg',
          customCoverUrl: 'https://server.example.com/custom-cover.jpg',
          coverSource: 'igdb',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
      new Set(['123::130'])
    );

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.title).toBe('Server Title');
    expect(stored?.coverUrl).toBeNull();
    expect(stored?.customCoverUrl).toBeNull();
    expect(stored?.coverSource).toBe('none');
  });

  it('normalizes mobyScore, mobygamesGameId, and review source fields in game upserts', async () => {
    await servicePrivate.applyGameChange({
      eventId: '7-mobygames',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        reviewScore: 88,
        reviewUrl: 'https://www.mobygames.com/game/42/sonic/',
        reviewSource: 'mobygames',
        mobyScore: 8.8,
        mobygamesGameId: 42,
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.reviewScore).toBe(88);
    expect(stored?.reviewSource).toBe('mobygames');
    expect(stored?.mobyScore).toBe(8.8);
    expect(stored?.mobygamesGameId).toBe(42);
    expect(stored?.metacriticScore).toBeNull();
    expect(stored?.metacriticUrl).toBeNull();
  });

  it('scales MobyGames reviewScore from 0–10 to 0–100 when reviewSource is mobygames', async () => {
    await servicePrivate.applyGameChange({
      eventId: '7b-decimal-review',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        reviewScore: 8.8,
        reviewUrl: 'https://www.mobygames.com/game/42/sonic/',
        reviewSource: 'mobygames',
        mobyScore: 8.8,
        mobygamesGameId: 42,
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.reviewScore).toBe(88);
    expect(stored?.reviewSource).toBe('mobygames');
    expect(stored?.mobyScore).toBe(8.8);
  });

  it('does not scale MobyGames reviewScore when it differs from mobyScore (critic_score case)', async () => {
    await servicePrivate.applyGameChange({
      eventId: '7c-critic-score',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        reviewScore: 75,
        reviewUrl: 'https://www.mobygames.com/game/42/sonic/',
        reviewSource: 'mobygames',
        mobyScore: 7.5,
        mobygamesGameId: 42,
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.reviewScore).toBe(75);
    expect(stored?.reviewSource).toBe('mobygames');
    expect(stored?.mobyScore).toBe(7.5);
  });

  it('scales MobyGames reviewScore via ≤10 heuristic when mobyScore is absent', async () => {
    await servicePrivate.applyGameChange({
      eventId: '7d-no-mobyscore',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        reviewScore: 8.8,
        reviewUrl: 'https://www.mobygames.com/game/42/sonic/',
        reviewSource: 'mobygames',
        mobygamesGameId: 42,
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.reviewScore).toBe(88);
    expect(stored?.reviewSource).toBe('mobygames');
    expect(stored?.mobyScore).toBeNull();
  });

  it('normalizes metacritic review source and does not set moby fields', async () => {
    await servicePrivate.applyGameChange({
      eventId: '8-metacritic',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        reviewScore: 91,
        reviewUrl: 'https://www.metacritic.com/game/some-game/',
        reviewSource: 'metacritic',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.reviewScore).toBe(91);
    expect(stored?.reviewSource).toBe('metacritic');
    expect(stored?.metacriticScore).toBe(91);
    expect(stored?.metacriticUrl).toBe('https://www.metacritic.com/game/some-game/');
    expect(stored?.mobyScore).toBeNull();
    expect(stored?.mobygamesGameId).toBeNull();
  });

  it('applies tag delete and updates games containing deleted tag', async () => {
    await db.tags.put({
      id: 7,
      name: 'ToDelete',
      color: '#123456',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.games.put({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Stored',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      tagIds: [7, 8],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyTagChange({
      eventId: '7',
      entityType: 'tag',
      operation: 'delete',
      payload: { id: 7 },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const deletedTag = await db.tags.get(7);
    expect(deletedTag).toBeUndefined();
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    expect(stored?.tagIds).toEqual([8]);
  });

  it('normalizes tag upsert defaults', async () => {
    await servicePrivate.applyTagChange({
      eventId: '8',
      entityType: 'tag',
      operation: 'upsert',
      payload: { id: 5, name: '  ', color: '  ' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.tags.get(5);
    expect(stored?.name).toBe('Tag 5');
    expect(stored?.color).toBe('#3880ff');
  });

  it('normalizes view upsert defaults and supports delete', async () => {
    await servicePrivate.applyViewChange({
      eventId: '9',
      entityType: 'view',
      operation: 'upsert',
      payload: { id: 11, name: '  ', listType: 'bad', filters: null, groupBy: null },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const stored = await db.views.get(11);
    expect(stored?.name).toBe('Saved View');
    expect(stored?.listType).toBe('collection');
    expect(stored?.groupBy).toBe('none');
    expect(stored?.filters.sortField).toBe('title');

    await servicePrivate.applyViewChange({
      eventId: '10',
      entityType: 'view',
      operation: 'delete',
      payload: { id: 11 },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    const removed = await db.views.get(11);
    expect(removed).toBeUndefined();
  });

  it('applies setting upsert/delete and refreshes dependent services', async () => {
    const orderRefreshSpy = vi.spyOn(platformOrderService, 'refreshFromStorage');
    const displayRefreshSpy = vi.spyOn(platformCustomizationService, 'refreshFromStorage');

    await servicePrivate.applySettingChange({
      eventId: '11',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: PLATFORM_ORDER_STORAGE_KEY, value: '["130"]' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(localStorage.getItem(PLATFORM_ORDER_STORAGE_KEY)).toBe('["130"]');
    expect(orderRefreshSpy).toHaveBeenCalled();

    await servicePrivate.applySettingChange({
      eventId: '12',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: PLATFORM_DISPLAY_NAMES_STORAGE_KEY, value: '{"130":"Switch"}' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(localStorage.getItem(PLATFORM_DISPLAY_NAMES_STORAGE_KEY)).toBe('{"130":"Switch"}');
    expect(displayRefreshSpy).toHaveBeenCalled();

    await servicePrivate.applySettingChange({
      eventId: '13',
      entityType: 'setting',
      operation: 'delete',
      payload: { key: PLATFORM_ORDER_STORAGE_KEY },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(localStorage.getItem(PLATFORM_ORDER_STORAGE_KEY)).toBeNull();
  });

  it('builds operation batches under byte budget', () => {
    const operations = [
      {
        opId: '1',
        entityType: 'game',
        operation: 'upsert',
        payload: { a: 'x'.repeat(60) },
        clientTimestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        opId: '2',
        entityType: 'game',
        operation: 'upsert',
        payload: { a: 'y'.repeat(60) },
        clientTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ];

    const batches = servicePrivate.buildPushOperationBatches(
      operations as ClientSyncOperation[],
      140
    );
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat().map((entry: { opId: string }) => entry.opId)).toEqual(['1', '2']);
  });

  it('normalizes helper values for ids/base url and notes', () => {
    expect(servicePrivate.normalizeOptionalPlatformIgdbId('abc')).toBeNull();
    expect(servicePrivate.normalizeOptionalPlatformIgdbId('130')).toBe(130);
    expect(servicePrivate.normalizeBaseUrl('https://api.example.com///')).toBe(
      'https://api.example.com'
    );
    expect(servicePrivate.normalizeNotes('   ')).toBeNull();
    expect(servicePrivate.normalizeNotes('\r\nLine 1\r\n')).toBe('\nLine 1\n');
    expect(
      (
        service as unknown as { normalizeExternalUrl: (value: unknown) => string | null }
      ).normalizeExternalUrl('//www.metacritic.com/game/example/')
    ).toBe('https://www.metacritic.com/game/example/');
  });

  it('normalizes custom title/platform helper branches', () => {
    expect(servicePrivate.normalizeCustomTitle(' Game ', 'Game')).toBeNull();
    expect(servicePrivate.normalizeCustomTitle(' Custom ', 'Game')).toBe('Custom');

    expect(servicePrivate.normalizeCustomPlatform(' Switch ', 130, 'Switch')).toBeNull();
    expect(servicePrivate.normalizeCustomPlatform('', 130, 'Switch')).toBeNull();
    expect(servicePrivate.normalizeCustomPlatform(' Custom ', 130, 'Switch')).toBe('Custom');

    expect(servicePrivate.normalizeCustomPlatformIgdbId(130, 'Switch', 130, 'Switch')).toBeNull();
    expect(servicePrivate.normalizeCustomPlatformIgdbId(null, 'Custom', 130, 'Switch')).toBeNull();
    expect(servicePrivate.normalizeCustomPlatformIgdbId(999, 'Custom', 130, 'Switch')).toBe(999);
  });

  it('ignores invalid game upsert identity payloads', async () => {
    await servicePrivate.applyGameChange({
      eventId: '14',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ igdbGameId: '', platformIgdbId: 130 }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    await servicePrivate.applyGameChange({
      eventId: '15',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ igdbGameId: 'abc', platformIgdbId: 0 }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const games = await db.games.toArray();
    expect(games.length).toBe(0);
  });

  it('ignores invalid tag delete/upsert payloads', async () => {
    await servicePrivate.applyTagChange({
      eventId: '16',
      entityType: 'tag',
      operation: 'delete',
      payload: { id: 'bad' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyTagChange({
      eventId: '17',
      entityType: 'tag',
      operation: 'upsert',
      payload: { id: 0, name: 'ignored' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const tags = await db.tags.toArray();
    expect(tags.length).toBe(0);
  });

  it('handles invalid view delete payloads and wishlist upserts', async () => {
    await servicePrivate.applyViewChange({
      eventId: '18',
      entityType: 'view',
      operation: 'delete',
      payload: { id: 'bad' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyViewChange({
      eventId: '19',
      entityType: 'view',
      operation: 'upsert',
      payload: { id: 22, name: 'Wish', listType: 'wishlist' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    const view = await db.views.get(22);
    expect(view?.listType).toBe('wishlist');
  });

  it('ignores view upserts without a usable id, even when replayed', async () => {
    for (const [eventId, id] of [
      ['30', undefined],
      ['31', 'bad'],
      ['32', 0],
      ['33', undefined],
    ] as const) {
      await servicePrivate.applyViewChange({
        eventId,
        entityType: 'view',
        operation: 'upsert',
        payload: { id, name: 'No id', listType: 'collection' },
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      });
    }

    expect(await db.views.count()).toBe(0);
  });

  it('ignores setting changes with empty keys', async () => {
    await servicePrivate.applySettingChange({
      eventId: '20',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: '   ', value: 'x' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    await servicePrivate.applySettingChange({
      eventId: '21',
      entityType: 'setting',
      operation: 'delete',
      payload: { key: '   ' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    expect(localStorage.getItem('')).toBeNull();
  });

  it('covers online detection branch and operation id fallback path', () => {
    const cryptoSpy = vi.spyOn(globalThis, 'crypto', 'get').mockReturnValue({} as Crypto);
    networkConnectivityMock.isConnected.mockReturnValue(false);

    expect(servicePrivate.isOnline()).toBe(false);
    expect(servicePrivate.generateOperationId()).toMatch(/^\d+-[a-z0-9]+$/);

    cryptoSpy.mockRestore();
  });

  it('ignores persistent storage failures when requesting persistent storage', async () => {
    const persist = vi.fn().mockRejectedValue(new Error('persist failed'));
    const navigatorSpy = vi.spyOn(globalThis, 'navigator', 'get').mockReturnValue({
      storage: { persist },
      onLine: true,
    } as Navigator);

    await expect(servicePrivate.requestPersistentStorage()).resolves.toBeUndefined();
    expect(persist).toHaveBeenCalledOnce();

    navigatorSpy.mockRestore();
  });

  it('skips discovery pollution cursor reset on fresh empty install', async () => {
    await servicePrivate.runDiscoveryPollutionRemediationIfNeeded();

    const cursor = await db.syncMeta.get('cursor');
    const marker = await db.syncMeta.get(DISCOVERY_POLLUTION_REMEDIATION_META_KEY);
    expect(cursor).toBeUndefined();
    expect(marker?.value).toBe('done');
  });

  it('applies one-time discovery pollution remediation by resetting cursor to 0', async () => {
    await db.games.add({
      igdbGameId: '1',
      platformIgdbId: 10,
      title: 'Existing',
      platform: 'Switch',
      listType: 'collection',
      coverSource: 'none',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.runDiscoveryPollutionRemediationIfNeeded();

    const cursor = await db.syncMeta.get('cursor');
    const marker = await db.syncMeta.get(DISCOVERY_POLLUTION_REMEDIATION_META_KEY);
    expect(cursor?.value).toBe('0');
    expect(marker?.value).toBe('done');

    await db.syncMeta.put({
      key: 'cursor',
      value: '123',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.runDiscoveryPollutionRemediationIfNeeded();
    const unchangedCursor = await db.syncMeta.get('cursor');
    expect(unchangedCursor?.value).toBe('123');
  });

  it('resets local sync metadata and starts a fresh sync', async () => {
    await db.syncMeta.bulkPut([
      {
        key: 'cursor',
        value: '9876',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        key: 'lastSyncAt',
        value: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        key: 'recentReplayLastAt',
        value: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        key: 'recentReplayLastAttemptAt',
        value: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    const syncNowSpy = vi.spyOn(servicePrivate, 'startSyncNowIfPossible').mockResolvedValue(true);

    const syncStarted = await service.resetLocalSyncState();

    expect((await db.syncMeta.get('cursor'))?.value).toBe('0');
    expect(await db.syncMeta.get('lastSyncAt')).toBeUndefined();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    expect(await db.syncMeta.get('recentReplayLastAttemptAt')).toBeUndefined();
    expect(syncStarted).toBe(true);
    expect(syncNowSpy).toHaveBeenCalledTimes(1);
  });

  it('resetLocalSyncState shares the in-flight reset result with concurrent callers', async () => {
    let resolveSyncStart: ((value: boolean) => void) | null = null;
    const startSyncSpy = vi.spyOn(servicePrivate, 'startSyncNowIfPossible').mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSyncStart = resolve;
        })
    );

    const firstResetPromise = service.resetLocalSyncState();
    const secondResetPromise = service.resetLocalSyncState();

    await vi.waitFor(() => {
      expect(startSyncSpy).toHaveBeenCalledTimes(1);
    });

    resolveSyncStart?.(true);

    await expect(firstResetPromise).resolves.toBe(true);
    await expect(secondResetPromise).resolves.toBe(true);
  });

  it('resetLocalSyncState waits for an active sync before resetting metadata', async () => {
    await db.syncMeta.bulkPut([
      {
        key: 'cursor',
        value: '9876',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        key: 'lastSyncAt',
        value: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    let resolveFirstPush: (() => void) | null = null;
    const firstPush = new Promise<void>((resolve) => {
      resolveFirstPush = resolve;
    });

    vi.spyOn(servicePrivate, 'pushOutbox')
      .mockImplementationOnce(() => firstPush)
      .mockResolvedValue(undefined);
    vi.spyOn(servicePrivate, 'pullChanges').mockResolvedValue(undefined);
    vi.spyOn(servicePrivate, 'replayRecentChangesIfDue').mockResolvedValue(undefined);

    const initialSyncPromise = service.syncNow();
    await Promise.resolve();

    const resetPromise = service.resetLocalSyncState();
    await Promise.resolve();

    expect((await db.syncMeta.get('cursor'))?.value).toBe('9876');

    resolveFirstPush?.();

    await initialSyncPromise;
    const syncStarted = await resetPromise;

    expect(syncStarted).toBe(true);
    expect((await db.syncMeta.get('cursor'))?.value).toBe('0');
  });

  it('startSyncNowIfPossible aborts safely when local sync state reset fails', async () => {
    const debugSpy = vi.spyOn(TestBed.inject(DebugLogService), 'debug');
    let rejectReset: ((reason?: unknown) => void) | null = null;

    servicePrivate.resetLocalSyncStatePromise = new Promise<boolean>((_, reject) => {
      rejectReset = reject;
    });

    const startPromise = servicePrivate.startSyncNowIfPossible();
    rejectReset?.(new Error('reset failed'));

    await expect(startPromise).resolves.toBe(false);
    expect(debugSpy).toHaveBeenCalledWith('sync.reset_local_state.failed');
  });

  it('syncNow swallows unexpected startup failures for fire-and-forget callers', async () => {
    const debugSpy = vi.spyOn(TestBed.inject(DebugLogService), 'debug');
    vi.spyOn(servicePrivate, 'startSyncNowIfPossible').mockRejectedValue(new Error('boom'));

    await expect(service.syncNow()).resolves.toBeUndefined();
    expect(debugSpy).toHaveBeenCalledWith('sync.sync_now.failed');
  });

  it('pushOutbox acks applied operations and records failures without advancing cursor', async () => {
    const now = '2026-01-01T00:00:00.000Z';
    await db.outbox.bulkPut([
      {
        opId: 'op-a',
        entityType: 'game',
        operation: 'upsert',
        payload: { igdbGameId: '1' },
        clientTimestamp: now,
        createdAt: now,
        attemptCount: 0,
        lastError: null,
      },
      {
        opId: 'op-b',
        entityType: 'game',
        operation: 'upsert',
        payload: { igdbGameId: '2' },
        clientTimestamp: now,
        createdAt: now,
        attemptCount: 0,
        lastError: null,
      },
    ]);

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: 'cursor-1',
        results: [
          { opId: 'op-a', status: 'applied' },
          { opId: 'op-b', status: 'failed', message: 'boom' },
        ],
      })
    );

    await servicePrivate.pushOutbox();

    const opA = await db.outbox.get('op-a');
    const opB = await db.outbox.get('op-b');
    expect(opA).toBeUndefined();
    expect(opB?.attemptCount).toBe(1);
    expect(opB?.lastError).toBe('boom');
    expect(await db.syncMeta.get('cursor')).toBeUndefined();
  });

  it('pullChanges updates cursor when response has no changes', async () => {
    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: 'next-cursor',
        changes: [],
      })
    );

    await servicePrivate.pullChanges();

    const cursor = await db.syncMeta.get('cursor');
    expect(cursor?.value).toBe('next-cursor');
  });

  it('pullChanges logs requested and response cursor values', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: 'stored-cursor',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const debugSpy = vi.spyOn(TestBed.inject(DebugLogService), 'debug');
    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: 'next-cursor',
        changes: [],
      })
    );

    await servicePrivate.pullChanges();

    expect(debugSpy).toHaveBeenCalledWith('sync.pull.request', {
      hasCursor: true,
      cursor: 'stored-cursor',
      pagesPulled: 0,
    });
    expect(debugSpy).toHaveBeenCalledWith('sync.pull.response', {
      changes: 0,
      hasCursor: true,
      requestedCursor: 'stored-cursor',
      responseCursor: 'next-cursor',
    });
  });

  it('pullChanges applies changes, emits event, and falls back cursor to last event id', async () => {
    const emitChangedSpy = vi.spyOn(servicePrivate.syncEvents, 'emitChanged');
    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: '',
        changes: [
          {
            eventId: '42',
            entityType: 'setting',
            operation: 'upsert',
            payload: { key: 'test-setting', value: 'on' },
            serverTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      })
    );

    await servicePrivate.pullChanges();

    const cursor = await db.syncMeta.get('cursor');
    expect(cursor?.value).toBe('42');
    expect(localStorage.getItem('test-setting')).toBe('on');
    expect(emitChangedSpy).toHaveBeenCalled();
  });

  it('pullChanges paginates and applies subsequent pages in one run', async () => {
    const emitChangedSpy = vi.spyOn(servicePrivate.syncEvents, 'emitChanged');
    const pageOneChanges = Array.from({ length: 1000 }, (_, index) => ({
      eventId: String(index + 1),
      entityType: 'setting' as const,
      operation: 'upsert' as const,
      payload: { key: `k-${String(index + 1)}`, value: 'v1' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    }));
    const pageTwoChanges = [
      {
        eventId: '1001',
        entityType: 'setting' as const,
        operation: 'upsert' as const,
        payload: { key: 'k-1001', value: 'v2' },
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ];

    const postSpy = vi
      .spyOn(servicePrivate.httpClient, 'post')
      .mockReturnValueOnce(
        of({
          cursor: 'cursor-1000',
          changes: pageOneChanges,
        })
      )
      .mockReturnValueOnce(
        of({
          cursor: 'cursor-1001',
          changes: pageTwoChanges,
        })
      );

    await servicePrivate.pullChanges();

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem('k-1')).toBe('v1');
    expect(localStorage.getItem('k-1001')).toBe('v2');
    const cursor = await db.syncMeta.get('cursor');
    expect(cursor?.value).toBe('cursor-1001');
    expect(emitChangedSpy).toHaveBeenCalledTimes(1);
  });

  it('replayRecentChangesIfDue skips when cursor is missing or invalid', async () => {
    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');

    await servicePrivate.replayRecentChangesIfDue();
    await db.syncMeta.put({
      key: 'cursor',
      value: 'invalid-cursor',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).not.toHaveBeenCalled();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
  });

  it('replayRecentChangesIfDue skips when cursor exceeds MAX_SAFE_INTEGER', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9007199254740993',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');
    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).not.toHaveBeenCalled();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    expect(await db.syncMeta.get('recentReplayLastAttemptAt')).toBeUndefined();
  });

  it('replayRecentChangesIfDue skips when cursor is within replay window', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '5000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');
    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).not.toHaveBeenCalled();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    expect(await db.syncMeta.get('recentReplayLastAttemptAt')).toBeUndefined();
  });

  it('replayRecentChangesIfDue skips when replay ran recently', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.syncMeta.put({
      key: 'recentReplayLastAt',
      value: new Date().toISOString(),
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');
    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('replayRecentChangesIfDue skips when outbox has pending operations', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.outbox.put({
      opId: 'pending-op-1',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: 'local-setting', value: 'local' },
      clientTimestamp: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      attemptCount: 0,
      lastError: null,
    });

    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');
    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).not.toHaveBeenCalled();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
  });

  it('replayRecentChangesIfDue replays recent window, applies changes, and stores replay timestamp', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const emitChangedSpy = vi.spyOn(servicePrivate.syncEvents, 'emitChanged');
    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: '4101',
        changes: [
          {
            eventId: '4101',
            entityType: 'setting',
            operation: 'upsert',
            payload: { key: 'replay-setting', value: 'on' },
            serverTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      })
    );

    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).toHaveBeenCalledWith(
      `${servicePrivate.baseUrl}/v1/sync/pull`,
      expect.objectContaining({ cursor: '4000' })
    );
    expect(localStorage.getItem('replay-setting')).toBe('on');
    expect(emitChangedSpy).toHaveBeenCalledTimes(1);
    const replayMeta = await db.syncMeta.get('recentReplayLastAt');
    expect(replayMeta?.value).toBeTruthy();
    const replayAttemptMeta = await db.syncMeta.get('recentReplayLastAttemptAt');
    expect(replayAttemptMeta?.value).toBeTruthy();
  });

  it('replayRecentChangesIfDue aborts without applying replay pages when outbox gains pending ops', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const firstPage = Array.from({ length: 1000 }, (_, index) => ({
      eventId: String(4001 + index),
      entityType: 'setting' as const,
      operation: 'upsert' as const,
      payload: { key: `replay-race-a-${String(index)}`, value: 'a' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    }));
    const secondPage = [
      {
        eventId: '5001',
        entityType: 'setting' as const,
        operation: 'upsert' as const,
        payload: { key: 'replay-race-b', value: 'b' },
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ];

    const postSpy = vi
      .spyOn(servicePrivate.httpClient, 'post')
      .mockReturnValueOnce(of({ cursor: '5000', changes: firstPage }))
      .mockReturnValueOnce(of({ cursor: '5001', changes: secondPage }));

    const applySpy = vi.spyOn(servicePrivate, 'applyPulledChanges');
    const outboxCountSpy = vi
      .spyOn(db.outbox, 'count')
      .mockResolvedValueOnce(0) // initial replay gate
      .mockResolvedValueOnce(0) // before request page 1
      .mockResolvedValueOnce(1); // before request page 2 -> abort before apply

    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(applySpy).not.toHaveBeenCalled();
    expect(outboxCountSpy).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem('replay-race-a-0')).toBeNull();
    expect(localStorage.getItem('replay-race-b')).toBeNull();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    expect((await db.syncMeta.get('recentReplayLastAttemptAt'))?.value).toBeTruthy();
  });

  it('replayRecentChangesIfDue stops paging at max pages', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const fullPage = (startEventId: number): SyncChangeEvent[] =>
      Array.from({ length: 1000 }, (_, index) => ({
        eventId: String(startEventId + index),
        entityType: 'setting',
        operation: 'upsert',
        payload: { key: `replay-max-${String(startEventId + index)}`, value: 'v' },
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      }));

    const postSpy = vi
      .spyOn(servicePrivate.httpClient, 'post')
      .mockReturnValueOnce(of({ cursor: '5000', changes: fullPage(4001) }))
      .mockReturnValueOnce(of({ cursor: '6000', changes: fullPage(5001) }))
      .mockReturnValueOnce(of({ cursor: '7000', changes: fullPage(6001) }))
      .mockReturnValueOnce(of({ cursor: '8000', changes: fullPage(7001) }))
      .mockReturnValueOnce(of({ cursor: '9000', changes: fullPage(8001) }))
      .mockReturnValueOnce(of({ cursor: '10000', changes: fullPage(9001) }));

    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).toHaveBeenCalledTimes(5);
    expect(localStorage.getItem('replay-max-4001')).toBe('v');
    expect(localStorage.getItem('replay-max-9000')).toBe('v');
  }, 20000);

  it('replayRecentChangesIfDue records replay attempt timestamp when replay fails', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    vi.spyOn(servicePrivate.httpClient, 'post').mockImplementation(() => {
      throw new Error('replay fetch failed');
    });

    await expect(servicePrivate.replayRecentChangesIfDue()).rejects.toThrow('replay fetch failed');
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    const replayAttemptMeta = await db.syncMeta.get('recentReplayLastAttemptAt');
    expect(replayAttemptMeta?.value).toBeTruthy();
  });

  it('applyPulledChanges dispatches by entity type', async () => {
    const prepareSpy = vi
      .spyOn(servicePrivate, 'prepareGameUpsertFromChange')
      .mockResolvedValue(null);
    const tagSpy = vi.spyOn(servicePrivate, 'applyTagChange').mockResolvedValue(undefined);
    const viewSpy = vi.spyOn(servicePrivate, 'applyViewChange').mockResolvedValue(undefined);
    const settingSpy = vi.spyOn(servicePrivate, 'applySettingChange').mockResolvedValue(undefined);

    const gameChange = {
      eventId: '44',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ igdbGameId: 'dispatch-game' }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    } as SyncChangeEvent;
    const tagChange = {
      eventId: '45',
      entityType: 'tag',
      operation: 'upsert',
      payload: { id: 5, name: 'Priority', color: '#ff0000' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    } as SyncChangeEvent;
    const viewChange = {
      eventId: '46',
      entityType: 'view',
      operation: 'upsert',
      payload: { id: 11, name: 'My View', listType: 'wishlist' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    } as SyncChangeEvent;
    const settingChange = {
      eventId: '47',
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: 'dispatch-setting', value: 'on' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    } as SyncChangeEvent;

    await servicePrivate.applyPulledChanges([gameChange, tagChange, viewChange, settingChange]);

    expect(prepareSpy).toHaveBeenCalledWith(gameChange, expect.any(Set), expect.any(Map));
    expect(tagSpy).toHaveBeenCalledWith(tagChange, expect.any(Map));
    expect(viewSpy).toHaveBeenCalledWith(viewChange);
    expect(settingSpy).toHaveBeenCalledWith(settingChange);
  });

  it('applyPulledChanges batches duplicate identity game upserts without constraint errors', async () => {
    const changes = [
      {
        eventId: '100',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          id: 531,
          igdbGameId: '194558',
          platformIgdbId: 6,
          title: 'First',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        eventId: '101',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          id: 531,
          igdbGameId: '194558',
          platformIgdbId: 6,
          title: 'Second',
          updatedAt: '2026-01-02T00:00:00.000Z',
        }),
        serverTimestamp: '2026-01-02T00:00:00.000Z',
      },
    ] as SyncChangeEvent[];

    await servicePrivate.applyPulledChanges(changes);

    const games = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['194558', 6])
      .toArray();
    expect(games).toHaveLength(1);
    expect(games[0]?.title).toBe('Second');
  });

  it('applyPulledChanges preserves fields from earlier in-batch upsert for same identity', async () => {
    const changes = [
      {
        eventId: '200',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          igdbGameId: '77777',
          platformIgdbId: 6,
          title: 'First Event',
          hltbMatchUrl: 'https://howlongtobeat.com/game/12345',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        eventId: '201',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          igdbGameId: '77777',
          platformIgdbId: 6,
          title: 'Second Event',
          updatedAt: '2026-01-02T00:00:00.000Z',
        }),
        serverTimestamp: '2026-01-02T00:00:00.000Z',
      },
    ] as SyncChangeEvent[];

    await servicePrivate.applyPulledChanges(changes);

    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['77777', 6]).first();
    expect(stored?.title).toBe('Second Event');
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/12345');
  });

  it('applyPulledChanges removes polluted local discovery game when server sends discovery upsert', async () => {
    await db.games.add({
      igdbGameId: 'disc-game',
      platformIgdbId: 6,
      title: 'Polluted Discovery',
      platform: 'PC',
      listType: 'discovery',
      coverSource: 'none',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await servicePrivate.applyPulledChanges([
      {
        eventId: '500',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          igdbGameId: 'disc-game',
          platformIgdbId: 6,
          listType: 'discovery',
        }),
        serverTimestamp: '2026-01-02T00:00:00.000Z',
      },
    ] as SyncChangeEvent[]);

    const remaining = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['disc-game', 6])
      .toArray();
    expect(remaining).toHaveLength(0);
  });

  it('applyPulledChanges removes tag from freshly inserted game when tag delete follows in same batch', async () => {
    const tagId = 42;
    await db.tags.put({ id: tagId, name: 'RPG', payload: '{}' });

    const changes = [
      {
        eventId: '300',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          igdbGameId: 'fresh-game',
          platformIgdbId: 6,
          title: 'Fresh Game',
          tagIds: [tagId],
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
      {
        eventId: '301',
        entityType: 'tag',
        operation: 'delete',
        payload: { id: tagId },
        serverTimestamp: '2026-01-01T00:01:00.000Z',
      },
    ] as SyncChangeEvent[];

    await servicePrivate.applyPulledChanges(changes);

    const stored = await db.games
      .where('[igdbGameId+platformIgdbId]')
      .equals(['fresh-game', 6])
      .first();
    expect(stored).toBeDefined();
    expect(stored?.tagIds ?? []).not.toContain(tagId);
  });

  it('pullChanges does not advance cursor when one or more changes fail to apply', async () => {
    localStorage.removeItem('test-setting');

    await db.syncMeta.put({
      key: 'cursor',
      value: 'cursor-before',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const emitChangedSpy = vi.spyOn(servicePrivate.syncEvents, 'emitChanged');
    vi.spyOn(servicePrivate, 'applySettingChange').mockImplementation(() => {
      throw new Error('forced failure');
    });
    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({
        cursor: 'cursor-after',
        changes: [
          {
            eventId: '43',
            entityType: 'setting',
            operation: 'upsert',
            payload: { key: 'test-setting', value: 'on' },
            serverTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      })
    );

    await expect(servicePrivate.pullChanges()).rejects.toThrow(
      'Failed to apply 1 pulled sync change(s).'
    );

    const cursor = await db.syncMeta.get('cursor');
    expect(cursor?.value).toBe('cursor-before');
    expect(localStorage.getItem('test-setting')).toBeNull();
    expect(emitChangedSpy).not.toHaveBeenCalled();
  });

  it('strips server id from fresh pulled game upserts before writing', async () => {
    const putSpy = vi.spyOn(db.games, 'put').mockResolvedValueOnce(123);

    await servicePrivate.applyGameChange({
      eventId: '46',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        id: 999,
        igdbGameId: 'retry-test',
        platformIgdbId: 130,
        title: 'Retry Game',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });

    expect(putSpy).toHaveBeenCalledTimes(1);
    const firstArg = putSpy.mock.calls[0][0] as { id?: number };
    expect(firstArg.id).toBeUndefined();
  });

  it('rethrows non-retryable put errors during pulled game upsert', async () => {
    const abortError = Object.assign(new Error('abort'), { name: 'AbortError' });
    const putSpy = vi.spyOn(db.games, 'put').mockRejectedValueOnce(abortError);

    await expect(
      servicePrivate.applyGameChange({
        eventId: '47',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame({
          id: 1001,
          igdbGameId: 'throw-test',
          platformIgdbId: 130,
          title: 'Throw Game',
        }),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      })
    ).rejects.toThrow('abort');

    expect(putSpy).toHaveBeenCalledTimes(1);
  });

  it('syncNow marks connectivity degraded when push fails', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    vi.spyOn(servicePrivate, 'pushOutbox').mockRejectedValue(new Error('push failed'));
    vi.spyOn(servicePrivate, 'pullChanges').mockResolvedValue(undefined);

    await service.syncNow();

    const connectivity = await db.syncMeta.get('connectivity');
    expect(connectivity?.value).toBe('degraded');
  });

  it('syncNow keeps success path when replayRecentChangesIfDue fails', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '1',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    vi.spyOn(servicePrivate, 'pushOutbox').mockResolvedValue(undefined);
    vi.spyOn(servicePrivate, 'pullChanges').mockResolvedValue(undefined);
    vi.spyOn(servicePrivate, 'replayRecentChangesIfDue').mockRejectedValue(
      new Error('replay failed')
    );

    await service.syncNow();

    const connectivity = await db.syncMeta.get('connectivity');
    expect(connectivity?.value).toBe('online');
    expect(await db.syncMeta.get('lastSyncAt')).toBeDefined();
  });

  it('syncNow skips when in flight or offline', async () => {
    const pushSpy = vi.spyOn(servicePrivate, 'pushOutbox');
    const pullSpy = vi.spyOn(servicePrivate, 'pullChanges');

    servicePrivate.baseUrl = 'http://localhost:3000';
    servicePrivate.syncInFlight = true;
    await service.syncNow();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(pullSpy).not.toHaveBeenCalled();

    servicePrivate.syncInFlight = false;
    networkConnectivityMock.isConnected.mockReturnValue(false);
    await service.syncNow();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(pullSpy).not.toHaveBeenCalled();
  });

  it('reports pending reload work while sync state is active or outbox has entries', async () => {
    const now = '2026-03-30T18:00:00.000Z';
    servicePrivate.resetLocalSyncStatePromise = Promise.resolve(true);
    await expect(service.hasPendingSyncWork()).resolves.toBe(true);

    servicePrivate.resetLocalSyncStatePromise = null;
    servicePrivate.syncInFlight = true;
    await expect(service.hasPendingSyncWork()).resolves.toBe(true);

    servicePrivate.syncInFlight = false;
    servicePrivate.activeSyncPromise = Promise.resolve();
    await expect(service.hasPendingSyncWork()).resolves.toBe(true);

    servicePrivate.activeSyncPromise = null;
    await db.outbox.add({
      opId: 'pending-reload-work',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame(),
      clientTimestamp: now,
      createdAt: now,
      attemptCount: 0,
      lastError: null,
    });
    await expect(service.hasPendingSyncWork()).resolves.toBe(true);

    await db.outbox.clear();
    await expect(service.hasPendingSyncWork()).resolves.toBe(false);
  });

  it('waits for reset completion before flushing pending sync for reload', async () => {
    let resolveReset: ((value: boolean) => void) | undefined;
    servicePrivate.resetLocalSyncStatePromise = new Promise<boolean>((resolve) => {
      resolveReset = resolve;
    });
    const syncNowSpy = vi.spyOn(service, 'syncNow').mockResolvedValue(undefined);
    const pendingWorkSpy = vi.spyOn(service, 'hasPendingSyncWork').mockResolvedValue(false);

    const flushPromise = service.flushPendingSyncForReload();
    servicePrivate.resetLocalSyncStatePromise = null;
    resolveReset?.(true);

    await expect(flushPromise).resolves.toBe(true);
    expect(syncNowSpy).toHaveBeenCalledOnce();
    expect(pendingWorkSpy).toHaveBeenCalledOnce();
  });

  it('returns false when reset fails before flushing sync for reload', async () => {
    servicePrivate.resetLocalSyncStatePromise = Promise.reject(new Error('reset failed'));
    const syncNowSpy = vi.spyOn(service, 'syncNow').mockResolvedValue(undefined);

    await expect(service.flushPendingSyncForReload()).resolves.toBe(false);

    expect(syncNowSpy).not.toHaveBeenCalled();
  });

  it('summarizes reload state from sync metadata and in-flight flags', async () => {
    const now = '2026-03-30T18:06:00.000Z';
    await db.syncMeta.put({ key: 'connectivity', value: 'degraded' });
    await db.syncMeta.put({ key: 'lastSyncAt', value: '2026-03-30T18:05:00.000Z' });
    await db.outbox.add({
      opId: 'reload-summary-op',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({ igdbGameId: 'reload-summary' }),
      clientTimestamp: now,
      createdAt: now,
      attemptCount: 0,
      lastError: null,
    });
    servicePrivate.syncInFlight = true;

    await expect(service.getReloadSummary()).resolves.toEqual({
      connectivity: 'degraded',
      isSyncInFlight: true,
      pendingOutboxCount: 1,
      lastSyncAt: '2026-03-30T18:05:00.000Z',
    });
  });

  it('initialize short-circuits when already initialized', async () => {
    servicePrivate.initialized = true;
    const syncNowSpy = vi.spyOn(service, 'syncNow').mockResolvedValue(undefined);

    await service.initialize();

    expect(syncNowSpy).not.toHaveBeenCalled();
  });

  it('pushOutbox exits when outbox is empty', async () => {
    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');

    await servicePrivate.pushOutbox();

    expect(postSpy).not.toHaveBeenCalled();
  });

  it('initialize arms bootstrap progress when initial library load is pending', async () => {
    await db.syncMeta.delete('bootstrapV1');
    const syncNowSpy = vi.spyOn(service, 'syncNow').mockResolvedValue(undefined);

    await service.initialize();

    const idlePromise = syncBootstrapProgress.waitUntilIdle();
    syncBootstrapProgress.disarm();
    await expect(idlePromise).resolves.toBeUndefined();
    expect(syncNowSpy).toHaveBeenCalled();
  });

  it('initialize does not arm bootstrap progress when initial library load is already done', async () => {
    // beforeEach sets bootstrapV1 = 'done'
    const syncNowSpy = vi.spyOn(service, 'syncNow').mockResolvedValue(undefined);

    await service.initialize();

    await expect(syncBootstrapProgress.waitUntilIdle()).resolves.toBeUndefined();
    expect(syncNowSpy).toHaveBeenCalled();
  });

  it('shouldTrackInitialLoadProgress returns true immediately when bootstrap is already active', async () => {
    await db.syncMeta.put({ key: 'bootstrapV1', value: 'started' });
    syncBootstrapProgress.start();

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(of({ cursor: '2', changes: [] }));

    await servicePrivate.pullChanges();

    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('tracks initial load progress while replaying events on fresh install', async () => {
    await db.syncMeta.delete('bootstrapV1');
    vi.spyOn(servicePrivate.httpClient, 'post').mockImplementation(() => {
      return of({
        cursor: '2',
        changes: [
          {
            eventId: '1',
            entityType: 'game',
            operation: 'upsert',
            payload: createBaseGame({ igdbGameId: '10', title: 'Replayed One' }),
            serverTimestamp: '2026-01-01T00:00:00.000Z',
          },
          {
            eventId: '2',
            entityType: 'game',
            operation: 'upsert',
            payload: createBaseGame({ igdbGameId: '11', title: 'Replayed Two' }),
            serverTimestamp: '2026-01-01T00:00:00.000Z',
          },
        ],
      });
    });

    await service.syncNow();

    expect(await db.games.count()).toBe(2);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('starts initial load progress before the first pull response on fresh install', async () => {
    await db.syncMeta.delete('bootstrapV1');
    let pullRequested = false;
    vi.spyOn(servicePrivate.httpClient, 'post').mockImplementation((url: string) => {
      if (url.endsWith('/v1/sync/pull')) {
        pullRequested = true;
        expect(syncBootstrapProgress.progress().active).toBe(true);
        return of({
          cursor: '1',
          changes: [
            {
              eventId: '1',
              entityType: 'game',
              operation: 'upsert',
              payload: createBaseGame({ igdbGameId: '10', title: 'Replayed One' }),
              serverTimestamp: '2026-01-01T00:00:00.000Z',
            },
          ],
        });
      }

      throw new Error(`unexpected url: ${url}`);
    });

    await service.syncNow();

    expect(pullRequested).toBe(true);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('keeps initial load progress active when pull fails so a retry can finish it', async () => {
    await db.syncMeta.delete('bootstrapV1');
    vi.spyOn(servicePrivate.httpClient, 'post').mockImplementation(() => {
      throw new Error('Local network prohibited');
    });

    await expect(servicePrivate.pullChanges()).rejects.toThrow('Local network prohibited');

    expect(syncBootstrapProgress.progress().active).toBe(true);
  });

  it('skips sync when the API is not reachable yet', async () => {
    runtimeAvailabilityStatus.set('service-unreachable');
    const postSpy = vi.spyOn(servicePrivate.httpClient, 'post');

    const started = await servicePrivate.startSyncNowIfPossible();

    expect(started).toBe(false);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('disarms bootstrap progress when sync is skipped offline and bootstrap was armed', async () => {
    await db.syncMeta.delete('bootstrapV1');
    networkConnectivityMock.isConnected.mockReturnValue(false);
    syncBootstrapProgress.arm();

    const idlePromise = syncBootstrapProgress.waitUntilIdle();
    await service.syncNow();

    await expect(idlePromise).resolves.toBeUndefined();
    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('disarms bootstrap progress when sync is skipped because API is unreachable and bootstrap was armed', async () => {
    await db.syncMeta.delete('bootstrapV1');
    runtimeAvailabilityStatus.set('service-unreachable');
    syncBootstrapProgress.arm();

    const idlePromise = syncBootstrapProgress.waitUntilIdle();
    await service.syncNow();

    await expect(idlePromise).resolves.toBeUndefined();
    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('keeps bootstrap progress armed when sync is skipped because availability is still checking', async () => {
    await db.syncMeta.delete('bootstrapV1');
    runtimeAvailabilityStatus.set('checking');
    syncBootstrapProgress.arm();
    const disarmSpy = vi.spyOn(syncBootstrapProgress, 'disarm');

    await service.syncNow();

    expect(disarmSpy).not.toHaveBeenCalled();
  });

  it('does not start initial load progress when outbox has pending operations', async () => {
    await db.syncMeta.delete('bootstrapV1');
    await db.outbox.add({
      opId: 'pending-op',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame(),
      clientTimestamp: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      attemptCount: 0,
      lastError: null,
    });

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(of({ results: [], cursor: '0' }));

    await service.syncNow();

    expect(syncBootstrapProgress.progress().active).toBe(false);
  });

  it('does not start initial load progress when an existing sync cursor is present (upgraded user)', async () => {
    await db.syncMeta.delete('bootstrapV1');
    await db.syncMeta.put({ key: 'cursor', value: '42', updatedAt: '2026-01-01T00:00:00.000Z' });

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(of({ cursor: '43', changes: [] }));

    await service.syncNow();

    expect(syncBootstrapProgress.progress().active).toBe(false);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
  });

  it('resumes initial load progress across syncNow calls when cursor is set mid-bootstrap', async () => {
    // Simulate an app restart mid-bootstrap: marker is 'started' and a cursor is present
    // (set by a prior pull page). isInitialLibraryLoadPending must treat 'started' as still
    // pending rather than backfilling 'done' because the cursor exists.
    await db.syncMeta.put({ key: 'bootstrapV1', value: 'started' });
    await db.syncMeta.put({ key: 'cursor', value: '5', updatedAt: '2026-01-01T00:00:00.000Z' });

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(of({ cursor: '6', changes: [] }));

    await service.syncNow();

    expect(syncBootstrapProgress.progress().active).toBe(false);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
  });

  it('does not start initial load progress when local games already exist (upgraded user)', async () => {
    await db.syncMeta.delete('bootstrapV1');
    await db.games.add({
      igdbGameId: 'existing-1',
      platformIgdbId: 6,
      title: 'Pre-existing Game',
      platform: 'PC',
      listType: 'collection',
      coverSource: 'none',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(of({ cursor: '1', changes: [] }));

    await service.syncNow();

    expect(syncBootstrapProgress.progress().active).toBe(false);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).toBe('done');
  });

  it('pullChanges does not finish bootstrap when server returns a stalled cursor', async () => {
    await db.syncMeta.delete('bootstrapV1');

    const fullPage = Array.from({ length: 1000 }, (_, index) => ({
      eventId: String(index + 1),
      entityType: 'setting' as const,
      operation: 'upsert' as const,
      payload: { key: `stall-k-${String(index)}`, value: 'v' },
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    }));

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({ cursor: '1000', changes: fullPage })
    );

    await servicePrivate.pullChanges();

    // cursor advances to the response cursor but bootstrap is not marked done
    const cursor = await db.syncMeta.get('cursor');
    expect(cursor?.value).toBe('1000');
    expect(syncBootstrapProgress.progress().active).toBe(true);
    expect((await db.syncMeta.get('bootstrapV1'))?.value).not.toBe('done');
  });

  it('replayRecentChangesIfDue exits loop immediately when server returns no changes', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const postSpy = vi
      .spyOn(servicePrivate.httpClient, 'post')
      .mockReturnValue(of({ cursor: '4001', changes: [] }));

    await servicePrivate.replayRecentChangesIfDue();

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    const attemptMeta = await db.syncMeta.get('recentReplayLastAttemptAt');
    expect(attemptMeta?.value).toBeTruthy();
  });

  it('replayRecentChangesIfDue skips apply when outbox gains pending ops between collection and apply', async () => {
    await db.syncMeta.put({
      key: 'cursor',
      value: '9000',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const partialPage = [
      {
        eventId: '4001',
        entityType: 'setting' as const,
        operation: 'upsert' as const,
        payload: { key: 'replay-pre-apply-skip', value: 'yes' },
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      },
    ];

    vi.spyOn(servicePrivate.httpClient, 'post').mockReturnValue(
      of({ cursor: '4001', changes: partialPage })
    );

    const applySpy = vi.spyOn(servicePrivate, 'applyPulledChanges');

    // First countOutbox call (replay gate) returns 0; second (pre-apply check) returns 1
    const outboxCountSpy = vi
      .spyOn(db.outbox, 'count')
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(1);

    await servicePrivate.replayRecentChangesIfDue();

    expect(outboxCountSpy).toHaveBeenCalledTimes(2);
    expect(applySpy).not.toHaveBeenCalled();
    expect(localStorage.getItem('replay-pre-apply-skip')).toBeNull();
    expect(await db.syncMeta.get('recentReplayLastAt')).toBeUndefined();
    const attemptMeta = await db.syncMeta.get('recentReplayLastAttemptAt');
    expect(attemptMeta?.value).toBeTruthy();
  });

  it('keeps every current price source and drops the removed psprices', () => {
    const normalizePriceSource = (
      service as unknown as { normalizePriceSource: (value: unknown) => unknown }
    ).normalizePriceSource.bind(service);
    expect(normalizePriceSource('steam_store')).toBe('steam_store');
    expect(normalizePriceSource('playstation_store')).toBe('playstation_store');
    expect(normalizePriceSource('nintendo_eshop')).toBe('nintendo_eshop');
    expect(normalizePriceSource('psprices')).toBeNull();
    expect(normalizePriceSource('epic_games')).toBeNull();
  });

  it('drops a pulled price whose source is no longer known', async () => {
    await servicePrivate.applyGameChange({
      eventId: '1',
      entityType: 'game',
      operation: 'upsert',
      payload: createBaseGame({
        priceSource: 'psprices',
        priceAmount: 31.9,
        priceCurrency: 'CHF',
        priceUrl: 'https://psprices.com/region-ch/game/1/game',
      }),
      serverTimestamp: '2026-01-01T00:00:00.000Z',
    });
    const stored = await db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();

    expect(stored?.priceSource).toBeNull();
    expect(stored?.priceAmount).toBeNull();
    expect(stored?.priceCurrency).toBeNull();
    expect(stored?.priceUrl).toBeNull();
  });

  it('pulls priority, and leaves it alone when the payload has none', async () => {
    const pull = async (overrides: Record<string, unknown>): Promise<GameEntry | undefined> => {
      await servicePrivate.applyGameChange({
        eventId: '1',
        entityType: 'game',
        operation: 'upsert',
        payload: createBaseGame(overrides),
        serverTimestamp: '2026-01-01T00:00:00.000Z',
      });
      return db.games.where('[igdbGameId+platformIgdbId]').equals(['123', 130]).first();
    };

    // Unknown stays absent: a stored null would push back as an explicit clear.
    expect(await pull({})).not.toHaveProperty('priority');
    expect((await pull({ priority: 'high' }))?.priority).toBe('high');
    expect((await pull({}))?.priority).toBe('high');
    expect((await pull({ priority: 'max' }))?.priority).toBeNull();
    expect((await pull({ priority: 'low' }))?.priority).toBe('low');
    expect((await pull({ priority: null }))?.priority).toBeNull();
  });
});
