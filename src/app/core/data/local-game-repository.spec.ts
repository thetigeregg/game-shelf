import 'fake-indexeddb/auto';
import { TestBed } from '@angular/core/testing';
import { AppDb } from './app-db';
import { DexieStorageEngine } from './dexie-storage-engine';
import { LocalGameRepository, resolveCompletedAt } from './local-game-repository';
import { STORAGE_ENGINE } from './storage-engine';
import {
  DEFAULT_GAME_LIST_FILTERS,
  GameCatalogResult,
  GameGroupByField,
  GameListFilters,
  GameListView,
} from '../models/game.models';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from './sync-outbox-writer';

const STORAGE_ENGINE_PROVIDER = { provide: STORAGE_ENGINE, useExisting: DexieStorageEngine };

describe('LocalGameRepository', () => {
  let db: AppDb;
  let repository: LocalGameRepository;

  const mario: GameCatalogResult = {
    igdbGameId: '101',
    title: 'Super Mario Bros.',
    coverUrl: 'https://example.com/mario.jpg',
    coverSource: 'igdb',
    platforms: ['NES'],
    platform: 'NES',
    platformIgdbId: 18,
    releaseDate: '1985-09-13T00:00:00.000Z',
    releaseYear: 1985,
  };

  function requireValue<T>(value: T | null | undefined): T {
    expect(value).toBeDefined();
    return value as T;
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [AppDb, STORAGE_ENGINE_PROVIDER, LocalGameRepository],
    });

    db = TestBed.inject(AppDb);
    repository = TestBed.inject(LocalGameRepository);
  });

  afterEach(async () => {
    await db.delete();
  });

  it('inserts a new game into the target list', async () => {
    const created = await repository.upsertFromCatalog(mario, 'wishlist');

    expect(created.id).toBeDefined();
    expect(created.listType).toBe('wishlist');

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.title).toBe(mario.title);
  });

  it('lists every stored game across lists', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.upsertFromCatalog({ ...mario, igdbGameId: '102' }, 'wishlist');

    const all = await repository.listAll();

    expect(all).toHaveLength(2);
    expect(all.map((game) => game.igdbGameId).sort()).toEqual(['101', '102']);
  });

  it('sets enteredCollectionAt for new collection games and leaves wishlist rows empty', async () => {
    const collectionGame = await repository.upsertFromCatalog(mario, 'collection');
    const wishlistGame = await repository.upsertFromCatalog(
      { ...mario, igdbGameId: '102' },
      'wishlist'
    );

    expect(collectionGame.enteredCollectionAt).toBe(collectionGame.createdAt);
    expect(wishlistGame.enteredCollectionAt).toBeNull();
  });

  it('persists optional HLTB completion times and keeps existing values when absent in updates', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        hltbMainHours: 12.1,
        hltbMainExtraHours: 18.4,
        hltbCompletionistHours: 30.2,
      },
      'collection'
    );

    await repository.upsertFromCatalog(
      {
        ...mario,
        title: 'Super Mario Bros. Updated',
      },
      'wishlist'
    );

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.hltbMainHours).toBe(12.1);
    expect(stored?.hltbMainExtraHours).toBe(18.4);
    expect(stored?.hltbCompletionistHours).toBe(30.2);
  });

  it('stores HLTB and review fetch dates, keeping them when an update omits them', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        hltbMainHours: 12,
        hltbFetchedAt: ' 2026-11-01T10:00:00.000Z ',
        reviewScore: 88,
        reviewFetchedAt: '2026-10-30T08:00:00.000Z',
      },
      'collection'
    );
    await repository.upsertFromCatalog({ ...mario, title: 'Renamed' }, 'collection');

    let stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.hltbFetchedAt).toBe('2026-11-01T10:00:00.000Z');
    expect(stored?.reviewFetchedAt).toBe('2026-10-30T08:00:00.000Z');

    await repository.upsertFromCatalog(
      { ...mario, hltbFetchedAt: null, reviewFetchedAt: '2026-11-05T09:00:00.000Z' },
      'collection'
    );

    stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.hltbFetchedAt).toBeNull();
    expect(stored?.reviewFetchedAt).toBe('2026-11-05T09:00:00.000Z');
  });

  it('persists normalized HLTB exact-match identity fields from catalog payloads', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        hltbMatchGameId: 7002,
        hltbMatchUrl: '  //howlongtobeat.com/game/7002  ',
      },
      'collection'
    );

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.hltbMatchGameId).toBe(7002);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7002');
  });

  it('preserves existing HLTB exact-match identity fields when catalog updates omit them', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        hltbMatchGameId: 7002,
        hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      },
      'collection'
    );

    await repository.upsertFromCatalog(
      {
        ...mario,
        title: 'Super Mario Bros. Updated',
      },
      'wishlist'
    );

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.title).toBe('Super Mario Bros. Updated');
    expect(stored?.hltbMatchGameId).toBe(7002);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7002');
  });

  it('persists themes and keywords metadata fields from catalog payload', async () => {
    const created = await repository.upsertFromCatalog(
      {
        ...mario,
        collectionIds: [4, 4, 9],
        themes: ['Platformer', 'Platformer'],
        themeIds: [1, 1, 2],
        keywords: ['Nintendo', 'Nintendo'],
        keywordIds: [5, 5, 6],
      },
      'collection'
    );

    expect(created.themes).toEqual(['Platformer']);
    expect(created.collectionIds).toEqual([4, 9]);
    expect(created.themeIds).toEqual([1, 2]);
    expect(created.keywords).toEqual(['Nintendo']);
    expect(created.keywordIds).toEqual([5, 6]);
  });

  it('leaves series ids unset until they are known, so the server backfill still runs', async () => {
    const created = await repository.upsertFromCatalog({ ...mario }, 'collection');
    expect(created.collectionIds).toBeUndefined();

    await repository.upsertFromCatalog(
      { ...mario, title: 'Refreshed', collectionIds: null as unknown as number[] },
      'collection'
    );
    const refreshed = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(refreshed?.collectionIds).toBeUndefined();

    await repository.upsertFromCatalog({ ...mario, collectionIds: [12] }, 'collection');
    await repository.upsertFromCatalog(
      { ...mario, collectionIds: null as unknown as number[] },
      'collection'
    );
    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.collectionIds).toEqual([12]);
  });

  it('preserves existing taxonomy and media arrays when catalog update omits those fields', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        collectionIds: [4],
        themes: ['Platformer'],
        themeIds: [1],
        keywords: ['Nintendo'],
        keywordIds: [5],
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
      },
      'collection'
    );

    await repository.upsertFromCatalog(
      {
        ...mario,
        title: 'Super Mario Bros. Updated',
      },
      'collection'
    );

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.title).toBe('Super Mario Bros. Updated');
    expect(stored?.themes).toEqual(['Platformer']);
    expect(stored?.collectionIds).toEqual([4]);
    expect(stored?.themeIds).toEqual([1]);
    expect(stored?.keywords).toEqual(['Nintendo']);
    expect(stored?.keywordIds).toEqual([5]);
    expect(stored?.screenshots).toHaveLength(1);
    expect(stored?.videos).toHaveLength(1);
  });

  it('normalizes and replaces media arrays when catalog update explicitly includes media fields', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        screenshots: [{ id: 1, imageId: 'old-image', url: '', width: 1, height: 1 }],
        videos: [{ id: 1, name: 'Old', videoId: 'PIF_fqFZEuk', url: '' }],
      },
      'collection'
    );

    await repository.upsertFromCatalog(
      {
        ...mario,
        screenshots: [
          { id: 2, image_id: ' next-image ', width: '1280', height: '720' } as never,
          { id: 2, image_id: 'next-image' } as never,
        ],
        videos: [
          { id: 3, name: ' Trailer ', video_id: 'abc def' } as never,
          { id: 3, name: 'Duplicate', video_id: 'abc def' } as never,
        ],
      },
      'collection'
    );

    const stored = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(stored?.screenshots).toEqual([
      {
        id: 2,
        imageId: 'next-image',
        url: 'https://images.igdb.com/igdb/image/upload/t_720p/next-image.jpg',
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

  it('rejects non-integer theme and keyword ids from catalog payload', async () => {
    const created = await repository.upsertFromCatalog(
      {
        ...mario,
        themeIds: [1, 2.7, 3],
        keywordIds: [5, 6.1, 7],
      },
      'collection'
    );

    expect(created.themeIds).toEqual([1, 3]);
    expect(created.keywordIds).toEqual([5, 7]);
  });

  it('moves a game to the other list when added again with same identity', async () => {
    await repository.upsertFromCatalog(mario, 'wishlist');
    const updated = await repository.upsertFromCatalog(
      { ...mario, title: 'Super Mario Bros. Deluxe' },
      'collection'
    );

    expect(updated.listType).toBe('collection');
    expect(updated.title).toContain('Deluxe');

    const all = await db.games.toArray();
    expect(all.length).toBe(1);
  });

  it('removes a game by identity', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.remove(mario.igdbGameId, mario.platformIgdbId);

    const existing = await repository.exists(mario.igdbGameId, mario.platformIgdbId);
    expect(existing).toBeUndefined();
  });

  it('returns games sorted alphabetically by title for each list', async () => {
    await repository.upsertFromCatalog(
      { ...mario, igdbGameId: '1', platformIgdbId: 18, title: 'Zelda' },
      'collection'
    );
    await repository.upsertFromCatalog(
      { ...mario, igdbGameId: '2', platformIgdbId: 19, title: 'Animal Crossing' },
      'collection'
    );

    const collection = await repository.listByType('collection');

    expect(collection.map((game) => game.title)).toEqual(['Animal Crossing', 'Zelda']);
  });

  it('updates cover art for an existing entry', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    const updated = await repository.updateCover(
      '101',
      18,
      'https://example.com/custom-cover.jpg',
      'thegamesdb'
    );

    expect(updated?.coverUrl).toBe('https://example.com/custom-cover.jpg');
    expect(updated?.coverSource).toBe('thegamesdb');

    const existing = await repository.exists('101', 18);
    expect(existing?.coverUrl).toBe('https://example.com/custom-cover.jpg');
    expect(existing?.coverSource).toBe('thegamesdb');
  });

  it('persists selected IGDB platform id with entries', async () => {
    await repository.upsertFromCatalog({ ...mario, platformIgdbId: 130 }, 'collection');

    const stored = await repository.exists(mario.igdbGameId, 130);
    expect(stored?.platformIgdbId).toBe(130);
  });

  it('creates tags and assigns them to a game', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    const multiplayer = await repository.upsertTag({ name: 'Multiplayer', color: '#ff0000' });
    const backlog = await repository.upsertTag({ name: 'Backlog', color: '#00ff00' });

    await repository.setGameTags('101', 18, [
      requireValue(multiplayer.id),
      requireValue(backlog.id),
    ]);

    const stored = await repository.exists('101', 18);
    expect(stored?.tagIds).toEqual([requireValue(multiplayer.id), requireValue(backlog.id)]);
  });

  it('removes deleted tags from all games', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.upsertFromCatalog({ ...mario, igdbGameId: '102' }, 'collection');
    const coop = await repository.upsertTag({ name: 'Co-op', color: '#123456' });
    const rpg = await repository.upsertTag({ name: 'RPG', color: '#654321' });

    await repository.setGameTags('101', 18, [requireValue(coop.id), requireValue(rpg.id)]);
    await repository.deleteTag(requireValue(coop.id));

    const stored = await repository.exists('101', 18);
    const untouched = await repository.exists('102', 18);
    expect(stored?.tagIds).toEqual([requireValue(rpg.id)]);
    expect(untouched?.tagIds).toEqual([]);
  });

  it('no-ops when move/remove/update operations target missing entries', async () => {
    await repository.moveToList('999', 999, 'wishlist');
    const updatedTimestamps = await repository.setGameTimestamps('999', 999, {
      createdAt: '2024-01-01T00:00:00.000Z',
    });
    await repository.remove('999', 999);
    const updatedCover = await repository.updateCover('999', 999, null, 'igdb');
    const updatedStatus = await repository.setGameStatus('999', 999, 'completed');
    const updatedRating = await repository.setGameRating('999', 999, 5);
    const updatedTags = await repository.setGameTags('999', 999, [1, 2]);
    const updatedNotes = await repository.setGameNotes('999', 999, 'missing');
    const updatedCustomCover = await repository.setGameCustomCover('999', 999, null);
    const promotedCover = await repository.promoteLegacyCoverToCustomCover(
      '999',
      999,
      'https://example.com/cover.jpg',
      'thegamesdb'
    );
    const updatedCustomMetadata = await repository.setGameCustomMetadata('999', 999, {
      title: 'Missing',
      platform: { name: 'Switch', igdbId: 130 },
    });

    expect(updatedTimestamps).toBeUndefined();
    expect(updatedCover).toBeUndefined();
    expect(updatedStatus).toBeUndefined();
    expect(updatedRating).toBeUndefined();
    expect(updatedTags).toBeUndefined();
    expect(updatedNotes).toBeUndefined();
    expect(updatedCustomCover).toBeUndefined();
    expect(promotedCover).toBeUndefined();
    expect(updatedCustomMetadata).toBeUndefined();
  });

  it('refreshes enteredCollectionAt on collection moves and clears it when leaving collection', async () => {
    const created = await repository.upsertFromCatalog(mario, 'wishlist');
    expect(created.enteredCollectionAt).toBeNull();

    await repository.moveToList('101', 18, 'collection');
    const movedToCollection = requireValue(await repository.exists('101', 18));
    expect(movedToCollection.enteredCollectionAt).not.toBeNull();
    const firstCollectionTimestamp = movedToCollection.enteredCollectionAt;

    await repository.moveToList('101', 18, 'wishlist');
    const movedBackToWishlist = requireValue(await repository.exists('101', 18));
    expect(movedBackToWishlist.enteredCollectionAt).toBeNull();

    await repository.moveToList('101', 18, 'collection');
    const movedToCollectionAgain = requireValue(await repository.exists('101', 18));
    expect(movedToCollectionAgain.enteredCollectionAt).not.toBeNull();
    expect(movedToCollectionAgain.enteredCollectionAt).not.toBe(firstCollectionTimestamp);
  });

  it('preserves enteredCollectionAt when moving to the same list', async () => {
    const created = await repository.upsertFromCatalog(mario, 'collection');
    const originalEnteredCollectionAt = created.enteredCollectionAt;

    await repository.moveToList('101', 18, 'collection');
    const stillInCollection = requireValue(await repository.exists('101', 18));
    expect(stillInCollection.enteredCollectionAt).toBe(originalEnteredCollectionAt);

    await repository.moveToList('101', 18, 'wishlist');
    const movedToWishlist = requireValue(await repository.exists('101', 18));
    expect(movedToWishlist.enteredCollectionAt).toBeNull();

    await repository.moveToList('101', 18, 'wishlist');
    const stillInWishlist = requireValue(await repository.exists('101', 18));
    expect(stillInWishlist.enteredCollectionAt).toBeNull();
  });

  it('preserves enteredCollectionAt on catalog refreshes and supports imported timestamp overrides', async () => {
    const created = await repository.upsertFromCatalog(mario, 'collection');
    const originalEnteredCollectionAt = created.enteredCollectionAt;

    await repository.upsertFromCatalog({ ...mario, title: 'Updated Mario' }, 'collection');
    const refreshed = requireValue(await repository.exists('101', 18));
    expect(refreshed.enteredCollectionAt).toBe(originalEnteredCollectionAt);

    await repository.setGameTimestamps('101', 18, {
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
      enteredCollectionAt: '2025-08-05T00:00:00.000Z',
    });
    const imported = requireValue(await repository.exists('101', 18));
    expect(imported.createdAt).toBe('2024-01-01T00:00:00.000Z');
    expect(imported.updatedAt).toBe('2024-01-02T00:00:00.000Z');
    expect(imported.enteredCollectionAt).toBe('2025-08-05T00:00:00.000Z');
  });

  it('refreshes enteredCollectionAt when catalog upserts move a game into collection', async () => {
    const created = await repository.upsertFromCatalog(mario, 'wishlist');
    expect(created.enteredCollectionAt).toBeNull();

    await repository.setGameTimestamps('101', 18, {
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
      enteredCollectionAt: null,
    });

    const moved = await repository.upsertFromCatalog(
      { ...mario, title: 'Moved Mario' },
      'collection'
    );
    expect(moved.enteredCollectionAt).not.toBeNull();
    expect(moved.enteredCollectionAt).not.toBe('2024-01-01T00:00:00.000Z');
  });

  it('skips timestamp writes when import timestamps are empty or unchanged', async () => {
    const created = await repository.upsertFromCatalog(mario, 'collection');
    const updateSpy = vi.spyOn(db.games, 'update');

    const unchanged = await repository.setGameTimestamps('101', 18, {
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      enteredCollectionAt: created.enteredCollectionAt,
    });
    const empty = await repository.setGameTimestamps('101', 18, {});

    expect(unchanged).toBeUndefined();
    expect(empty).toBeUndefined();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('returns undefined for malformed identity keys instead of throwing from IndexedDB', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await expect(repository.exists('101', Number.NaN)).resolves.toBeUndefined();
    await expect(repository.exists('', 18)).resolves.toBeUndefined();
    await expect(repository.exists('101', 0)).resolves.toBeUndefined();
  });

  it('updates status and rating for existing entries', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.setGameStatus('101', 18, 'playing');
    await repository.setGameRating('101', 18, 4.5);
    const stored = await repository.exists('101', 18);

    expect(stored?.status).toBe('playing');
    expect(stored?.rating).toBe(4.5);
  });

  it('stamps completedAt on completion, keeps it through Replay and clears it otherwise', async () => {
    // Only Date: the in-memory IndexedDB needs real timers.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await repository.upsertFromCatalog(mario, 'collection');
      vi.setSystemTime(new Date('2026-03-01T10:00:00.000Z'));
      await repository.setGameStatus('101', 18, 'completed');
      expect((await repository.exists('101', 18))?.completedAt).toBe('2026-03-01T10:00:00.000Z');

      // Setting Completed again doesn't move the date; Replay keeps it.
      vi.setSystemTime(new Date('2026-04-01T10:00:00.000Z'));
      await repository.setGameStatus('101', 18, 'completed');
      await repository.setGameStatus('101', 18, 'replay');
      expect((await repository.exists('101', 18))?.completedAt).toBe('2026-03-01T10:00:00.000Z');

      // Finishing the replay is a new completion.
      vi.setSystemTime(new Date('2026-05-01T10:00:00.000Z'));
      await repository.setGameStatus('101', 18, 'completed');
      expect((await repository.exists('101', 18))?.completedAt).toBe('2026-05-01T10:00:00.000Z');

      await repository.setGameStatus('101', 18, 'dropped');
      expect((await repository.exists('101', 18))?.completedAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('edits completedAt through setGameTimestamps', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.setGameStatus('101', 18, 'completed');

    const edited = await repository.setGameTimestamps('101', 18, {
      completedAt: '2020-06-15T12:00:00.000Z',
    });
    expect(edited?.completedAt).toBe('2020-06-15T12:00:00.000Z');
    await expect(
      repository.setGameTimestamps('101', 18, { completedAt: '2020-06-15T12:00:00.000Z' })
    ).resolves.toBeUndefined();
    await expect(
      repository.setGameTimestamps('101', 18, { completedAt: null })
    ).resolves.toMatchObject({ completedAt: null });
  });

  it('resolveCompletedAt covers every transition', () => {
    const now = '2026-01-01T00:00:00.000Z';
    const done = '2025-01-01T00:00:00.000Z';
    expect(resolveCompletedAt({ status: null }, 'completed', now)).toBe(now);
    expect(resolveCompletedAt({ status: 'completed', completedAt: done }, 'completed', now)).toBe(
      done
    );
    expect(resolveCompletedAt({ status: 'completed' }, 'completed', now)).toBeNull();
    expect(resolveCompletedAt({ status: 'completed', completedAt: done }, 'replay', now)).toBe(
      done
    );
    expect(resolveCompletedAt({ status: 'completed' }, 'replay', now)).toBeNull();
    expect(resolveCompletedAt({ status: 'completed', completedAt: done }, null, now)).toBeNull();
  });

  it('sets, clears and normalizes priority, keeping it across moves and refreshes', async () => {
    const created = await repository.upsertFromCatalog(mario, 'wishlist');
    // Absent rather than null: a pushed null would clear a priority set on another device.
    expect(created).not.toHaveProperty('priority');

    await expect(repository.setGamePriority('101', 18, 'high')).resolves.toMatchObject({
      priority: 'high',
    });

    await repository.moveToList('101', 18, 'collection');
    expect((await repository.exists('101', 18))?.priority).toBe('high');

    await repository.upsertFromCatalog(mario, 'collection');
    expect((await repository.exists('101', 18))?.priority).toBe('high');

    await repository.setGameStatus('101', 18, 'completed');
    expect((await repository.exists('101', 18))?.priority).toBe('high');

    await repository.setGamePriority('101', 18, 'max' as never);
    expect((await repository.exists('101', 18))?.priority).toBeNull();

    await repository.setGamePriority('101', 18, null);
    expect((await repository.exists('101', 18))?.priority).toBeNull();

    await expect(repository.setGamePriority('999', 999, 'low')).resolves.toBeUndefined();
  });

  it('stores priority filters, sort and grouping in views', async () => {
    const view = await repository.createView({
      name: 'Play next',
      listType: 'collection',
      filters: {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'priority',
        sortDirection: 'desc',
        priorities: ['high', 'high', 'none'],
      },
      groupBy: 'priority',
    });

    expect(view.groupBy).toBe('priority');
    expect(view.filters).toMatchObject({
      sortField: 'priority',
      sortDirection: 'desc',
      priorities: ['high', 'none'],
    });
  });

  describe('saved view sort and grouping', () => {
    // Keyed by the union types, so adding an option without listing it here is a type error.
    const groupings: Record<GameGroupByField, true> = {
      none: true,
      platform: true,
      developer: true,
      franchise: true,
      collection: true,
      tag: true,
      genre: true,
      publisher: true,
      releaseYear: true,
      priority: true,
    };
    // Sorts not limited to a list type or behind a feature flag.
    const sorts = [
      'title',
      'releaseDate',
      'createdAt',
      'hltb',
      'review',
      'metacritic',
      'priority',
      'platform',
    ] as const;

    const save = (
      sortField: GameListFilters['sortField'],
      groupBy: GameGroupByField
    ): Promise<GameListView> =>
      repository.createView({
        name: 'View',
        listType: 'collection',
        filters: { ...DEFAULT_GAME_LIST_FILTERS, sortField, sortDirection: 'desc' },
        groupBy,
      });

    it.each(Object.keys(groupings) as GameGroupByField[])('keeps %s grouping', async (groupBy) => {
      const created = await save('title', groupBy);
      expect(created.groupBy).toBe(groupBy);

      const other = await save('title', groupBy === 'none' ? 'platform' : 'none');
      const updated = await repository.updateView(other.id ?? 0, { groupBy });
      expect(updated?.groupBy).toBe(groupBy);

      // Renaming normalizes the stored grouping again.
      const renamed = await repository.updateView(created.id ?? 0, { name: 'Renamed' });
      expect(renamed?.groupBy).toBe(groupBy);
    });

    it.each(sorts)('keeps %s sort', async (sortField) => {
      const created = await save(sortField, 'none');
      expect(created.filters).toMatchObject({ sortField, sortDirection: 'desc' });

      const other = await save('title', 'none');
      const updated = await repository.updateView(other.id ?? 0, { filters: created.filters });
      expect(updated?.filters).toMatchObject({ sortField, sortDirection: 'desc' });

      const renamed = await repository.updateView(created.id ?? 0, { name: 'Renamed' });
      expect(renamed?.filters.sortField).toBe(sortField);
    });
  });

  it('deduplicates and normalizes tag assignments', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.setGameTags('101', 18, [2, 2, -1, 3]);
    const stored = await repository.exists('101', 18);
    expect(stored?.tagIds).toEqual([2, 3]);
  });

  describe('updateGameTags', () => {
    let ids: number[];

    beforeEach(async () => {
      await repository.upsertFromCatalog(mario, 'collection');
      ids = [];
      for (const name of ['A', 'B', 'C', 'D']) {
        ids.push(requireValue((await repository.upsertTag({ name, color: '#000000' })).id));
      }
    });

    const storedTagIds = async () => (await repository.exists('101', 18))?.tagIds;

    it('adds and removes tags while keeping the others', async () => {
      const [a, b, c, d] = ids;
      await repository.setGameTags('101', 18, [a, b, c]);

      expect(
        await repository.updateGameTags('101', 18, { addTagIds: [b, d], removeTagIds: [a, 99] })
      ).toBe(true);
      expect(await storedTagIds()).toEqual([b, c, d]);
    });

    it('writes nothing for a matching or missing game, or a tag that was deleted', async () => {
      const [a, b] = ids;
      const before = await repository.setGameTags('101', 18, [a]);
      await repository.deleteTag(b);

      const add = (tagId: number, gameId = '101') =>
        repository.updateGameTags(gameId, 18, { addTagIds: [tagId], removeTagIds: [] });
      expect(await add(a)).toBe(false);
      expect(await add(b)).toBe(false);
      expect(await add(a, '999')).toBe(false);

      expect((await repository.exists('101', 18))?.updatedAt).toBe(before?.updatedAt);
      expect(await storedTagIds()).toEqual([a]);
    });

    it('keeps changes from other writers running at the same time', async () => {
      const [a, b, c, d] = ids;
      await repository.setGameTags('101', 18, [a]);

      await Promise.all([
        repository.updateGameTags('101', 18, { addTagIds: [b], removeTagIds: [] }),
        repository.updateGameTags('101', 18, { addTagIds: [c], removeTagIds: [a] }),
        repository.updateGameTags('101', 18, { addTagIds: [d], removeTagIds: [] }),
      ]);
      expect(await storedTagIds()).toEqual([b, c, d]);
    });
  });

  it('stores and resets custom metadata without overwriting IGDB metadata', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.setGameCustomMetadata('101', 18, {
      title: 'My Mario',
      platform: { name: 'Nintendo Switch', igdbId: 130 },
    });

    const customized = await repository.exists('101', 18);
    expect(customized?.title).toBe('Super Mario Bros.');
    expect(customized?.platform).toBe('NES');
    expect(customized?.customTitle).toBe('My Mario');
    expect(customized?.customPlatform).toBe('Nintendo Switch');
    expect(customized?.customPlatformIgdbId).toBe(130);

    await repository.setGameCustomMetadata('101', 18, { title: null, platform: null });
    const reset = await repository.exists('101', 18);
    expect(reset?.customTitle).toBeNull();
    expect(reset?.customPlatform).toBeNull();
    expect(reset?.customPlatformIgdbId).toBeNull();
  });

  it('stores and resets custom cover image', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    const customCoverUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
    const remoteCustomCoverUrl = 'https://images.example.com/custom-cover.jpg';
    const protocolRelativeCustomCoverUrl = '//images.example.com/custom-cover.jpg';
    const credentialedCustomCoverUrl = 'https://user:pass@images.example.com/custom-cover.jpg';

    await repository.setGameCustomCover('101', 18, customCoverUrl);
    const customized = await repository.exists('101', 18);
    expect(customized?.customCoverUrl).toBe(customCoverUrl);

    await repository.setGameCustomCover('101', 18, remoteCustomCoverUrl);
    const remoteCustomized = await repository.exists('101', 18);
    expect(remoteCustomized?.customCoverUrl).toBe(remoteCustomCoverUrl);

    await repository.setGameCustomCover('101', 18, protocolRelativeCustomCoverUrl);
    const protocolRelativeCustomized = await repository.exists('101', 18);
    expect(protocolRelativeCustomized?.customCoverUrl).toBe(
      'https://images.example.com/custom-cover.jpg'
    );

    await repository.setGameCustomCover('101', 18, credentialedCustomCoverUrl);
    const rejectedCredentialed = await repository.exists('101', 18);
    expect(rejectedCredentialed?.customCoverUrl).toBeNull();

    await repository.setGameCustomCover('101', 18, null);
    const reset = await repository.exists('101', 18);
    expect(reset?.customCoverUrl).toBeNull();
  });

  it('promotes a legacy cover to the custom cover field in one write', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    const updated = await repository.promoteLegacyCoverToCustomCover(
      '101',
      18,
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
      'thegamesdb'
    );

    expect(updated?.coverUrl).toBe(
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg'
    );
    expect(updated?.coverSource).toBe('thegamesdb');
    expect(updated?.customCoverUrl).toBe(
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg'
    );

    const stored = await repository.exists('101', 18);
    expect(stored?.coverUrl).toBe(
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg'
    );
    expect(stored?.coverSource).toBe('thegamesdb');
    expect(stored?.customCoverUrl).toBe(
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg'
    );
  });

  it('stores notes, normalizes line endings, and clears empty notes', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.setGameNotes('101', 18, 'Line 1\r\nLine 2');
    const withNotes = await repository.exists('101', 18);
    expect(withNotes?.notes).toBe('Line 1\nLine 2');

    await repository.setGameNotes('101', 18, '');
    const cleared = await repository.exists('101', 18);
    expect(cleared?.notes).toBeNull();
  });

  it('adds and removes one manual copy per location', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    const added = await repository.setGameCopy('101', 18, 'shelf', true);
    expect(added?.copies?.map((copy) => copy.locationId)).toEqual(['shelf']);
    const addedAt = added?.copies?.[0]?.addedAt;

    // Adding again keeps the original copy and date.
    const again = await repository.setGameCopy('101', 18, 'shelf', true);
    expect(again?.copies).toEqual([{ locationId: 'shelf', addedAt }]);

    await repository.setGameCopy('101', 18, 'ps-vita', true);
    const removed = await repository.setGameCopy('101', 18, 'shelf', false);
    expect(removed?.copies?.map((copy) => copy.locationId)).toEqual(['ps-vita']);
    expect((await repository.exists('101', 18))?.copies?.map((copy) => copy.locationId)).toEqual([
      'ps-vita',
    ]);

    const dated = await repository.setGameCopy('101', 18, 'psp', true, '2025-01-02T00:00:00.000Z');
    expect(dated?.copies?.find((copy) => copy.locationId === 'psp')?.addedAt).toBe(
      '2025-01-02T00:00:00.000Z'
    );

    expect(await repository.setGameCopy('999', 999, 'shelf', true)).toBeUndefined();
  });

  it('covers private normalizers for custom cover urls and group by fallbacks', () => {
    const repositoryPrivate = repository as unknown as {
      normalizeCustomCoverUrl: (value: string | null | undefined) => string | null;
      normalizeGroupBy: (value: string | null | undefined) => string;
    };

    expect(repositoryPrivate.normalizeCustomCoverUrl('file:///tmp/cover.png')).toBeNull();
    expect(repositoryPrivate.normalizeCustomCoverUrl('//images.example.com/custom-cover.jpg')).toBe(
      'https://images.example.com/custom-cover.jpg'
    );
    expect(repositoryPrivate.normalizeGroupBy('invalid')).toBe('none');
  });

  it('stores structure-only rich-text notes', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.setGameNotes('101', 18, '<ul><li><p></p></li></ul>');
    const withList = await repository.exists('101', 18);
    expect(withList?.notes).toContain('<ul');

    await repository.setGameNotes(
      '101',
      18,
      '<details><summary><p></p></summary><div data-type="detailsContent"><p></p></div></details>'
    );
    const withDetails = await repository.exists('101', 18);
    expect(withDetails?.notes).toContain('<details');
  });

  it('preserves meaningful note whitespace while sanitizing unsafe html', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.setGameNotes('101', 18, '  hello<script>alert(1)</script>  ');
    const stored = await repository.exists('101', 18);
    expect(stored?.notes).toBe('  hello  ');
  });

  it('preserves existing notes when catalog metadata is refreshed', async () => {
    await repository.upsertFromCatalog(mario, 'collection');
    await repository.setGameNotes('101', 18, 'Track hidden item locations');

    await repository.upsertFromCatalog(
      { ...mario, title: 'Super Mario Bros. Updated' },
      'collection'
    );

    const stored = await repository.exists('101', 18);
    expect(stored?.notes).toBe('Track hidden item locations');
  });

  it('normalizes metacritic score/url on create and update', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        metacriticScore: 87.6,
        metacriticUrl: '//www.metacritic.com/game/super-mario-bros/',
      },
      'collection'
    );

    const created = await repository.exists('101', 18);
    expect(created?.metacriticScore).toBe(88);
    expect(created?.metacriticUrl).toBe('https://www.metacritic.com/game/super-mario-bros/');

    await repository.upsertFromCatalog(
      {
        ...mario,
        metacriticScore: 101,
        metacriticUrl: 'ftp://invalid',
      },
      'collection'
    );
    const invalidUpdated = await repository.exists('101', 18);
    expect(invalidUpdated?.metacriticScore).toBeNull();
    expect(invalidUpdated?.metacriticUrl).toBeNull();

    await repository.upsertFromCatalog(
      {
        ...mario,
        metacriticScore: 95,
        metacriticUrl: 'https://www.metacritic.com/game/super-mario-bros/',
      },
      'collection'
    );
    const httpsUpdated = await repository.exists('101', 18);
    expect(httpsUpdated?.metacriticScore).toBe(95);
    expect(httpsUpdated?.metacriticUrl).toBe('https://www.metacritic.com/game/super-mario-bros/');
  });

  it('normalizes reviewScore preserving decimals on create and update', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 88.2,
        reviewUrl: 'https://www.metacritic.com/game/super-mario-bros/',
        reviewSource: 'metacritic',
      },
      'collection'
    );

    const created = await repository.exists('101', 18);
    expect(created?.reviewScore).toBe(88.2);

    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 95,
        reviewUrl: 'https://www.metacritic.com/game/super-mario-bros/',
        reviewSource: 'metacritic',
      },
      'collection'
    );
    const intUpdated = await repository.exists('101', 18);
    expect(intUpdated?.reviewScore).toBe(95);

    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 101,
        reviewUrl: 'https://www.metacritic.com/game/super-mario-bros/',
        reviewSource: 'metacritic',
      },
      'collection'
    );
    const outOfRange = await repository.exists('101', 18);
    expect(outOfRange?.reviewScore).toBeNull();

    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 0,
        reviewUrl: null,
        reviewSource: null,
      },
      'collection'
    );
    const zeroScore = await repository.exists('101', 18);
    expect(zeroScore?.reviewScore).toBeNull();

    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 100,
        reviewUrl: null,
        reviewSource: null,
      },
      'collection'
    );
    const maxScore = await repository.exists('101', 18);
    expect(maxScore?.reviewScore).toBe(100);
  });

  it('preserves existing metacritic score/url when absent in partial upsert', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        metacriticScore: 92,
        metacriticUrl: 'https://www.metacritic.com/game/super-mario-bros/',
      },
      'collection'
    );

    await repository.upsertFromCatalog(
      { ...mario, title: 'Super Mario Bros. Updated' },
      'collection'
    );

    const stored = await repository.exists('101', 18);
    expect(stored?.metacriticScore).toBe(92);
    expect(stored?.metacriticUrl).toBe('https://www.metacritic.com/game/super-mario-bros/');
  });

  it('does not backfill metacritic fields with MobyGames review data on update', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 78,
        reviewUrl: 'https://www.mobygames.com/game/super-mario-bros/',
        reviewSource: 'mobygames',
        metacriticScore: null,
        metacriticUrl: null,
      },
      'collection'
    );

    const initial = await repository.exists('101', 18);
    expect(initial?.reviewScore).toBe(78);
    expect(initial?.metacriticScore).toBeNull();
    expect(initial?.metacriticUrl).toBeNull();

    await repository.upsertFromCatalog(
      {
        ...mario,
        reviewScore: 82,
        reviewUrl: 'https://www.mobygames.com/game/super-mario-bros/',
        reviewSource: 'mobygames',
        metacriticScore: null,
        metacriticUrl: null,
      },
      'collection'
    );

    const updated = await repository.exists('101', 18);
    expect(updated?.reviewScore).toBe(82);
    expect(updated?.metacriticScore).toBeNull();
    expect(updated?.metacriticUrl).toBeNull();
  });

  it('persists explicit lookup query overrides and lock flags on existing entries', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.upsertFromCatalog(
      {
        ...mario,
        hltbMatchGameId: 7002,
        hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
        hltbMatchQueryTitle: 'Mario Legacy',
        hltbMatchQueryReleaseYear: 1987,
        hltbMatchQueryPlatform: 'Famicom',
        hltbMatchLocked: true,
        reviewMatchQueryTitle: 'Mario Legacy Review',
        reviewMatchQueryReleaseYear: 1988,
        reviewMatchQueryPlatform: 'NES',
        reviewMatchPlatformIgdbId: 18,
        reviewMatchMobygamesGameId: 1234,
        reviewMatchLocked: false,
      },
      'collection'
    );

    const stored = await repository.exists('101', 18);
    expect(stored?.hltbMatchGameId).toBe(7002);
    expect(stored?.hltbMatchUrl).toBe('https://howlongtobeat.com/game/7002');
    expect(stored?.hltbMatchQueryTitle).toBe('Mario Legacy');
    expect(stored?.hltbMatchQueryReleaseYear).toBe(1987);
    expect(stored?.hltbMatchQueryPlatform).toBe('Famicom');
    expect(stored?.hltbMatchLocked).toBe(true);
    expect(stored?.reviewMatchQueryTitle).toBe('Mario Legacy Review');
    expect(stored?.reviewMatchQueryReleaseYear).toBe(1988);
    expect(stored?.reviewMatchQueryPlatform).toBe('NES');
    expect(stored?.reviewMatchPlatformIgdbId).toBe(18);
    expect(stored?.reviewMatchMobygamesGameId).toBe(1234);
    expect(stored?.reviewMatchLocked).toBe(false);
  });

  it('upserts tags by name and by id', async () => {
    const created = await repository.upsertTag({ name: 'Backlog', color: '#111111' });
    const byName = await repository.upsertTag({ name: 'backlog', color: '#222222' });
    const byId = await repository.upsertTag({
      id: created.id,
      name: 'Backlog Updated',
      color: '#333333',
    });
    const tags = await repository.listTags();

    expect(byName.id).toBe(created.id);
    expect(byName.color).toBe('#222222');
    expect(byId.name).toBe('Backlog Updated');
    expect(tags).toHaveLength(1);
  });

  it('creates, updates, lists, gets and deletes views', async () => {
    const created = await repository.createView({
      name: '  My View  ',
      listType: 'collection',
      filters: {
        sortField: 'releaseDate',
        sortDirection: 'desc',
        platform: ['Switch', 'Switch', ''],
        genres: ['Action', 'Action'],
        statuses: ['playing', 'playing', 'none'],
        tags: ['A', 'A', ''],
        ratings: [5, 5, 'none'],
        hltbMainHoursMin: 5,
        hltbMainHoursMax: 30,
        releaseDateFrom: '2024-01-01T00:00:00.000Z',
        releaseDateTo: '2024-12-31T00:00:00.000Z',
      },
      groupBy: 'platform',
    });

    const createdId = requireValue(created.id);
    const fetched = await repository.getView(createdId);
    expect(fetched?.name).toBe('My View');
    expect(fetched?.filters.platform).toEqual(['Switch']);
    expect(fetched?.filters.releaseDateFrom).toBe('2024-01-01');
    expect(fetched?.filters.excludedStatuses).toEqual([]);
    expect(fetched?.filters.excludedTags).toEqual([]);
    expect(fetched?.groupBy).toBe('platform');

    const updated = await repository.updateView(createdId, {
      name: ' Renamed ',
      filters: {
        sortField: 'title',
        sortDirection: 'asc',
        platform: [],
        collections: [],
        developers: [],
        franchises: [],
        publishers: [],
        gameTypes: [],
        genres: [],
        statuses: [],
        tags: [],
        excludedPlatform: [],
        excludedGenres: [],
        excludedStatuses: ['none', 'playing'],
        excludedTags: ['__none__', 'Spoilers'],
        excludedGameTypes: [],
        ratings: [],
        hltbMainHoursMin: null,
        hltbMainHoursMax: null,
        releaseDateFrom: null,
        releaseDateTo: null,
      },
      groupBy: 'publisher',
    });

    expect(updated?.name).toBe('Renamed');
    expect(updated?.groupBy).toBe('publisher');
    expect(updated?.filters.excludedStatuses).toEqual(['playing']);
    expect(updated?.filters.excludedTags).toEqual(['Spoilers']);

    const list = await repository.listViews('collection');
    expect(list).toHaveLength(1);

    await repository.deleteView(createdId);
    expect(await repository.getView(createdId)).toBeUndefined();
  });

  it('keeps discounted on wishlist views and strips it on collection views', async () => {
    const wishlistView = await repository.createView({
      name: 'Wishlist deals',
      listType: 'wishlist',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, discounted: true },
      groupBy: 'none',
    });
    expect(wishlistView.filters.discounted).toBe(true);

    const collectionView = await repository.createView({
      name: 'Collection deals',
      listType: 'collection',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, discounted: true },
      groupBy: 'none',
    });
    expect(collectionView.filters.discounted).toBe(false);
  });

  it('keeps the copies filter on collection views and resets it on wishlist views', async () => {
    const collectionView = await repository.createView({
      name: 'No copy',
      listType: 'collection',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, copyStatus: 'noCopy', copyLocations: ['psp'] },
      groupBy: 'none',
    });
    expect(collectionView.filters.copyStatus).toBe('noCopy');
    expect(collectionView.filters.copyLocations).toEqual(['psp']);

    const wishlistView = await repository.createView({
      name: 'Wishlist no copy',
      listType: 'wishlist',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, copyStatus: 'noCopy', copyLocations: ['psp'] },
      groupBy: 'none',
    });
    expect(wishlistView.filters.copyStatus).toBe('all');
    expect(wishlistView.filters.copyLocations).toEqual([]);
  });

  it('keeps release status on wishlist views and resets it on collection views', async () => {
    const wishlistView = await repository.createView({
      name: 'Wishlist released',
      listType: 'wishlist',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, releaseStatus: 'released' },
      groupBy: 'none',
    });
    expect(wishlistView.filters.releaseStatus).toBe('released');

    const collectionView = await repository.createView({
      name: 'Collection released',
      listType: 'collection',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, releaseStatus: 'released' },
      groupBy: 'none',
    });
    expect(collectionView.filters.releaseStatus).toBe('all');
  });

  it('returns undefined when updating a missing view', async () => {
    const updated = await repository.updateView(404, { name: 'Missing' });
    expect(updated).toBeUndefined();
  });

  it('falls back to default sort field when view sort field is invalid', async () => {
    const created = await repository.createView({
      name: 'Sort fallback',
      listType: 'collection',
      filters: {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'unsupported' as never,
      },
      groupBy: 'none',
    });
    expect(created.filters.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('keeps releasing soon view sort only for wishlist views', async () => {
    const wishlistView = await repository.createView({
      name: 'Releasing soon wishlist',
      listType: 'wishlist',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'releasingSoon' },
      groupBy: 'none',
    });
    const collectionView = await repository.createView({
      name: 'Releasing soon collection',
      listType: 'collection',
      filters: { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'releasingSoon' },
      groupBy: 'none',
    });

    expect(wishlistView.filters.sortField).toBe('releasingSoon');
    expect(collectionView.filters.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('throws for invalid game and view inputs', async () => {
    await expect(
      repository.upsertFromCatalog({ ...mario, igdbGameId: ' ' }, 'collection')
    ).rejects.toThrow('IGDB game id is required.');
    await expect(
      repository.upsertFromCatalog({ ...mario, platformIgdbId: null }, 'collection')
    ).rejects.toThrow('IGDB platform id is required.');
    await expect(
      repository.upsertFromCatalog({ ...mario, platform: ' ' }, 'collection')
    ).rejects.toThrow('Platform is required.');
    await expect(
      repository.createView({
        name: ' ',
        listType: 'collection',
        filters: {
          sortField: 'title',
          sortDirection: 'asc',
          platform: [],
          genres: [],
          statuses: [],
          tags: [],
          ratings: [],
          hltbMainHoursMin: null,
          hltbMainHoursMax: null,
          releaseDateFrom: null,
          releaseDateTo: null,
        },
        groupBy: 'none',
      })
    ).rejects.toThrow('View name is required.');
  });

  it('queues outbox operations when sync writer is configured', async () => {
    const syncNow = vi.fn().mockResolvedValue(undefined);
    const writer: SyncOutboxWriter & { syncNow: () => Promise<void> } = {
      syncNow,
      enqueueOperation: async () => Promise.resolve(),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AppDb,
        STORAGE_ENGINE_PROVIDER,
        LocalGameRepository,
        { provide: SYNC_OUTBOX_WRITER, useValue: writer },
      ],
    });

    const queuedDb = TestBed.inject(AppDb);
    const queuedRepository = TestBed.inject(LocalGameRepository);

    await expect(queuedRepository.upsertFromCatalog(mario, 'collection')).resolves.toBeDefined();
    await expect(queuedRepository.remove('101', 18)).resolves.toBeUndefined();
    await expect(
      queuedRepository.upsertTag({ name: 'Queue Tag', color: '#ff0000' })
    ).resolves.toBeDefined();
    const queuedView = await queuedRepository.createView({
      name: ' Queue View ',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
    });
    await expect(queuedRepository.deleteView(requireValue(queuedView.id))).resolves.toBeUndefined();

    const outbox = await queuedDb.outbox.toArray();
    expect(
      outbox.some((entry) => entry.entityType === 'game' && entry.operation === 'upsert')
    ).toBe(true);
    expect(
      outbox.some((entry) => entry.entityType === 'game' && entry.operation === 'delete')
    ).toBe(true);
    expect(outbox.some((entry) => entry.entityType === 'tag' && entry.operation === 'upsert')).toBe(
      true
    );
    expect(
      outbox.some((entry) => entry.entityType === 'view' && entry.operation === 'upsert')
    ).toBe(true);
    expect(
      outbox.some((entry) => entry.entityType === 'view' && entry.operation === 'delete')
    ).toBe(true);
    expect(syncNow).toHaveBeenCalledTimes(5);

    await queuedDb.delete();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [AppDb, STORAGE_ENGINE_PROVIDER, LocalGameRepository],
    });
    db = TestBed.inject(AppDb);
    repository = TestBed.inject(LocalGameRepository);
  });

  it('rolls back game mutation when outbox enqueue fails', async () => {
    const syncNow = vi.fn().mockResolvedValue(undefined);
    const writer: SyncOutboxWriter & { syncNow: () => Promise<void> } = {
      syncNow,
      enqueueOperation: async () => Promise.resolve(),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AppDb,
        STORAGE_ENGINE_PROVIDER,
        LocalGameRepository,
        { provide: SYNC_OUTBOX_WRITER, useValue: writer },
      ],
    });

    const queuedDb = TestBed.inject(AppDb);
    const queuedRepository = TestBed.inject(LocalGameRepository);
    const queuedEngine = TestBed.inject(DexieStorageEngine);
    const outboxPutSpy = vi
      .spyOn(queuedEngine, 'putOutboxEntry')
      .mockRejectedValueOnce(new Error('boom'));

    await expect(queuedRepository.upsertFromCatalog(mario, 'collection')).rejects.toThrow('boom');
    const stored = await queuedRepository.exists('101', 18);
    expect(stored).toBeUndefined();
    expect(syncNow).not.toHaveBeenCalled();

    outboxPutSpy.mockRestore();
    await queuedDb.delete();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [AppDb, STORAGE_ENGINE_PROVIDER, LocalGameRepository],
    });
    db = TestBed.inject(AppDb);
    repository = TestBed.inject(LocalGameRepository);
  });

  it('preserves incoming similarGameIgdbIds when updating an existing game', async () => {
    await repository.upsertFromCatalog(
      { ...mario, similarGameIgdbIds: ['200', '300'] },
      'collection'
    );
    const created = await repository.exists('101', 18);
    expect(created?.similarGameIgdbIds).toEqual(['200', '300']);

    await repository.upsertFromCatalog(
      { ...mario, similarGameIgdbIds: ['400', '500'] },
      'collection'
    );
    const updated = await repository.exists('101', 18);
    expect(updated?.similarGameIgdbIds).toEqual(['400', '500']);
  });

  it('clears steamAppId when catalog update explicitly sets it to null', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        steamAppId: 12345,
      },
      'collection'
    );

    const created = await repository.exists('101', 18);
    expect(created?.steamAppId).toBe(12345);

    await repository.upsertFromCatalog(
      {
        ...mario,
        steamAppId: null,
      },
      'collection'
    );

    const updated = await repository.exists('101', 18);
    expect(updated?.steamAppId).toBeNull();
  });

  it('persists normalized websites from catalog updates', async () => {
    await repository.upsertFromCatalog(
      {
        ...mario,
        websites: [
          {
            provider: 'steam',
            providerLabel: '',
            url: '//store.steampowered.com/app/620',
            typeId: 13,
            typeName: 'Steam',
            trusted: null,
          },
          {
            provider: 'steam',
            providerLabel: 'Steam',
            url: 'https://store.steampowered.com/app/620',
            typeId: 13,
            typeName: 'steam',
            trusted: true,
          },
          {
            provider: 'steam',
            providerLabel: 'Steam',
            url: 'https://user:pass@store.steampowered.com/app/620',
            typeId: 13,
            typeName: 'Steam',
            trusted: true,
          },
        ],
      },
      'collection'
    );

    const stored = await repository.exists('101', 18);
    expect(stored?.websites).toEqual([
      {
        provider: 'steam',
        providerLabel: 'Steam',
        url: 'https://store.steampowered.com/app/620',
        typeId: 13,
        typeName: 'Steam',
        trusted: null,
      },
    ]);
  });

  it('returns null for custom platform igdb id when it matches the default platform', async () => {
    await repository.upsertFromCatalog(mario, 'collection');

    await repository.setGameCustomMetadata('101', 18, {
      title: null,
      platform: { name: 'NES', igdbId: 18 },
    });

    const stored = await repository.exists('101', 18);
    expect(stored?.customPlatformIgdbId).toBeNull();
  });

  it('covers private normalizers and resolvers for repository edge cases', () => {
    const repositoryPrivate = repository as unknown as {
      normalizeTagIds: (value: unknown) => number[];
      normalizeMobyScore: (value: number | null | undefined) => number | null;
      normalizeWebsiteProviderLabel: (value: string | null | undefined, provider: string) => string;
      normalizePriceAmount: (value: number | null | undefined) => number | null;
      normalizePriceDiscountPercent: (value: number | null | undefined) => number | null;
      normalizeGameType: (value: unknown) => string | null;
      resolveGameType: (incoming: unknown, existing: unknown) => string | null;
      resolveCompletionHours: (
        incoming: number | null | undefined,
        existing: number | null | undefined
      ) => number | null;
      resolvePriceSource: (incoming: unknown, existing: unknown) => string | null;
      resolveFetchedAt: (
        incoming: string | null | undefined,
        existing: string | null | undefined
      ) => string | null;
      resolvePriceAmount: (
        incoming: number | null | undefined,
        existing: number | null | undefined
      ) => number | null;
      resolvePriceCurrency: (
        incoming: string | null | undefined,
        existing: string | null | undefined
      ) => string | null;
      resolvePriceDiscountPercent: (
        incoming: number | null | undefined,
        existing: number | null | undefined
      ) => number | null;
      resolvePriceIsFree: (
        incoming: boolean | null | undefined,
        existing: boolean | null | undefined
      ) => boolean | null;
      resolvePriceUrl: (
        incoming: string | null | undefined,
        existing: string | null | undefined
      ) => string | null;
      resolveMobyScore: (
        incoming: number | null | undefined,
        existing: number | null | undefined
      ) => number | null;
    };

    expect(repositoryPrivate.normalizeTagIds(undefined)).toEqual([]);
    expect(repositoryPrivate.normalizeMobyScore(8.84)).toBe(8.8);
    expect(repositoryPrivate.normalizePriceAmount(19.995)).toBe(20);
    expect(repositoryPrivate.normalizePriceDiscountPercent(12.345)).toBe(12.35);
    expect(repositoryPrivate.normalizeGameType('port')).toBe('port');
    expect(repositoryPrivate.resolveGameType('update', null)).toBe('update');
    expect(repositoryPrivate.resolveCompletionHours(18.44, null)).toBe(18.4);
    expect(repositoryPrivate.resolvePriceSource('steam_store', null)).toBe('steam_store');
    expect(repositoryPrivate.resolveFetchedAt(' 2024-01-02T00:00:00.000Z ', null)).toBe(
      '2024-01-02T00:00:00.000Z'
    );
    expect(repositoryPrivate.resolvePriceAmount(29.999, null)).toBe(30);
    expect(repositoryPrivate.resolvePriceCurrency(' usd ', null)).toBe('USD');
    expect(repositoryPrivate.resolvePriceDiscountPercent(33.335, null)).toBe(33.34);
    expect(repositoryPrivate.resolvePriceIsFree(true, null)).toBe(true);
    expect(repositoryPrivate.resolvePriceUrl('//store.example.com/game', null)).toBe(
      'https://store.example.com/game'
    );
    expect(repositoryPrivate.resolveMobyScore(7.76, null)).toBe(7.8);

    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'steam')).toBe('Steam');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'playstation')).toBe('PlayStation');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'xbox')).toBe('Xbox');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'nintendo')).toBe('Nintendo');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'epic')).toBe('Epic Games Store');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'gog')).toBe('GOG');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'itch')).toBe('itch.io');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'apple')).toBe('Apple App Store');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'android')).toBe('Google Play');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'amazon')).toBe('Amazon');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'oculus')).toBe('Meta Quest');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'gamejolt')).toBe('Game Jolt');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'kartridge')).toBe('Kartridge');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'utomik')).toBe('Utomik');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel('', 'unknown')).toBe('Unknown Store');
    expect(repositoryPrivate.normalizeWebsiteProviderLabel(' Custom Label ', 'steam')).toBe(
      'Custom Label'
    );
  });

  it('covers private outbox helpers and best-effort sync hooks', async () => {
    const syncNow = vi.fn().mockResolvedValue(undefined);
    const onOutboxEntryEnqueued = vi.fn(() => {
      throw new Error('ignore hook failure');
    });
    const writer: SyncOutboxWriter = {
      enqueueOperation: async () => Promise.resolve(),
      syncNow,
      onOutboxEntryEnqueued,
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AppDb,
        STORAGE_ENGINE_PROVIDER,
        LocalGameRepository,
        { provide: SYNC_OUTBOX_WRITER, useValue: writer },
      ],
    });

    const queuedRepository = TestBed.inject(LocalGameRepository) as unknown as {
      queueTagDelete: (id: number) => Promise<void>;
      queueViewUpsert: (view: {
        id: number;
        name: string;
        listType: 'collection';
        filters: typeof DEFAULT_GAME_LIST_FILTERS;
        groupBy: 'none';
        createdAt: string;
        updatedAt: string;
      }) => Promise<void>;
      queueViewDelete: (id: number) => Promise<void>;
      requestSyncNow: () => void;
    };
    const queuedDb = TestBed.inject(AppDb);

    await queuedRepository.queueTagDelete(12);
    await queuedRepository.queueViewUpsert({
      id: 7,
      name: 'Queued View',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    });
    await queuedRepository.queueViewDelete(7);
    queuedRepository.requestSyncNow();

    expect(onOutboxEntryEnqueued).toHaveBeenCalledTimes(3);
    expect(syncNow).toHaveBeenCalledTimes(1);

    const outbox = await queuedDb.outbox.toArray();
    expect(outbox.some((entry) => entry.entityType === 'tag' && entry.operation === 'delete')).toBe(
      true
    );
    expect(
      outbox.some((entry) => entry.entityType === 'view' && entry.operation === 'upsert')
    ).toBe(true);
    expect(
      outbox.some((entry) => entry.entityType === 'view' && entry.operation === 'delete')
    ).toBe(true);

    await queuedDb.delete();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AppDb,
        STORAGE_ENGINE_PROVIDER,
        LocalGameRepository,
        { provide: SYNC_OUTBOX_WRITER, useValue: {} },
      ],
    });

    const noSyncRepository = TestBed.inject(LocalGameRepository) as unknown as {
      requestSyncNow: () => void;
    };
    expect(() => {
      noSyncRepository.requestSyncNow();
    }).not.toThrow();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [AppDb, STORAGE_ENGINE_PROVIDER, LocalGameRepository],
    });
    db = TestBed.inject(AppDb);
    repository = TestBed.inject(LocalGameRepository);
  });

  it('keeps every current price source and drops the removed psprices', () => {
    const normalizePriceSource = (
      repository as unknown as { normalizePriceSource: (value: unknown) => unknown }
    ).normalizePriceSource.bind(repository);
    expect(normalizePriceSource('steam_store')).toBe('steam_store');
    expect(normalizePriceSource('playstation_store')).toBe('playstation_store');
    expect(normalizePriceSource('nintendo_eshop')).toBe('nintendo_eshop');
    expect(normalizePriceSource('psprices')).toBeNull();
    expect(normalizePriceSource('epic_games')).toBeNull();
  });
});
