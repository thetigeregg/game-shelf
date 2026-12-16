import { firstValueFrom, of, throwError } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { GAME_SEARCH_API, GameSearchApi } from '../api/game-search-api';
import { GAME_REPOSITORY, GameRepository } from '../data/game-repository';
import {
  DEFAULT_GAME_LIST_FILTERS,
  GameCatalogResult,
  GameEntry,
  GameListView,
} from '../models/game.models';
import { GameShelfService } from './game-shelf.service';
import { ImageCacheService } from './image-cache.service';
import { PlatformOrderService } from './platform-order.service';
import { ClientWriteAuthService } from './client-write-auth.service';

describe('GameShelfService', () => {
  let repository: {
    [K in keyof GameRepository]: ReturnType<typeof vi.fn>;
  };
  let searchApi: {
    [K in keyof GameSearchApi]: ReturnType<typeof vi.fn>;
  };
  let imageCacheService: {
    purgeGameCache: ReturnType<typeof vi.fn>;
  };
  let service: GameShelfService;
  const migrationStorageKey = 'game-shelf:igdb-cover-migration:v3';
  const legacyCustomCoverMigrationStorageKey = 'game-shelf:legacy-custom-cover-migration:v1';

  beforeEach(() => {
    localStorage.removeItem(migrationStorageKey);
    localStorage.removeItem(legacyCustomCoverMigrationStorageKey);
    repository = {
      listByType: vi.fn(),
      listAll: vi.fn(),
      upsertFromCatalog: vi.fn(),
      moveToList: vi.fn(),
      setGameTimestamps: vi.fn(),
      remove: vi.fn(),
      exists: vi.fn(),
      updateCover: vi.fn(),
      setGameStatus: vi.fn(),
      setGameRating: vi.fn(),
      setGamePriority: vi.fn(),
      setGameTags: vi.fn(),
      updateGameTags: vi.fn(),
      setGameNotes: vi.fn(),
      setGameCopy: vi.fn(),
      setGameCustomCover: vi.fn(),
      promoteLegacyCoverToCustomCover: vi.fn(),
      setGameCustomMetadata: vi.fn(),
      listTags: vi.fn(),
      upsertTag: vi.fn(),
      deleteTag: vi.fn(),
      listViews: vi.fn(),
      getView: vi.fn(),
      createView: vi.fn(),
      updateView: vi.fn(),
      deleteView: vi.fn(),
    };

    searchApi = {
      searchGames: vi.fn(),
      getGameById: vi.fn(),
      listPlatforms: vi.fn(),
      searchBoxArtByTitle: vi.fn(),
      lookupCompletionTimes: vi.fn(),
      lookupCompletionTimeCandidates: vi.fn(),
      lookupMetacriticScore: vi.fn(),
      lookupMetacriticCandidates: vi.fn(),
      lookupReviewScore: vi.fn(),
      lookupReviewCandidates: vi.fn(),
      lookupSteamPrice: vi.fn(),
      lookupNintendoEshopPrice: vi.fn(),
      lookupNintendoEshopCandidates: vi.fn(),
      lookupPlayStationStorePrice: vi.fn(),
      lookupPlayStationStoreCandidates: vi.fn(),
    };

    searchApi.lookupCompletionTimes.mockReturnValue(of(null));
    searchApi.lookupReviewScore.mockReturnValue(of(null));
    searchApi.lookupReviewCandidates.mockReturnValue(of([]));

    imageCacheService = {
      purgeGameCache: vi.fn().mockResolvedValue(undefined),
    };

    TestBed.configureTestingModule({
      providers: [
        GameShelfService,
        { provide: GAME_REPOSITORY, useValue: repository },
        { provide: GAME_SEARCH_API, useValue: searchApi },
        { provide: ImageCacheService, useValue: imageCacheService },
      ],
    });

    service = TestBed.inject(GameShelfService);
  });

  afterEach(() => {
    localStorage.removeItem(migrationStorageKey);
    localStorage.removeItem(legacyCustomCoverMigrationStorageKey);
    vi.restoreAllMocks();
  });

  it('returns empty search results for short queries and does not call API', async () => {
    const results = await firstValueFrom(service.searchGames('m'));

    expect(results).toEqual([]);
    expect(searchApi.searchGames).not.toHaveBeenCalled();
  });

  it('propagates API errors for valid search queries', async () => {
    searchApi.searchGames.mockReturnValue(throwError(() => new Error('API unavailable')));

    await expect(firstValueFrom(service.searchGames('mario'))).rejects.toThrow('API unavailable');
  });

  it('delegates add/move/remove actions to repository', async () => {
    const mario: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    repository.upsertFromCatalog.mockResolvedValue({
      ...mario,
      platform: 'Switch',
      platformIgdbId: 130,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.addGame(mario, 'collection');
    await service.moveGame('123', 130, 'wishlist');
    await service.removeGame('123', 130);

    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ igdbGameId: '123', platform: 'Switch', platformIgdbId: 130 }),
      'collection'
    );
    expect(repository.moveToList).toHaveBeenCalledWith('123', 130, 'wishlist');
    expect(repository.remove).toHaveBeenCalledWith('123', 130);
  });

  it('refreshes watched lists only when timestamp updates mutate a game', async () => {
    repository.listByType.mockResolvedValue([]);
    repository.listTags.mockResolvedValue([]);
    const subscription = service.watchList('collection').subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));

    repository.listByType.mockClear();
    repository.setGameTimestamps.mockResolvedValue(undefined);

    await service.setGameTimestamps('123', 130, {
      createdAt: '2024-01-01T00:00:00.000Z',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(repository.listByType).not.toHaveBeenCalled();

    repository.setGameTimestamps.mockResolvedValue({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
      enteredCollectionAt: '2024-01-01T00:00:00.000Z',
    });

    repository.listTags.mockResolvedValue([
      {
        id: 3,
        name: 'Favorites',
        color: '#ff0000',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    ]);
    repository.setGameTimestamps.mockResolvedValueOnce({
      igdbGameId: '123',
      platformIgdbId: 130,
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      tagIds: [3],
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    });
    const result = await service.setGameTimestamps('123', 130, {
      updatedAt: '2024-01-02T00:00:00.000Z',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(repository.listByType).toHaveBeenCalledTimes(1);
    // The game page shows the result, so it carries its tags.
    expect(result?.tags?.map((tag) => tag.name)).toEqual(['Favorites']);

    subscription.unsubscribe();
  });

  it('does not trigger pricing refresh in background for collection add', async () => {
    const mario: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Counter-Strike',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['PC'],
      platform: 'PC',
      platformIgdbId: 6,
      steamAppId: 12345,
      releaseDate: '2012-08-21T00:00:00.000Z',
      releaseYear: 2012,
    };

    const lookupSteamPrice = vi.fn(() => of({ status: 'unsupported_platform' }));
    (
      searchApi as unknown as {
        lookupSteamPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupSteamPrice = lookupSteamPrice;

    repository.upsertFromCatalog.mockResolvedValue({
      ...mario,
      platform: 'PC',
      platformIgdbId: 6,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    repository.exists.mockResolvedValue({
      ...mario,
      platform: 'PC',
      platformIgdbId: 6,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.addGame(mario, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lookupSteamPrice).not.toHaveBeenCalled();
  });

  it('can skip background enrichment and pricing refresh for imports', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '456',
      title: 'Pokemon Violet',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: '2022-11-18T00:00:00.000Z',
      releaseYear: 2022,
    };

    const lookupNintendoEshopPrice = vi.fn(() => of({ status: 'ok' }));
    (
      searchApi as unknown as {
        lookupNintendoEshopPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupNintendoEshopPrice = lookupNintendoEshopPrice;

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.addGame(game, 'wishlist', {
      enrichInBackground: false,
      refreshPricingInBackground: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupCompletionTimes).not.toHaveBeenCalled();
    expect(lookupNintendoEshopPrice).not.toHaveBeenCalled();
  });

  it('triggers Steam pricing refresh in background after wishlist add', async () => {
    const mario: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Counter-Strike',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['PC'],
      platform: 'PC',
      platformIgdbId: 6,
      steamAppId: 12345,
      releaseDate: '2012-08-21T00:00:00.000Z',
      releaseYear: 2012,
    };

    const lookupSteamPrice = vi.fn(() => of({ status: 'unsupported_platform' }));
    (
      searchApi as unknown as {
        lookupSteamPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupSteamPrice = lookupSteamPrice;

    repository.upsertFromCatalog.mockResolvedValue({
      ...mario,
      platform: 'PC',
      platformIgdbId: 6,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    repository.exists.mockResolvedValue({
      ...mario,
      platform: 'PC',
      platformIgdbId: 6,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.addGame(mario, 'wishlist');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lookupSteamPrice).toHaveBeenCalledWith('123', 6);
  });

  it('triggers a Nintendo eShop price refresh in background after adding a Switch game', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '456',
      title: 'Pokemon Violet',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: '2022-11-18T00:00:00.000Z',
      releaseYear: 2022,
    };

    const lookupNintendoEshopPrice = vi.fn(() => of({ status: 'ok' }));
    (
      searchApi as unknown as {
        lookupNintendoEshopPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupNintendoEshopPrice = lookupNintendoEshopPrice;

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    repository.exists.mockResolvedValue({
      ...game,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.addGame(game, 'wishlist');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(lookupNintendoEshopPrice).toHaveBeenCalledWith('456', 130);
  });

  it('enriches games with HLTB completion times during add when available', async () => {
    const mario: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 12,
        hltbMainExtraHours: 18.5,
        hltbCompletionistHours: 30,
        fetchedAt: '2026-11-01T10:00:00.000Z',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...mario,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(mario, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Mario Kart', 2017, 'Switch');
    expect(repository.upsertFromCatalog).toHaveBeenCalledTimes(2);
    expect(repository.upsertFromCatalog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        igdbGameId: '123',
        platform: 'Switch',
        platformIgdbId: 130,
      }),
      'collection'
    );
    expect(repository.upsertFromCatalog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        hltbMainHours: 12,
        hltbMainExtraHours: 18.5,
        hltbCompletionistHours: 30,
        hltbFetchedAt: '2026-11-01T10:00:00.000Z',
      }),
      'collection'
    );
  });

  it('skips HLTB lookup during add when completion times are already present', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      hltbMainHours: 12.34,
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');

    expect(searchApi.lookupCompletionTimes).not.toHaveBeenCalled();
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ hltbMainHours: 12.34 }),
      'collection'
    );
  });

  it('skips review score lookup when game already has a valid review score', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '500',
      title: 'Already Scored',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      reviewScore: 85,
      reviewUrl: 'https://www.metacritic.com/game/already-scored/',
      reviewSource: 'metacritic',
      releaseDate: null,
      releaseYear: 2022,
    };

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupReviewScore).not.toHaveBeenCalled();
    expect(repository.upsertFromCatalog).toHaveBeenCalledTimes(1);
  });

  it('triggers review score lookup when review score is out of valid range', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '501',
      title: 'Out Of Range Score',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      reviewScore: 150,
      releaseDate: null,
      releaseYear: 2022,
    };

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Out Of Range Score',
      2022,
      'Switch',
      130
    );
  });

  it('enriches games with review score during add when available', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 85,
        reviewUrl: 'https://www.metacritic.com/game/mario-kart-8-deluxe/',
        reviewSource: 'metacritic',
        fetchedAt: '2026-10-30T08:00:00.000Z',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith('Mario Kart', 2017, 'Switch', 130);
    expect(repository.upsertFromCatalog).toHaveBeenCalledTimes(2);
    expect(repository.upsertFromCatalog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        reviewScore: 85,
        reviewUrl: 'https://www.metacritic.com/game/mario-kart-8-deluxe/',
        reviewSource: 'metacritic',
        metacriticScore: 85,
        metacriticUrl: 'https://www.metacritic.com/game/mario-kart-8-deluxe/',
        reviewFetchedAt: '2026-10-30T08:00:00.000Z',
      }),
      'collection'
    );
  });

  it('continues add when HLTB lookup fails', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    searchApi.lookupCompletionTimes.mockReturnValue(throwError(() => new Error('HLTB down')));
    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalled();
    expect(repository.upsertFromCatalog).toHaveBeenCalledTimes(1);
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ igdbGameId: '123', platform: 'Switch', platformIgdbId: 130 }),
      'collection'
    );
  });

  it('continues add when review lookup fails', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Mario Kart',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: '2017-04-28T00:00:00.000Z',
      releaseYear: 2017,
    };

    searchApi.lookupReviewScore.mockReturnValue(throwError(() => new Error('reviews down')));
    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith('Mario Kart', 2017, 'Switch', 130);
    expect(repository.upsertFromCatalog).toHaveBeenCalledTimes(1);
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ igdbGameId: '123', platform: 'Switch', platformIgdbId: 130 }),
      'collection'
    );
  });

  it('skips HLTB lookup for short titles during add', async () => {
    const game: GameCatalogResult = {
      igdbGameId: '123',
      title: 'x',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    };

    repository.upsertFromCatalog.mockResolvedValue({
      ...game,
      listType: 'collection',
      platform: 'Switch',
      platformIgdbId: 130,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    await service.addGame(game, 'collection');

    expect(searchApi.lookupCompletionTimes).not.toHaveBeenCalled();
  });

  it('returns API search results for valid queries', async () => {
    const expected: GameCatalogResult[] = [
      {
        igdbGameId: '1',
        title: 'Mario',
        coverUrl: null,
        coverSource: 'none',
        developers: [],
        franchises: [],
        genres: [],
        publishers: [],
        platforms: [],
        platform: null,
        platformIgdbId: null,
        releaseDate: null,
        releaseYear: null,
      },
    ];
    searchApi.searchGames.mockReturnValue(of(expected));

    const result = await firstValueFrom(service.searchGames('mario'));

    expect(result).toEqual(expected);
    expect(searchApi.searchGames).toHaveBeenCalledWith('mario', undefined);
  });

  it('delegates platform-filtered search queries', async () => {
    searchApi.searchGames.mockReturnValue(of([]));

    await firstValueFrom(service.searchGames('mario', 130));

    expect(searchApi.searchGames).toHaveBeenCalledWith('mario', 130);
  });

  it('uses IGDB direct lookup when query is in igdb:<id> format', async () => {
    const expected: GameCatalogResult = {
      igdbGameId: '4512',
      title: 'Einhänder',
      coverUrl: null,
      coverSource: 'none',
      developers: [],
      franchises: [],
      genres: [],
      publishers: [],
      platforms: ['PlayStation'],
      platform: 'PlayStation',
      platformIgdbId: 7,
      releaseDate: null,
      releaseYear: null,
    };
    searchApi.getGameById.mockReturnValue(of(expected));

    const result = await firstValueFrom(service.searchGames('igdb:4512', 130));

    expect(searchApi.getGameById).toHaveBeenCalledWith('4512');
    expect(searchApi.searchGames).not.toHaveBeenCalled();
    expect(result).toEqual([expected]);
  });

  it('supports case-insensitive and spaced igdb:<id> direct lookup queries', async () => {
    const expected: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Test Game',
      coverUrl: null,
      coverSource: 'none',
      developers: [],
      franchises: [],
      genres: [],
      publishers: [],
      platforms: [],
      platform: null,
      platformIgdbId: null,
      releaseDate: null,
      releaseYear: null,
    };
    searchApi.getGameById.mockReturnValue(of(expected));

    const result = await firstValueFrom(service.searchGames('  IGDB:   123   '));

    expect(searchApi.getGameById).toHaveBeenCalledWith('123');
    expect(searchApi.searchGames).not.toHaveBeenCalled();
    expect(result).toEqual([expected]);
  });

  it('skips preferred-platform cover migration when already completed', async () => {
    localStorage.setItem(migrationStorageKey, '1');

    await service.migratePreferredPlatformCoversToIgdb();

    expect(repository.listAll).not.toHaveBeenCalled();
  });

  it('marks preferred-platform cover migration complete when no candidates exist', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '1',
        title: 'Switch Game',
        platformIgdbId: 130,
        platform: 'Nintendo Switch',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/switch.jpg',
        coverSource: 'thegamesdb',
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);

    await service.migratePreferredPlatformCoversToIgdb();

    expect(localStorage.getItem(migrationStorageKey)).toBe('1');
    expect(repository.updateCover).not.toHaveBeenCalled();
  });

  it('migrates preferred-platform TheGamesDB covers to IGDB and purges caches', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '4512',
        title: 'Example',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '4512',
        title: 'Example',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/example.jpg',
        coverSource: 'igdb',
        platform: 'PlayStation 5',
        platformIgdbId: 167,
        platforms: ['PlayStation 5'],
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );
    repository.updateCover.mockResolvedValue({
      igdbGameId: '4512',
      title: 'Example',
      platformIgdbId: 167,
      platform: 'PlayStation 5',
      coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/example.jpg',
      coverSource: 'igdb',
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));

    await service.migratePreferredPlatformCoversToIgdb();

    expect(imageCacheService.purgeGameCache).toHaveBeenCalledWith('4512::167');
    expect(repository.updateCover).toHaveBeenCalledWith(
      '4512',
      167,
      'https://images.igdb.com/igdb/image/upload/t_cover_big/example.jpg',
      'igdb'
    );
    expect(fetchSpy).toHaveBeenCalled();
    expect(localStorage.getItem(migrationStorageKey)).toBe('1');
  });

  it('continues preferred-platform cover migration when per-game refresh fails', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '4512',
        title: 'Example',
        platformIgdbId: 508,
        platform: 'Nintendo Switch 2',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/example2.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    searchApi.getGameById.mockReturnValue(throwError(() => new Error('IGDB unavailable')));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));

    await service.migratePreferredPlatformCoversToIgdb();

    expect(repository.updateCover).not.toHaveBeenCalled();
    expect(localStorage.getItem(migrationStorageKey)).toBe('1');
  });

  it('skips server purge request when migration candidates do not have valid TheGamesDB URLs', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '4512',
        title: 'Example',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'not-a-url',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '4512',
        title: 'Example',
        coverUrl: null,
        coverSource: 'none',
        platforms: ['PlayStation 5'],
        platform: 'PlayStation 5',
        platformIgdbId: 167,
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));

    await service.migratePreferredPlatformCoversToIgdb();

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('continues migration when localStorage read throws', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    repository.listAll.mockResolvedValue([]);

    await service.migratePreferredPlatformCoversToIgdb();

    expect(getItemSpy).toHaveBeenCalled();
  });

  it('includes client write token in server purge request when token is configured', async () => {
    const clientWriteAuthService = TestBed.inject(ClientWriteAuthService);
    vi.spyOn(clientWriteAuthService, 'getToken').mockReturnValue('test-write-token');

    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '9999',
        title: 'Token Test',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/token-test.jpg',
        coverSource: 'thegamesdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '9999',
        title: 'Token Test',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/token-test.jpg',
        coverSource: 'igdb',
        platform: 'PlayStation 5',
        platformIgdbId: 167,
        platforms: ['PlayStation 5'],
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );
    repository.updateCover.mockResolvedValue({
      igdbGameId: '9999',
      title: 'Token Test',
      platformIgdbId: 167,
      platform: 'PlayStation 5',
      coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/token-test.jpg',
      coverSource: 'igdb',
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    });

    let capturedHeaders: HeadersInit | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedHeaders = init?.headers;
      return Promise.resolve(new Response('{}', { status: 200 }));
    });

    await service.migratePreferredPlatformCoversToIgdb();

    expect(capturedHeaders).toBeDefined();
    const headersRecord = capturedHeaders as Record<string, string>;
    expect(headersRecord['X-Game-Shelf-Client-Token']).toBe('test-write-token');
  });

  it('skips legacy custom cover migration when already completed', async () => {
    localStorage.setItem(legacyCustomCoverMigrationStorageKey, '1');

    await service.migrateLegacyPickerCoversToCustomCovers();

    expect(repository.listAll).not.toHaveBeenCalled();
  });

  it('marks legacy custom cover migration complete when no identifiable candidates exist', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '1',
        title: 'Normal IGDB Cover',
        platformIgdbId: 130,
        platform: 'Nintendo Switch',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/normal.jpg',
        coverSource: 'igdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);

    await service.migrateLegacyPickerCoversToCustomCovers();

    expect(repository.setGameCustomCover).not.toHaveBeenCalled();
    expect(localStorage.getItem(legacyCustomCoverMigrationStorageKey)).toBe('1');
  });

  it('promotes identifiable legacy picker cover urls to custom covers', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '4512',
        title: 'Example',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
        coverSource: 'igdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
      {
        igdbGameId: '9999',
        title: 'Skip Existing Custom',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/skip.jpg',
        coverSource: 'igdb',
        customCoverUrl: 'https://images.example.com/custom.jpg',
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    repository.promoteLegacyCoverToCustomCover.mockResolvedValue({
      igdbGameId: '4512',
      title: 'Example',
      platformIgdbId: 167,
      platform: 'PlayStation 5',
      coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
      coverSource: 'igdb',
      customCoverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    });

    await service.migrateLegacyPickerCoversToCustomCovers();

    expect(repository.promoteLegacyCoverToCustomCover).toHaveBeenCalledTimes(1);
    expect(repository.promoteLegacyCoverToCustomCover).toHaveBeenCalledWith(
      '4512',
      167,
      'https://cdn.thegamesdb.net/images/original/box/front/example.jpg',
      'thegamesdb'
    );
    expect(repository.updateCover).not.toHaveBeenCalled();
    expect(repository.setGameCustomCover).not.toHaveBeenCalled();
    expect(localStorage.getItem(legacyCustomCoverMigrationStorageKey)).toBe('1');
  });

  it('continues legacy custom cover migration when one row fails', async () => {
    repository.listAll.mockResolvedValue([
      {
        igdbGameId: '4512',
        title: 'Broken',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/broken.jpg',
        coverSource: 'igdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
      {
        igdbGameId: '4513',
        title: 'Healthy',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/healthy.jpg',
        coverSource: 'igdb',
        customCoverUrl: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      } as GameEntry,
    ]);
    repository.promoteLegacyCoverToCustomCover
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValueOnce({
        igdbGameId: '4513',
        title: 'Healthy',
        platformIgdbId: 167,
        platform: 'PlayStation 5',
        coverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/healthy.jpg',
        coverSource: 'igdb',
        customCoverUrl: 'https://cdn.thegamesdb.net/images/original/box/front/healthy.jpg',
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      });

    await service.migrateLegacyPickerCoversToCustomCovers();

    expect(repository.promoteLegacyCoverToCustomCover).toHaveBeenCalledTimes(2);
    expect(repository.updateCover).not.toHaveBeenCalled();
    expect(repository.setGameCustomCover).not.toHaveBeenCalled();
    expect(localStorage.getItem(legacyCustomCoverMigrationStorageKey)).toBe('1');
  });

  it('uses the direct Metacritic fallback helper when review lookup is unavailable', async () => {
    (searchApi as Partial<GameSearchApi>).lookupReviewScore = undefined;
    searchApi.lookupMetacriticScore.mockReturnValue(
      of({
        metacriticScore: 91,
        metacriticUrl: 'https://www.metacritic.com/game/example/',
      })
    );

    const result = await (
      service as unknown as {
        lookupReviewScoreForCatalog: (
          title: string,
          releaseYear: number | null,
          platform: string | null,
          platformIgdbId: number | null
        ) => Promise<Record<string, unknown> | null>;
      }
    ).lookupReviewScoreForCatalog('Example', 2001, 'GameCube', 21);

    expect(searchApi.lookupMetacriticScore).toHaveBeenCalledWith('Example', 2001, 'GameCube', 21);
    expect(result).toEqual({
      metacriticScore: 91,
      metacriticUrl: 'https://www.metacritic.com/game/example/',
      reviewScore: 91,
      reviewUrl: 'https://www.metacritic.com/game/example/',
      reviewSource: 'metacritic',
      mobyScore: null,
      mobygamesGameId: null,
    });
  });

  it('continues legacy cover migration when localStorage reads fail', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    repository.listAll.mockResolvedValue([]);

    await service.migrateLegacyPickerCoversToCustomCovers();

    expect(repository.listAll).toHaveBeenCalledOnce();
    getItemSpy.mockRestore();
  });

  it('delegates search platform list retrieval', async () => {
    const platformOrderService = TestBed.inject(PlatformOrderService);
    platformOrderService.setOrder(['Nintendo Switch', 'PC (Microsoft Windows)']);
    searchApi.listPlatforms.mockReturnValue(
      of([
        { id: 6, name: 'PC (Microsoft Windows)' },
        { id: 130, name: 'Nintendo Switch' },
      ])
    );

    const result = await firstValueFrom(service.listSearchPlatforms());

    expect(searchApi.listPlatforms).toHaveBeenCalled();
    expect(result).toEqual([
      { id: 130, name: 'Nintendo Switch' },
      { id: 6, name: 'PC (Microsoft Windows)' },
    ]);
  });

  it('delegates HLTB candidate search and short-circuits short titles', async () => {
    searchApi.lookupCompletionTimeCandidates.mockReturnValue(
      of([
        {
          title: 'Super Metroid',
          releaseYear: 1994,
          platform: 'SNES',
          hltbMainHours: 7.5,
          hltbMainExtraHours: 10,
          hltbCompletionistHours: 13,
        },
      ])
    );

    const results = await firstValueFrom(
      service.searchHltbCandidates('Super Metroid', 1994, 'SNES')
    );
    const empty = await firstValueFrom(service.searchHltbCandidates('x', 1994, 'SNES'));

    expect(searchApi.lookupCompletionTimeCandidates).toHaveBeenCalledWith(
      'Super Metroid',
      1994,
      'SNES'
    );
    expect(results).toHaveLength(1);
    expect(empty).toEqual([]);
  });

  it('refreshes game metadata by IGDB id and keeps list placement', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Title',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb' as const,
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
      listType: 'wishlist' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const refreshedCatalog: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Updated Title',
      coverUrl: 'https://example.com/updated.jpg',
      coverSource: 'igdb' as const,
      developers: [],
      franchises: [],
      genres: [],
      publishers: [],
      platforms: ['Nintendo Switch', 'PC'],
      platform: null,
      platformIgdbId: null,
      releaseDate: '2026-01-02T00:00:00.000Z',
      releaseYear: 2026,
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      title: refreshedCatalog.title,
      coverUrl: existingEntry.coverUrl,
      coverSource: existingEntry.coverSource,
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: refreshedCatalog.releaseDate,
      releaseYear: refreshedCatalog.releaseYear,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.getGameById.mockReturnValue(of(refreshedCatalog));
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameMetadata('123', 130);

    expect(searchApi.getGameById).toHaveBeenCalledWith('123');
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        igdbGameId: '123',
        title: 'Updated Title',
        coverUrl: 'https://example.com/current-cover.jpg',
        coverSource: 'thegamesdb',
        platform: 'Nintendo Switch',
        platformIgdbId: 130,
      }),
      'wishlist'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('refreshes game completion times using HLTB lookup values', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Zack & Wiki',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Wii',
      platformIgdbId: 5,
      releaseDate: '2007-10-16T00:00:00.000Z',
      releaseYear: 2007,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      hltbMainHours: 14,
      hltbMainExtraHours: 18,
      hltbCompletionistHours: 24,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 14,
        hltbMainExtraHours: 18,
        hltbCompletionistHours: 24,
        fetchedAt: '2026-11-01T10:00:00.000Z',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameCompletionTimes('123', 5);

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: null,
      preferredUrl: null,
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        igdbGameId: '123',
        title: 'Zack & Wiki',
        coverUrl: 'https://example.com/current-cover.jpg',
        coverSource: 'thegamesdb',
        hltbMainHours: 14,
        hltbMainExtraHours: 18,
        hltbCompletionistHours: 24,
        hltbFetchedAt: '2026-11-01T10:00:00.000Z',
        platform: 'Wii',
        platformIgdbId: 5,
      }),
      'collection'
    );
    // The review's date is left to the repository to keep.
    expect(repository.upsertFromCatalog.mock.calls[0]?.[0]).not.toHaveProperty('reviewFetchedAt');
    expect(result).toEqual(updatedEntry);
  });

  it('dates HLTB times read now when the lookup response carries no fetchedAt', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Zack & Wiki',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Wii',
      platformIgdbId: 5,
      releaseDate: null,
      releaseYear: 2007,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({ hltbMainHours: 14, hltbMainExtraHours: null, hltbCompletionistHours: null })
    );
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);

    const before = Date.now();
    await service.refreshGameCompletionTimes('123', 5);

    const catalog = repository.upsertFromCatalog.mock.calls[0]?.[0] as GameCatalogResult;
    expect(Date.parse(String(catalog.hltbFetchedAt))).toBeGreaterThanOrEqual(before);
  });

  it('refreshGameCompletionTimes prefers persisted HLTB match query fields when present', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: null,
      hltbMatchQueryTitle: 'Zack & Wiki',
      hltbMatchQueryReleaseYear: 2007,
      hltbMatchQueryPlatform: 'Wii',
      hltbMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      hltbMainHours: 14,
      hltbMainExtraHours: 18,
      hltbCompletionistHours: 24,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 14,
        hltbMainExtraHours: 18,
        hltbCompletionistHours: 24,
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameCompletionTimes('123', 167);

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: null,
      preferredUrl: null,
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMatchQueryTitle: 'Zack & Wiki',
        hltbMatchQueryReleaseYear: 2007,
        hltbMatchQueryPlatform: 'Wii',
        hltbMatchLocked: true,
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('refreshGameCompletionTimes reuses persisted HLTB identity when the match is locked', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: null,
      hltbMatchGameId: 7002,
      hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      hltbMatchQueryTitle: 'Zack & Wiki',
      hltbMatchQueryReleaseYear: 2007,
      hltbMatchQueryPlatform: 'Wii',
      hltbMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 14,
        hltbMainExtraHours: 18,
        hltbCompletionistHours: 24,
        hltbGameId: 7002,
        hltbUrl: 'https://howlongtobeat.com/game/7002',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      hltbMainHours: 14,
      hltbMainExtraHours: 18,
      hltbCompletionistHours: 24,
    });

    await service.refreshGameCompletionTimes('123', 167);

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: 7002,
      preferredUrl: 'https://howlongtobeat.com/game/7002',
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMatchGameId: 7002,
        hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
        hltbMatchLocked: true,
      }),
      'collection'
    );
  });

  it('refreshes game completion times using override query values', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Wii',
      platformIgdbId: 5,
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      hltbMainHours: 21,
      hltbMainExtraHours: 35,
      hltbCompletionistHours: 48,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 21,
        hltbMainExtraHours: 35,
        hltbCompletionistHours: 48,
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameCompletionTimesWithQuery('123', 5, {
      title: 'Zack & Wiki',
      releaseYear: 2007,
      platform: 'Wii',
    });

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: null,
      preferredUrl: null,
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMatchQueryTitle: 'Zack & Wiki',
        hltbMatchQueryReleaseYear: 2007,
        hltbMatchQueryPlatform: 'Wii',
        hltbMatchLocked: true,
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('passes preferred HLTB identity through manual completion time refresh queries', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Wii',
      platformIgdbId: 5,
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(
      of({
        hltbMainHours: 21,
        hltbMainExtraHours: 35,
        hltbCompletionistHours: 48,
        hltbGameId: 7002,
        hltbUrl: 'https://howlongtobeat.com/game/7002',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      hltbMainHours: 21,
      hltbMainExtraHours: 35,
      hltbCompletionistHours: 48,
    });

    await service.refreshGameCompletionTimesWithQuery('123', 5, {
      title: 'Zack & Wiki',
      releaseYear: 2007,
      platform: 'Wii',
      preferredGameId: 7002,
      preferredUrl: 'https://howlongtobeat.com/game/7002',
    });

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: 7002,
      preferredUrl: 'https://howlongtobeat.com/game/7002',
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMatchGameId: 7002,
        hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
        hltbMatchLocked: true,
      }),
      'collection'
    );
  });

  it('reuses only the locked HLTB url when the stored game id is invalid', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: null,
      hltbMatchGameId: 0,
      hltbMatchUrl: '  https://howlongtobeat.com/game/7002  ',
      hltbMatchQueryTitle: 'Zack & Wiki',
      hltbMatchQueryReleaseYear: 2007,
      hltbMatchQueryPlatform: 'Wii',
      hltbMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);

    await service.refreshGameCompletionTimes('123', 167);

    expect(searchApi.lookupCompletionTimes).toHaveBeenCalledWith('Zack & Wiki', 2007, 'Wii', {
      preferredGameId: null,
      preferredUrl: 'https://howlongtobeat.com/game/7002',
    });
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMatchGameId: null,
        hltbMatchUrl: 'https://howlongtobeat.com/game/7002',
      }),
      'collection'
    );
  });

  it('clears HLTB fields when completion times lookup returns no result', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Zack & Wiki',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      hltbMainHours: 14,
      hltbMainExtraHours: 18,
      hltbCompletionistHours: 24,
      platform: 'Wii',
      platformIgdbId: 5,
      releaseDate: '2007-10-16T00:00:00.000Z',
      releaseYear: 2007,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      hltbMainHours: null,
      hltbMainExtraHours: null,
      hltbCompletionistHours: null,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    await service.refreshGameCompletionTimes('123', 5);

    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
        hltbFetchedAt: null,
      }),
      'collection'
    );
  });

  it('refreshes game Metacritic score using lookup values', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Zack & Wiki',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Wii',
      platformIgdbId: 5,
      reviewMatchMobygamesGameId: 777,
      releaseDate: '2007-10-16T00:00:00.000Z',
      releaseYear: 2007,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      metacriticScore: 87,
      metacriticUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
        reviewSource: 'metacritic',
        fetchedAt: '2026-10-30T08:00:00.000Z',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameMetacriticScore('123', 5);

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Zack & Wiki',
      2007,
      'Wii',
      5,
      777,
      null
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        metacriticScore: 87,
        metacriticUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
        reviewFetchedAt: '2026-10-30T08:00:00.000Z',
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('refreshGameReviewScore prefers persisted review match query fields when present', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      reviewMatchQueryTitle: 'Zack & Wiki',
      reviewMatchQueryReleaseYear: 2007,
      reviewMatchQueryPlatform: 'Wii',
      reviewMatchPlatformIgdbId: 5,
      reviewMatchMobygamesGameId: 777,
      reviewMatchLocked: true,
      reviewUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
      metacriticUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      metacriticScore: 87,
      metacriticUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
        reviewSource: 'metacritic',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameReviewScore('123', 167);

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Zack & Wiki',
      2007,
      'Wii',
      5,
      777,
      'https://www.metacritic.com/game/zack-and-wiki/'
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewMatchQueryTitle: 'Zack & Wiki',
        reviewMatchQueryReleaseYear: 2007,
        reviewMatchQueryPlatform: 'Wii',
        reviewMatchPlatformIgdbId: 5,
        reviewMatchMobygamesGameId: 777,
        reviewMatchLocked: true,
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('refreshes game Metacritic score using override query values', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Name',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Wii',
      platformIgdbId: 5,
      reviewMatchMobygamesGameId: 777,
      mobygamesGameId: 222,
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      metacriticScore: 90,
      metacriticUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 90,
        reviewUrl: 'https://www.metacritic.com/game/zack-and-wiki/',
        reviewSource: 'metacritic',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameMetacriticScoreWithQuery('123', 5, {
      title: 'Zack & Wiki',
      releaseYear: 2007,
      platform: 'Wii',
    });

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Zack & Wiki',
      2007,
      'Wii',
      5,
      777,
      null
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewMatchQueryTitle: 'Zack & Wiki',
        reviewMatchQueryReleaseYear: 2007,
        reviewMatchQueryPlatform: 'Wii',
        reviewMatchPlatformIgdbId: 5,
        reviewMatchMobygamesGameId: 777,
        reviewMatchLocked: true,
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('falls back to lookupMetacriticScore and forwards preferred review urls when lookupReviewScore is unavailable', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Night In The Woods',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const updatedEntry: GameEntry = {
      ...existingEntry,
      reviewScore: 87,
      reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      reviewSource: 'metacritic',
      metacriticScore: 87,
      metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
    };

    repository.exists.mockResolvedValue(existingEntry);
    (searchApi as Partial<GameSearchApi>).lookupReviewScore = undefined;
    searchApi.lookupMetacriticScore.mockReturnValue(
      of({
        metacriticScore: 87,
        metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);

    const result = await service.refreshGameReviewScoreWithQuery('123', 167, {
      title: 'Night In The Woods',
      releaseYear: 2017,
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      preferredUrl: '  https://www.metacritic.com/game/night-in-the-woods-alt/  ',
    });

    expect(searchApi.lookupMetacriticScore).toHaveBeenCalledWith(
      'Night In The Woods',
      2017,
      'PlayStation 5',
      167,
      'https://www.metacritic.com/game/night-in-the-woods-alt/'
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
        reviewSource: 'metacritic',
        reviewMatchLocked: true,
      }),
      'collection'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('reuses the persisted preferred review url when the review match is locked', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Night In The Woods',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      reviewMatchQueryTitle: ' Night In The Woods ',
      reviewMatchQueryReleaseYear: 2017,
      reviewMatchQueryPlatform: ' PlayStation 5 ',
      reviewMatchPlatformIgdbId: 167,
      reviewMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
        reviewSource: 'metacritic',
        mobyScore: null,
        mobygamesGameId: null,
        metacriticScore: 87,
        metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      reviewScore: 87,
      reviewSource: 'metacritic',
    });

    await service.refreshGameReviewScore('123', 167);

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Night In The Woods',
      2017,
      'PlayStation 5',
      167,
      null,
      'https://www.metacritic.com/game/night-in-the-woods-alt/'
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewMatchLocked: true,
        reviewMatchQueryTitle: 'Night In The Woods',
        reviewMatchQueryPlatform: 'PlayStation 5',
      }),
      'collection'
    );
  });

  it('reuses persisted metacriticUrl as the preferred review url when reviewUrl is missing and the match is locked', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Night In The Woods',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      reviewUrl: null,
      metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      reviewMatchQueryTitle: ' Night In The Woods ',
      reviewMatchQueryReleaseYear: 2017,
      reviewMatchQueryPlatform: ' PlayStation 5 ',
      reviewMatchPlatformIgdbId: 167,
      reviewMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
        reviewSource: 'metacritic',
        mobyScore: null,
        mobygamesGameId: null,
        metacriticScore: 87,
        metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      reviewScore: 87,
      reviewSource: 'metacritic',
    });

    await service.refreshGameReviewScore('123', 167);

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Night In The Woods',
      2017,
      'PlayStation 5',
      167,
      null,
      'https://www.metacritic.com/game/night-in-the-woods-alt/'
    );
  });

  it('does not forward a preferred review url when a locked match has no persisted review identity', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Night In The Woods',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      reviewUrl: null,
      metacriticUrl: null,
      reviewMatchQueryTitle: ' Night In The Woods ',
      reviewMatchQueryReleaseYear: 2017,
      reviewMatchQueryPlatform: ' PlayStation 5 ',
      reviewMatchPlatformIgdbId: 167,
      reviewMatchLocked: true,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.lookupReviewScore.mockReturnValue(
      of({
        reviewScore: 87,
        reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
        reviewSource: 'metacritic',
        mobyScore: null,
        mobygamesGameId: null,
        metacriticScore: 87,
        metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      })
    );
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      reviewScore: 87,
      reviewSource: 'metacritic',
    });

    await service.refreshGameReviewScore('123', 167);

    expect(searchApi.lookupReviewScore).toHaveBeenCalledWith(
      'Night In The Woods',
      2017,
      'PlayStation 5',
      167,
      null,
      null
    );
  });

  it('maps a null Metacritic fallback lookup result to a no-match refresh result', async () => {
    const existingEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Night In The Woods',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    (searchApi as Partial<GameSearchApi>).lookupReviewScore = undefined;
    searchApi.lookupMetacriticScore.mockReturnValue(of(null));
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);

    const result = await service.refreshGameReviewScoreWithQuery('123', 167, {
      title: 'Night In The Woods',
      releaseYear: 2017,
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      preferredUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
    });

    expect(searchApi.lookupMetacriticScore).toHaveBeenCalledWith(
      'Night In The Woods',
      2017,
      'PlayStation 5',
      167,
      'https://www.metacritic.com/game/night-in-the-woods-alt/'
    );
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        reviewScore: null,
        reviewUrl: null,
        reviewSource: null,
      }),
      'collection'
    );
    expect(result).toEqual(existingEntry);
  });

  it('returns empty metacritic candidates for short queries and trims valid queries', async () => {
    await expect(firstValueFrom(service.searchMetacriticCandidates('x'))).resolves.toEqual([]);
    expect(searchApi.lookupReviewCandidates).not.toHaveBeenCalled();

    searchApi.lookupReviewCandidates.mockReturnValue(of([]));
    await firstValueFrom(service.searchMetacriticCandidates('  Okami  ', 2006, 'Wii', 19));
    expect(searchApi.lookupReviewCandidates).toHaveBeenCalledWith('Okami', 2006, 'Wii', 19);
  });

  it('throws for metacritic refresh when target game no longer exists', async () => {
    repository.exists.mockResolvedValue(undefined);

    await expect(service.refreshGameMetacriticScore('123', 5)).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(
      service.refreshGameMetacriticScoreWithQuery('123', 5, { title: 'Any' })
    ).rejects.toThrow('Game entry no longer exists.');
  });

  it('refreshes unified pricing using Steam lookup for Windows wishlist games', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '960',
      title: 'GTA IV',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PC',
      platformIgdbId: 6,
      steamAppId: 204100,
      releaseDate: null,
      releaseYear: 2008,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const updatedEntry: GameEntry = {
      ...existingEntry,
      priceSource: 'steam_store',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
      priceRegularAmount: 39.99,
      priceDiscountPercent: 50,
      priceIsFree: false,
      priceUrl: 'https://store.steampowered.com/app/204100',
      priceFetchedAt: '2026-03-10T11:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);
    const lookupSteamPrice = vi.fn(() =>
      of({
        status: 'ok',
        bestPrice: {
          amount: 19.99,
          currency: 'CHF',
          initialAmount: 39.99,
          discountPercent: 50,
          isFree: false,
          url: 'https://store.steampowered.com/app/204100',
        },
      })
    );
    (
      searchApi as unknown as {
        lookupSteamPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupSteamPrice = lookupSteamPrice;

    const result = await service.refreshGamePricing('960', 6);

    expect(lookupSteamPrice).toHaveBeenCalledWith('960', 6);
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        priceSource: 'steam_store',
        priceAmount: 19.99,
        priceCurrency: 'CHF',
        priceRegularAmount: 39.99,
        priceDiscountPercent: 50,
        priceIsFree: false,
      }),
      'wishlist'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('clears unified pricing for unsupported platforms when refreshed on wishlist', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '77',
      title: 'Unsupported Platform',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Sega Saturn',
      platformIgdbId: 32,
      priceSource: 'steam_store',
      priceAmount: 5,
      priceCurrency: 'CHF',
      releaseDate: null,
      releaseYear: 1995,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue({
      ...existingEntry,
      priceSource: null,
      priceAmount: null,
      priceCurrency: null,
      priceRegularAmount: null,
      priceDiscountPercent: null,
      priceIsFree: null,
      priceUrl: null,
    });

    await service.refreshGamePricing('77', 32);

    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        priceSource: null,
        priceAmount: null,
        priceCurrency: null,
      }),
      'wishlist'
    );
  });

  it('prices PS4 and PS5 games from the PlayStation Store, passing a picked product URL', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '200',
      title: 'Astro Bot',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2024,
      listType: 'wishlist',
      psPricesMatchLocked: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const productUrl =
      'https://store.playstation.com/de-ch/product/EP9000-PPSA21567_00-0000000000000000';
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);
    searchApi.lookupPlayStationStorePrice.mockReturnValue(
      of({
        status: 'ok',
        bestPrice: {
          title: 'ASTRO BOT',
          amount: 49.62,
          currency: 'CHF',
          regularAmount: 69.9,
          discountPercent: 29,
          isFree: false,
          url: productUrl,
        },
      })
    );

    await service.refreshGamePricingWithQuery('200', 167, {
      title: 'Astro Bot',
      preferredUrl: productUrl,
    });

    expect(searchApi.lookupPlayStationStorePrice).toHaveBeenCalledWith('200', 167, {
      title: 'Astro Bot',
      productId: productUrl,
    });
    expect(searchApi.lookupNintendoEshopPrice).not.toHaveBeenCalled();
    const catalog = repository.upsertFromCatalog.mock.calls[0][0] as GameCatalogResult;
    expect(catalog.priceSource).toBe('playstation_store');
    expect(catalog.priceAmount).toBe(49.62);
    expect(catalog.priceDiscountPercent).toBe(29);
    // The server keeps the PlayStation Store lock; the psprices lock isn't set for a PS game.
    expect(catalog.psPricesMatchLocked).toBeNull();
  });

  it('drops a price from another source for a PS game the PlayStation Store has no price for', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '201',
      title: 'Obscure Game',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PlayStation 4',
      platformIgdbId: 48,
      releaseDate: null,
      releaseYear: 2015,
      listType: 'wishlist',
      priceSource: 'steam_store',
      priceAmount: 9.9,
      priceCurrency: 'CHF',
      priceUrl: 'https://store.steampowered.com/app/1/',
      priceFetchedAt: '2026-11-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);
    searchApi.lookupPlayStationStorePrice.mockReturnValue(of({ status: 'unavailable' }));

    await service.refreshGamePricing('201', 48);

    const catalog = repository.upsertFromCatalog.mock.calls[0][0] as GameCatalogResult;
    expect(catalog.priceSource).toBeNull();
    expect(catalog.priceAmount).toBeNull();
    expect(catalog.priceUrl).toBeNull();
  });

  it('keeps a PlayStation Store price when the store is briefly unavailable', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '202',
      title: 'Astro Bot',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2024,
      listType: 'wishlist',
      priceSource: 'playstation_store',
      priceAmount: 49.62,
      priceCurrency: 'CHF',
      priceFetchedAt: '2026-11-09T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);
    searchApi.lookupPlayStationStorePrice.mockReturnValue(of({ status: 'unavailable' }));

    await service.refreshGamePricing('202', 167);

    const catalog = repository.upsertFromCatalog.mock.calls[0][0] as GameCatalogResult;
    expect(catalog.priceSource).toBe('playstation_store');
    expect(catalog.priceAmount).toBe(49.62);
  });

  it('searches PlayStation Store candidates for PS games and marks the best one', async () => {
    searchApi.lookupPlayStationStoreCandidates.mockReturnValue(
      of({
        status: 'ok',
        bestPrice: { title: 'Hades II', url: 'https://store.playstation.com/de-ch/product/B' },
        candidates: [
          {
            title: 'Hades',
            amount: 24.9,
            currency: 'CHF',
            isFree: false,
            url: 'https://store.playstation.com/de-ch/product/A',
            score: 66.67,
          },
          {
            title: 'Hades II',
            amount: 29.9,
            currency: 'CHF',
            isFree: false,
            url: 'https://store.playstation.com/de-ch/product/B',
            score: 100,
          },
        ],
      })
    );

    const candidates = await firstValueFrom(service.searchPricingCandidates('300', 48, 'Hades II'));

    expect(searchApi.lookupPlayStationStoreCandidates).toHaveBeenCalledWith('300', 48, 'Hades II');
    expect(searchApi.lookupNintendoEshopCandidates).not.toHaveBeenCalled();
    expect(
      candidates.map((candidate) => [candidate.title, candidate.source, candidate.isRecommended])
    ).toEqual([
      ['Hades', 'playstation_store', false],
      ['Hades II', 'playstation_store', true],
    ]);
  });

  it('passes a picked eShop link as the nsuid through manual pricing refresh queries', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '10148',
      title: 'Night In The Woods',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: 2017,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const updatedEntry: GameEntry = {
      ...existingEntry,
      priceSource: 'nintendo_eshop',
      priceAmount: 19.9,
      priceCurrency: 'CHF',
      priceRegularAmount: null,
      priceDiscountPercent: null,
      priceIsFree: false,
      priceUrl: 'https://ec.nintendo.com/CH/de/titles/70010000012345',
    };

    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);
    searchApi.lookupNintendoEshopPrice.mockReturnValue(
      of({
        status: 'ok',
        bestPrice: {
          amount: 19.9,
          currency: 'CHF',
          isFree: false,
          url: 'https://ec.nintendo.com/CH/de/titles/70010000012345',
        },
      })
    );

    const result = await service.refreshGamePricingWithQuery('10148', 130, {
      title: 'Night In The Woods',
      preferredUrl: 'https://ec.nintendo.com/CH/de/titles/70010000012345',
    });

    expect(searchApi.lookupNintendoEshopPrice).toHaveBeenCalledWith('10148', 130, {
      title: 'Night In The Woods',
      nsuid: 'https://ec.nintendo.com/CH/de/titles/70010000012345',
    });
    expect(result).toEqual(updatedEntry);
  });

  it('passes a picked eShop link through manual pricing refresh queries without a title override', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '10148',
      title: 'Night In The Woods',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: 2017,
      psPricesMatchLocked: null,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const updatedEntry: GameEntry = {
      ...existingEntry,
      psPricesMatchLocked: true,
    };

    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(updatedEntry);
    searchApi.lookupNintendoEshopPrice.mockReturnValue(
      of({
        status: 'unavailable',
        bestPrice: null,
      })
    );

    await service.refreshGamePricingWithQuery('10148', 130, {
      preferredUrl: '  https://ec.nintendo.com/CH/de/titles/70010000012345  ',
    });

    expect(searchApi.lookupNintendoEshopPrice).toHaveBeenCalledWith('10148', 130, {
      title: null,
      nsuid: 'https://ec.nintendo.com/CH/de/titles/70010000012345',
    });
    // The eShop match lock is kept by the server; the client leaves the legacy psprices lock alone.
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        psPricesMatchLocked: null,
      }),
      'wishlist'
    );
  });

  it('passes a null nsuid through title-only manual pricing refresh queries', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '10148',
      title: 'Night In The Woods',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: 2017,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);
    searchApi.lookupNintendoEshopPrice.mockReturnValue(
      of({
        status: 'unavailable',
        bestPrice: null,
      })
    );

    await service.refreshGamePricingWithQuery('10148', 130, {
      title: '  Night In The Woods  ',
    });

    expect(searchApi.lookupNintendoEshopPrice).toHaveBeenCalledWith('10148', 130, {
      title: 'Night In The Woods',
      nsuid: null,
    });
  });

  it('returns the existing game unchanged when manual pricing refresh runs outside wishlist', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '10148',
      title: 'Night In The Woods',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      releaseDate: null,
      releaseYear: 2017,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(existingEntry);

    const result = await service.refreshGamePricingWithQuery('10148', 167, {
      preferredUrl: 'https://psprices.com/region-ch/game/5825037/night-in-the-woods',
    });

    expect(searchApi.lookupNintendoEshopPrice).not.toHaveBeenCalled();
    expect(repository.upsertFromCatalog).not.toHaveBeenCalled();
    expect(result).toEqual(existingEntry);
  });

  it('preserves existing unified pricing when supported lookup returns unavailable on wishlist', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '960',
      title: 'GTA IV',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PC',
      platformIgdbId: 6,
      steamAppId: 204100,
      priceSource: 'steam_store',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
      priceRegularAmount: 39.99,
      priceDiscountPercent: 50,
      priceIsFree: false,
      priceUrl: 'https://store.steampowered.com/app/204100',
      priceFetchedAt: '2026-03-10T11:00:00.000Z',
      releaseDate: null,
      releaseYear: 2008,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    repository.upsertFromCatalog.mockResolvedValue(existingEntry);
    const lookupSteamPrice = vi.fn(() =>
      of({
        status: 'unavailable',
        bestPrice: null,
      })
    );
    (
      searchApi as unknown as {
        lookupSteamPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupSteamPrice = lookupSteamPrice;

    await service.refreshGamePricing('960', 6);

    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        priceSource: 'steam_store',
        priceAmount: 19.99,
        priceCurrency: 'CHF',
        priceRegularAmount: 39.99,
        priceDiscountPercent: 50,
        priceIsFree: false,
      }),
      'wishlist'
    );
  });

  it('skips pricing refresh for non-wishlist games', async () => {
    const existingEntry: GameEntry = {
      igdbGameId: '960',
      title: 'GTA IV',
      coverUrl: null,
      coverSource: 'none',
      platform: 'PC',
      platformIgdbId: 6,
      steamAppId: 204100,
      priceSource: 'steam_store',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
      releaseDate: null,
      releaseYear: 2008,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    repository.exists.mockResolvedValue(existingEntry);
    const lookupSteamPrice = vi.fn();
    (
      searchApi as unknown as {
        lookupSteamPrice: ReturnType<typeof vi.fn>;
      }
    ).lookupSteamPrice = lookupSteamPrice;

    const result = await service.refreshGamePricing('960', 6);

    expect(result).toEqual(existingEntry);
    expect(lookupSteamPrice).not.toHaveBeenCalled();
    expect(repository.upsertFromCatalog).not.toHaveBeenCalled();
  });

  it('covers pricing candidate search guards and candidate normalization branches', async () => {
    await expect(firstValueFrom(service.searchPricingCandidates('100', 130, 'x'))).resolves.toEqual(
      []
    );
    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 29, 'Valid Title'))
    ).resolves.toEqual([]);

    const originalSteamLookup = searchApi.lookupSteamPrice;
    (searchApi as unknown as { lookupSteamPrice?: unknown }).lookupSteamPrice = undefined;
    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 6, 'Valid Title'))
    ).resolves.toEqual([]);
    searchApi.lookupSteamPrice = originalSteamLookup;

    searchApi.lookupSteamPrice.mockReturnValueOnce(
      of({
        status: 'ok',
        bestPrice: {
          amount: 19.99,
          currency: 'usd',
          initialAmount: 39.99,
          discountPercent: 50.127,
          isFree: false,
          url: 'https://store.steampowered.com/app/620/portal_2/',
        },
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 6, '  Portal 2  '))
    ).resolves.toEqual([
      {
        title: 'Portal 2',
        amount: 19.99,
        currency: 'USD',
        regularAmount: 39.99,
        discountPercent: 50.13,
        isFree: false,
        url: 'https://store.steampowered.com/app/620/portal_2/',
        score: null,
        source: 'steam_store',
        isRecommended: true,
      },
    ]);
    expect(searchApi.lookupSteamPrice).toHaveBeenCalledWith('100', 6);

    const originalLookup = searchApi.lookupNintendoEshopCandidates;
    (
      searchApi as unknown as {
        lookupNintendoEshopCandidates?: unknown;
      }
    ).lookupNintendoEshopCandidates = undefined;
    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, 'Valid Title'))
    ).resolves.toEqual([]);
    searchApi.lookupNintendoEshopCandidates = originalLookup;

    searchApi.lookupNintendoEshopCandidates.mockReturnValueOnce(
      of({
        bestPrice: {
          title: 'Candidate A',
          url: '//psprices.com/region-ch/game/123',
        },
        candidates: [
          {
            title: '  Candidate A  ',
            amount: 39.9,
            currency: 'chf',
            regularAmount: 79.9,
            discountPercent: 50.127,
            isFree: false,
            url: '//psprices.com/region-ch/game/123',
            score: 88.888,
            imageUrl: '//cdn.psprices.com/candidate-a.jpg',
          },
          {
            title: '   ',
            amount: 10,
          },
          {
            title: 'Candidate B',
            amount: 'invalid',
            currency: 'bad',
            regularAmount: -1,
            discountPercent: 999,
            isFree: 'true',
            url: 'notaurl',
            score: Number.NaN,
          },
        ],
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, '  Valid Title  '))
    ).resolves.toEqual([
      {
        title: 'Candidate A',
        amount: 39.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 50.13,
        isFree: false,
        url: 'https://psprices.com/region-ch/game/123',
        score: 88.89,
        source: 'nintendo_eshop',
        isRecommended: true,
        imageUrl: 'https://cdn.psprices.com/candidate-a.jpg',
      },
      {
        title: 'Candidate B',
        amount: null,
        currency: 'BAD',
        regularAmount: null,
        discountPercent: null,
        isFree: null,
        url: null,
        score: null,
        source: 'nintendo_eshop',
        isRecommended: false,
      },
    ]);
    expect(searchApi.lookupNintendoEshopCandidates).toHaveBeenCalledWith('100', 130, 'Valid Title');
  });

  it('marks recommended pricing candidate by title fallback when bestPrice url is unavailable', async () => {
    searchApi.lookupNintendoEshopCandidates.mockReturnValueOnce(
      of({
        bestPrice: {
          title: 'Candidate B',
          url: null,
        },
        candidates: [
          {
            title: 'Candidate A',
            amount: 39.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 50,
            isFree: false,
            url: 'https://psprices.com/region-ch/game/123',
            score: 88,
          },
          {
            title: '  Candidate B  ',
            amount: 49.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 37.5,
            isFree: false,
            url: null,
            score: 95,
          },
        ],
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, 'Valid Title'))
    ).resolves.toEqual([
      {
        title: 'Candidate A',
        amount: 39.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 50,
        isFree: false,
        url: 'https://psprices.com/region-ch/game/123',
        score: 88,
        source: 'nintendo_eshop',
        isRecommended: false,
      },
      {
        title: 'Candidate B',
        amount: 49.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 37.5,
        isFree: false,
        url: null,
        score: 95,
        source: 'nintendo_eshop',
        isRecommended: true,
      },
    ]);
  });

  it('marks only one pricing candidate recommended when bestPrice url is missing and multiple candidate urls normalize to null', async () => {
    searchApi.lookupNintendoEshopCandidates.mockReturnValueOnce(
      of({
        bestPrice: {
          title: 'Candidate B',
          url: null,
        },
        candidates: [
          {
            title: 'Candidate A',
            amount: 39.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 50,
            isFree: false,
            url: null,
            score: 88,
          },
          {
            title: 'Candidate B',
            amount: 49.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 37.5,
            isFree: false,
            url: null,
            score: 95,
          },
          {
            title: 'Candidate C',
            amount: 59.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 25,
            isFree: false,
            url: null,
            score: 90,
          },
        ],
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, 'Valid Title'))
    ).resolves.toEqual([
      {
        title: 'Candidate A',
        amount: 39.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 50,
        isFree: false,
        url: null,
        score: 88,
        source: 'nintendo_eshop',
        isRecommended: false,
      },
      {
        title: 'Candidate B',
        amount: 49.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 37.5,
        isFree: false,
        url: null,
        score: 95,
        source: 'nintendo_eshop',
        isRecommended: true,
      },
      {
        title: 'Candidate C',
        amount: 59.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 25,
        isFree: false,
        url: null,
        score: 90,
        source: 'nintendo_eshop',
        isRecommended: false,
      },
    ]);
  });

  it('returns no pricing candidates when psprices returns an empty candidate list', async () => {
    searchApi.lookupNintendoEshopCandidates.mockReturnValueOnce(
      of({
        bestPrice: {
          title: 'Candidate A',
          url: 'https://psprices.com/region-ch/game/123',
        },
        candidates: [],
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, 'Valid Title'))
    ).resolves.toEqual([]);
  });

  it('falls back to the first pricing candidate when bestPrice does not match any normalized candidate', async () => {
    searchApi.lookupNintendoEshopCandidates.mockReturnValueOnce(
      of({
        bestPrice: {
          title: 'Missing Candidate',
          url: 'https://psprices.com/region-ch/game/999',
        },
        candidates: [
          {
            title: 'Candidate A',
            amount: 39.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 50,
            isFree: false,
            url: 'https://psprices.com/region-ch/game/123',
            score: 88,
          },
          {
            title: 'Candidate B',
            amount: 49.9,
            currency: 'CHF',
            regularAmount: 79.9,
            discountPercent: 37.5,
            isFree: false,
            url: 'https://psprices.com/region-ch/game/456',
            score: 95,
          },
        ],
      })
    );

    await expect(
      firstValueFrom(service.searchPricingCandidates('100', 130, 'Valid Title'))
    ).resolves.toEqual([
      {
        title: 'Candidate A',
        amount: 39.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 50,
        isFree: false,
        url: 'https://psprices.com/region-ch/game/123',
        score: 88,
        source: 'nintendo_eshop',
        isRecommended: true,
      },
      {
        title: 'Candidate B',
        amount: 49.9,
        currency: 'CHF',
        regularAmount: 79.9,
        discountPercent: 37.5,
        isFree: false,
        url: 'https://psprices.com/region-ch/game/456',
        score: 95,
        source: 'nintendo_eshop',
        isRecommended: false,
      },
    ]);
  });

  it('covers unified pricing helper branches for availability and discount detection', () => {
    expect(service.hasUnifiedPriceData({ priceAmount: 0, priceIsFree: null })).toBe(true);
    expect(service.hasUnifiedPriceData({ priceAmount: null, priceIsFree: true })).toBe(true);
    expect(service.hasUnifiedPriceData({ priceAmount: null, priceIsFree: false })).toBe(false);

    expect(
      service.isGameOnDiscount({
        priceAmount: 10,
        priceRegularAmount: 20,
        priceDiscountPercent: null,
        priceIsFree: false,
      })
    ).toBe(true);
    expect(
      service.isGameOnDiscount({
        priceAmount: 10,
        priceRegularAmount: 10,
        priceDiscountPercent: 5,
        priceIsFree: false,
      })
    ).toBe(true);
    expect(
      service.isGameOnDiscount({
        priceAmount: 10,
        priceRegularAmount: 20,
        priceDiscountPercent: 50,
        priceIsFree: true,
      })
    ).toBe(false);
    expect(
      service.isGameOnDiscount({
        priceAmount: null,
        priceRegularAmount: null,
        priceDiscountPercent: 0,
        priceIsFree: false,
      })
    ).toBe(false);
  });

  it('covers unified pricing helper fallback branches for unsupported platforms and missing PSPrices api', async () => {
    await expect(
      (
        service as unknown as {
          lookupUnifiedPrice: (
            igdbGameId: string,
            platformIgdbId: number | null,
            titleOverride?: string | null,
            preferredUrl?: string | null
          ) => Promise<unknown>;
        }
      ).lookupUnifiedPrice('100', 999999, null, 'https://psprices.com/region-ch/game/123')
    ).resolves.toBeNull();

    const originalLookupPsPrices = searchApi.lookupNintendoEshopPrice;
    (searchApi as Partial<GameSearchApi>).lookupNintendoEshopPrice = undefined;

    await expect(
      (
        service as unknown as {
          lookupUnifiedPrice: (
            igdbGameId: string,
            platformIgdbId: number | null,
            titleOverride?: string | null,
            preferredUrl?: string | null
          ) => Promise<unknown>;
        }
      ).lookupUnifiedPrice('100', 130, null, 'https://psprices.com/region-ch/game/123')
    ).resolves.toBeNull();

    (searchApi as Partial<GameSearchApi>).lookupNintendoEshopPrice = originalLookupPsPrices;
  });

  it('returns empty box art results for short queries', async () => {
    const results = await firstValueFrom(service.searchBoxArtByTitle('m'));
    expect(results).toEqual([]);
    expect(searchApi.searchBoxArtByTitle).not.toHaveBeenCalled();
  });

  it('delegates box art title search for valid query', async () => {
    searchApi.searchBoxArtByTitle.mockReturnValue(of(['https://example.com/cover.jpg']));
    const results = await firstValueFrom(service.searchBoxArtByTitle('mario'));
    expect(searchApi.searchBoxArtByTitle).toHaveBeenCalledWith('mario', undefined, undefined);
    expect(results).toEqual(['https://example.com/cover.jpg']);
  });

  it('delegates box art title search with platform for valid query', async () => {
    searchApi.searchBoxArtByTitle.mockReturnValue(of(['https://example.com/cover.jpg']));
    const results = await firstValueFrom(service.searchBoxArtByTitle('mario', 'Nintendo Switch'));
    expect(searchApi.searchBoxArtByTitle).toHaveBeenCalledWith(
      'mario',
      'Nintendo Switch',
      undefined
    );
    expect(results).toEqual(['https://example.com/cover.jpg']);
  });

  it('delegates box art title search with IGDB platform id for valid query', async () => {
    searchApi.searchBoxArtByTitle.mockReturnValue(of(['https://example.com/cover.jpg']));
    const results = await firstValueFrom(
      service.searchBoxArtByTitle('mario', 'Nintendo Switch', 130)
    );
    expect(searchApi.searchBoxArtByTitle).toHaveBeenCalledWith('mario', 'Nintendo Switch', 130);
    expect(results).toEqual(['https://example.com/cover.jpg']);
  });

  it('uses IGDB cover lookup instead of TheGamesDB for Windows platform when game id is provided', async () => {
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '123',
        title: 'Halo',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg',
        coverSource: 'igdb',
        platforms: ['PC (Microsoft Windows)'],
        platform: 'PC (Microsoft Windows)',
        platformIgdbId: 6,
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );

    const results = await firstValueFrom(
      service.searchBoxArtByTitle('halo', 'PC (Microsoft Windows)', 6, '123')
    );

    expect(searchApi.getGameById).toHaveBeenCalledWith('123');
    expect(searchApi.searchBoxArtByTitle).not.toHaveBeenCalled();
    expect(results).toEqual(['https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg']);
  });

  it('returns empty cover results for Windows platform when IGDB lookup fails', async () => {
    searchApi.getGameById.mockReturnValue(throwError(() => new Error('IGDB unavailable')));

    const results = await firstValueFrom(
      service.searchBoxArtByTitle('halo', 'PC (Microsoft Windows)', 6, '123')
    );

    expect(searchApi.getGameById).toHaveBeenCalledWith('123');
    expect(searchApi.searchBoxArtByTitle).not.toHaveBeenCalled();
    expect(results).toEqual([]);
  });

  it('uses IGDB cover lookup for the configured preferred platform ids', async () => {
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '123',
        title: 'Halo',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg',
        coverSource: 'igdb',
        platforms: ['Android'],
        platform: 'Android',
        platformIgdbId: 34,
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );

    const platformIds = [6, 34, 39, 47, 48, 49, 82, 130, 163, 165, 167, 169, 390, 472, 508];

    for (const platformId of platformIds) {
      const results = await firstValueFrom(
        service.searchBoxArtByTitle('halo', 'Any', platformId, '123')
      );
      expect(results).toEqual(['https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg']);
    }

    expect(searchApi.getGameById).toHaveBeenCalledTimes(platformIds.length);
    expect(searchApi.searchBoxArtByTitle).not.toHaveBeenCalled();
  });

  it('uses IGDB cover lookup for preferred platform names when id is unavailable', async () => {
    searchApi.getGameById.mockReturnValue(
      of({
        igdbGameId: '123',
        title: 'Halo',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg',
        coverSource: 'igdb',
        platforms: ['Android'],
        platform: 'Android',
        platformIgdbId: 34,
        releaseDate: null,
        releaseYear: null,
      } as GameCatalogResult)
    );

    const platformNames = [
      'PC (Microsoft Windows)',
      'Android',
      'iOS',
      'Virtual Console',
      'PlayStation 4',
      'Xbox One',
      'Web browser',
      'Nintendo Switch',
      'SteamVR',
      'PlayStation VR',
      'visionOS',
      'PlayStation 5',
      'Xbox Series X|S',
      'PlayStation VR2',
      'Nintendo Switch 2',
    ];

    for (const platformName of platformNames) {
      const results = await firstValueFrom(
        service.searchBoxArtByTitle('halo', platformName, undefined, '123')
      );
      expect(results).toEqual(['https://images.igdb.com/igdb/image/upload/t_cover_big/abc123.jpg']);
    }

    expect(searchApi.getGameById).toHaveBeenCalledTimes(platformNames.length);
    expect(searchApi.searchBoxArtByTitle).not.toHaveBeenCalled();
  });

  it('updates game cover using dedicated repository method', async () => {
    const updatedEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Title',
      coverUrl: 'https://example.com/new-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };

    repository.updateCover.mockResolvedValue(updatedEntry);

    const result = await service.updateGameCover('123', 130, 'https://example.com/new-cover.jpg');

    expect(repository.updateCover).toHaveBeenCalledWith(
      '123',
      130,
      'https://example.com/new-cover.jpg',
      'thegamesdb'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('updates game cover with explicit igdb source when provided', async () => {
    const updatedEntry: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Title',
      coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/new.jpg',
      coverSource: 'igdb',
      platform: 'PC (Microsoft Windows)',
      platformIgdbId: 6,
      releaseDate: null,
      releaseYear: null,
      listType: 'wishlist',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    };

    repository.updateCover.mockResolvedValue(updatedEntry);

    const result = await service.updateGameCover(
      '123',
      6,
      'https://images.igdb.com/igdb/image/upload/t_cover_big/new.jpg',
      'igdb'
    );

    expect(repository.updateCover).toHaveBeenCalledWith(
      '123',
      6,
      'https://images.igdb.com/igdb/image/upload/t_cover_big/new.jpg',
      'igdb'
    );
    expect(result).toEqual(updatedEntry);
  });

  it('throws when adding a game with invalid identity or platform', async () => {
    const base: GameCatalogResult = {
      igdbGameId: '  ',
      title: 'Test',
      coverUrl: null,
      coverSource: 'none',
      platforms: ['Switch'],
      platform: 'Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    };

    await expect(service.addGame(base, 'collection')).rejects.toThrow('IGDB game id is required.');
    await expect(
      service.addGame({ ...base, igdbGameId: '123', platformIgdbId: null }, 'collection')
    ).rejects.toThrow('IGDB platform id is required.');
    await expect(
      service.addGame({ ...base, igdbGameId: '123', platform: ' ' }, 'collection')
    ).rejects.toThrow('Platform is required.');
  });

  it('throws when refreshing or updating a missing game', async () => {
    repository.exists.mockResolvedValue(undefined);
    repository.updateCover.mockResolvedValue(undefined);

    await expect(service.refreshGameMetadata('123', 130)).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(service.refreshGameCompletionTimes('123', 130)).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(
      service.updateGameCover('123', 130, 'https://example.com/new-cover.jpg')
    ).rejects.toThrow('Game entry no longer exists.');
  });

  it('rematches game identity and preserves user fields', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Match',
      coverUrl: 'https://example.com/custom.jpg',
      coverSource: 'thegamesdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [1, 2],
      releaseDate: '2020-01-01T00:00:00.000Z',
      releaseYear: 2020,
      status: 'playing',
      rating: 4,
      notes: 'remember to try hard mode',
      copies: [{ locationId: 'nintendo-switch', addedAt: '2026-03-01T00:00:00.000Z' }],
      listType: 'collection',
      enteredCollectionAt: '2026-02-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const replacement: GameCatalogResult = {
      igdbGameId: '456',
      title: 'Correct Match',
      coverUrl: 'https://images.igdb.com/cover.jpg',
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platformOptions: [{ id: 130, name: 'Nintendo Switch' }],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: '2021-01-01T00:00:00.000Z',
      releaseYear: 2021,
    };

    const upserted: GameEntry = {
      ...current,
      id: 11,
      igdbGameId: '456',
      title: 'Correct Match',
      coverUrl: 'https://images.igdb.com/cover.jpg',
      coverSource: 'igdb',
      status: null,
      rating: null,
      tagIds: [],
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameTimestamps.mockResolvedValue({
      ...upserted,
      createdAt: current.createdAt,
      enteredCollectionAt: current.enteredCollectionAt,
    });
    repository.setGameStatus.mockResolvedValue({ ...upserted, status: 'playing' });
    repository.setGameRating.mockResolvedValue({ ...upserted, status: 'playing', rating: 4 });
    repository.setGameTags.mockResolvedValue({
      ...upserted,
      status: 'playing',
      rating: 4,
      tagIds: [1, 2],
    });
    repository.setGameNotes.mockResolvedValue({
      ...upserted,
      status: 'playing',
      rating: 4,
      tagIds: [1, 2],
      notes: 'remember to try hard mode',
    });
    repository.setGameCopy.mockResolvedValue({
      ...upserted,
      status: 'playing',
      rating: 4,
      tagIds: [1, 2],
      notes: 'remember to try hard mode',
      copies: [{ locationId: 'nintendo-switch', addedAt: '2026-12-09T00:00:00.000Z' }],
    });
    repository.listTags.mockResolvedValue([
      { id: 1, name: 'Backlog', color: '#111111', createdAt: 'x', updatedAt: 'x' },
      { id: 2, name: 'Favorite', color: '#222222', createdAt: 'x', updatedAt: 'x' },
    ]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    current.priority = 'high';
    const { entry: result, droppedCopyLocationIds } = await service.rematchGame(
      '123',
      130,
      replacement
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(repository.setGamePriority).toHaveBeenCalledWith('456', 130, 'high');
    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        igdbGameId: '456',
        platformIgdbId: 130,
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
        // The old match's read dates go with its values.
        hltbFetchedAt: null,
        reviewFetchedAt: null,
      }),
      'collection'
    );
    expect(repository.remove).toHaveBeenCalledWith('123', 130);
    expect(repository.setGameTimestamps).toHaveBeenCalledWith('456', 130, {
      createdAt: '2026-01-01T00:00:00.000Z',
      enteredCollectionAt: '2026-02-01T00:00:00.000Z',
    });
    expect(repository.setGameStatus).toHaveBeenCalledWith('456', 130, 'playing');
    expect(repository.setGameRating).toHaveBeenCalledWith('456', 130, 4);
    expect(repository.setGameTags).toHaveBeenCalledWith('456', 130, [1, 2]);
    expect(repository.setGameNotes).toHaveBeenCalledWith('456', 130, 'remember to try hard mode');
    expect(repository.setGameCopy).toHaveBeenCalledWith(
      '456',
      130,
      'nintendo-switch',
      true,
      '2026-03-01T00:00:00.000Z'
    );
    expect(result.tags?.map((tag) => tag.name)).toEqual(['Backlog', 'Favorite']);
    expect(result.notes).toBe('remember to try hard mode');
    expect(result.copies?.map((copy) => copy.locationId)).toEqual(['nintendo-switch']);
    expect(droppedCopyLocationIds).toEqual([]);
    expect(repository.setGameCustomMetadata).not.toHaveBeenCalled();
  });

  it('drops copies at locations that cannot hold the rematched platform', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Vita Game',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PlayStation Vita',
      platformIgdbId: 46,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: null,
      rating: null,
      copies: [
        { locationId: 'ps-vita', addedAt: '2026-03-01T00:00:00.000Z' },
        { locationId: 'nintendo-switch', addedAt: '2026-03-02T00:00:00.000Z' },
        { locationId: 'deleted-location', addedAt: '2026-03-03T00:00:00.000Z' },
      ],
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    };
    const upserted: GameEntry = {
      ...current,
      igdbGameId: '456',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      copies: [],
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameTimestamps.mockResolvedValue(upserted);
    repository.setGameCopy.mockResolvedValue(upserted);
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { droppedCopyLocationIds } = await service.rematchGame('123', 46, {
      igdbGameId: '456',
      title: 'Switch Game',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    });

    const carried = repository.setGameCopy.mock.calls.map((call) => call[2] as string);
    // The Vita location can't hold a Switch game; an unknown location is kept.
    expect(carried).toEqual(['nintendo-switch', 'deleted-location']);
    expect(droppedCopyLocationIds).toEqual(['ps-vita']);
  });

  it('carries the custom platform to the new match, with the copies that fit it', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Vita Game on PC match',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'PC',
      platformIgdbId: 6,
      customPlatform: 'PlayStation Vita',
      customPlatformIgdbId: 46,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: null,
      rating: null,
      copies: [{ locationId: 'ps-vita', addedAt: '2026-03-01T00:00:00.000Z' }],
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    };
    // The new row starts without the custom platform; setting it puts it back.
    const upserted: GameEntry = {
      ...current,
      igdbGameId: '456',
      customPlatform: null,
      customPlatformIgdbId: null,
      copies: [],
    };
    const withCustomPlatform: GameEntry = {
      ...upserted,
      customPlatform: 'PlayStation Vita',
      customPlatformIgdbId: 46,
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameTimestamps.mockResolvedValue(upserted);
    repository.setGameCustomMetadata.mockResolvedValue(withCustomPlatform);
    repository.setGameCopy.mockResolvedValue({
      ...withCustomPlatform,
      copies: [{ locationId: 'ps-vita', addedAt: '2026-03-01T00:00:00.000Z' }],
    });
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { entry, droppedCopyLocationIds } = await service.rematchGame('123', 6, {
      igdbGameId: '456',
      title: 'Other PC entry',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['PC'],
      platform: 'PC',
      platformIgdbId: 6,
      releaseDate: null,
      releaseYear: null,
    });

    expect(repository.setGameCustomMetadata).toHaveBeenCalledWith('456', 6, {
      platform: { name: 'PlayStation Vita', igdbId: 46 },
    });
    expect(entry.customPlatformIgdbId).toBe(46);
    expect(repository.setGameCopy).toHaveBeenCalledWith(
      '456',
      6,
      'ps-vita',
      true,
      '2026-03-01T00:00:00.000Z'
    );
    expect(droppedCopyLocationIds).toEqual([]);
  });

  it('carries the custom title to the new match', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Wrong Match',
      customTitle: 'My Name For It',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: null,
      rating: null,
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    };
    const upserted: GameEntry = {
      ...current,
      igdbGameId: '456',
      title: 'Correct Match',
      customTitle: null,
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameTimestamps.mockResolvedValue(upserted);
    repository.setGameCustomMetadata.mockResolvedValue({
      ...upserted,
      customTitle: 'My Name For It',
    });
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { entry } = await service.rematchGame('123', 130, {
      igdbGameId: '456',
      title: 'Correct Match',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    });

    expect(repository.setGameCustomMetadata).toHaveBeenCalledWith('456', 130, {
      title: 'My Name For It',
    });
    expect(entry.customTitle).toBe('My Name For It');
  });

  it('does not remove entry during rematch when identity is unchanged', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Game',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: null,
      rating: null,
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    };

    const replacement: GameCatalogResult = {
      igdbGameId: '123',
      title: 'Game',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(current);
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    await service.rematchGame('123', 130, replacement);

    expect(repository.remove).not.toHaveBeenCalled();
    expect(repository.setGameTimestamps).not.toHaveBeenCalled();
  });

  it('restores a null collection date when the rematched entry had none', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: null,
      rating: null,
      listType: 'collection',
      createdAt: '2025-03-01T00:00:00.000Z',
      updatedAt: '2025-03-01T00:00:00.000Z',
    };
    const upserted: GameEntry = {
      ...current,
      id: 11,
      igdbGameId: '456',
      createdAt: '2026-12-07T00:00:00.000Z',
      enteredCollectionAt: '2026-12-07T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameTimestamps.mockResolvedValue({
      ...upserted,
      createdAt: current.createdAt,
      enteredCollectionAt: null,
    });
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { entry: result } = await service.rematchGame('123', 130, {
      igdbGameId: '456',
      title: 'New Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    });

    expect(repository.setGameTimestamps).toHaveBeenCalledWith('456', 130, {
      createdAt: '2025-03-01T00:00:00.000Z',
      enteredCollectionAt: null,
    });
    // The restored dates are what the caller gets back.
    expect(result.createdAt).toBe('2025-03-01T00:00:00.000Z');
    expect(result.enteredCollectionAt).toBeNull();
  });

  it('keeps the original completion date when Fix Match sets the status on the new match', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: 'completed',
      completedAt: '2024-05-05T12:00:00.000Z',
      rating: null,
      listType: 'collection',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const upserted: GameEntry = { ...current, id: 11, status: null, completedAt: null };
    const stamped: GameEntry = {
      ...upserted,
      status: 'completed',
      completedAt: '2026-12-16T00:00:00.000Z',
    };

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameStatus.mockResolvedValue(stamped);
    repository.setGameTimestamps.mockResolvedValue({
      ...stamped,
      completedAt: current.completedAt,
    });
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { entry: result } = await service.rematchGame('123', 130, {
      igdbGameId: '123',
      title: 'Old Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    });

    expect(repository.setGameTimestamps).toHaveBeenCalledWith('123', 130, {
      completedAt: '2024-05-05T12:00:00.000Z',
    });
    expect(result.completedAt).toBe('2024-05-05T12:00:00.000Z');
  });

  it('keeps the completion date of a Replay game moved to a different match', async () => {
    const current: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Old Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      status: 'replay',
      completedAt: '2025-05-01T12:00:00.000Z',
      rating: null,
      listType: 'collection',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const upserted: GameEntry = { ...current, id: 11, igdbGameId: '456', status: null };
    delete upserted.completedAt;

    repository.exists.mockResolvedValue(current);
    repository.upsertFromCatalog.mockResolvedValue(upserted);
    repository.setGameStatus.mockResolvedValue({
      ...upserted,
      status: 'replay',
      completedAt: null,
    });
    repository.setGameTimestamps.mockResolvedValue({
      ...upserted,
      status: 'replay',
      completedAt: '2025-05-01T12:00:00.000Z',
    });
    repository.listTags.mockResolvedValue([]);
    searchApi.lookupCompletionTimes.mockReturnValue(of(null));

    const { entry: result } = await service.rematchGame('123', 130, {
      igdbGameId: '456',
      title: 'New Entry',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['Nintendo Switch'],
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
    });

    expect(repository.setGameTimestamps).toHaveBeenCalledWith('456', 130, {
      completedAt: '2025-05-01T12:00:00.000Z',
    });
    expect(result.completedAt).toBe('2025-05-01T12:00:00.000Z');
  });

  it('throws when rematching a missing game entry', async () => {
    repository.exists.mockResolvedValue(undefined);

    await expect(
      service.rematchGame('123', 130, {
        igdbGameId: '456',
        title: 'Replacement',
        coverUrl: null,
        coverSource: 'igdb',
        platforms: ['Nintendo Switch'],
        platform: 'Nintendo Switch',
        platformIgdbId: 130,
        releaseDate: null,
        releaseYear: null,
      })
    ).rejects.toThrow('Game entry no longer exists.');
  });

  it('normalizes identity in findGameByIdentity', async () => {
    const existing = { id: 1 } as GameEntry;
    repository.exists.mockResolvedValue(existing);
    const result = await service.findGameByIdentity(' 123 ', 130);
    expect(repository.exists).toHaveBeenCalledWith('123', 130);
    expect(result).toBe(existing);
  });

  it('sets tags/status/rating and attaches tag metadata', async () => {
    const base: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Game',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      platformIgdbId: 130,
      tagIds: [1, 2],
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    repository.setGameTags.mockResolvedValue(base);
    repository.setGameStatus.mockResolvedValue({ ...base, status: 'playing' });
    repository.setGameRating.mockResolvedValue({ ...base, rating: 3.5 });
    repository.setGameNotes.mockResolvedValue({ ...base, notes: 'checkpoint before boss' });
    repository.listTags.mockResolvedValue([
      { id: 1, name: 'Backlog', color: '#111111', createdAt: 'x', updatedAt: 'x' },
      { id: 2, name: 'Co-op', color: '#222222', createdAt: 'x', updatedAt: 'x' },
    ]);

    const tagged = await service.setGameTags('123', 130, [1, 2]);
    const statused = await service.setGameStatus('123', 130, 'playing');
    const rated = await service.setGameRating('123', 130, 3.5);
    const noted = await service.setGameNotes('123', 130, 'checkpoint before boss');
    repository.setGameCopy.mockResolvedValue({
      ...base,
      copies: [{ locationId: 'ps-vita', addedAt: '2026-12-09T00:00:00.000Z' }],
    });
    const copied = await service.setGameCopy('123', 130, 'ps-vita', true);
    expect(repository.setGameCopy).toHaveBeenCalledWith('123', 130, 'ps-vita', true, undefined);
    expect(copied.copies?.map((copy) => copy.locationId)).toEqual(['ps-vita']);

    expect(tagged.tags?.map((tag) => tag.name)).toEqual(['Backlog', 'Co-op']);
    expect(statused.status).toBe('playing');
    expect(rated.rating).toBe(3.5);
    expect(noted.notes).toBe('checkpoint before boss');
  });

  it('coerces invalid rating to null and throws for missing entries on set operations', async () => {
    repository.setGameRating.mockResolvedValue({
      id: 1,
      igdbGameId: '123',
      title: 'Game',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
      rating: null,
    });
    repository.listTags.mockResolvedValue([]);
    await service.setGameRating('123', 130, 99 as never);
    expect(repository.setGameRating).toHaveBeenCalledWith('123', 130, null);

    repository.setGameTags.mockResolvedValue(undefined);
    repository.setGameNotes.mockResolvedValue(undefined);
    repository.setGameStatus.mockResolvedValue(undefined);
    repository.setGameRating.mockResolvedValue(undefined);
    await expect(service.setGameTags('123', 130, [1])).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(service.setGameStatus('123', 130, 'playing')).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(service.setGameRating('123', 130, 4)).rejects.toThrow(
      'Game entry no longer exists.'
    );
    await expect(service.setGameNotes('123', 130, 'a note')).rejects.toThrow(
      'Game entry no longer exists.'
    );
    repository.setGameCopy.mockResolvedValue(undefined);
    await expect(service.setGameCopy('123', 130, 'ps-vita', true)).rejects.toThrow(
      'Game entry no longer exists.'
    );
  });

  it('refreshes watchList on partial failure for bulk move/remove/status/tags updates', async () => {
    const base: GameEntry = {
      id: 10,
      igdbGameId: '123',
      title: 'Game',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      platformIgdbId: 130,
      tagIds: [],
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: 'x',
      updatedAt: 'x',
    };

    repository.listByType.mockResolvedValue([]);
    repository.listTags.mockResolvedValue([]);

    const subscription = service.watchList('collection').subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));
    repository.listByType.mockClear();

    repository.setGameStatus.mockResolvedValueOnce(base).mockResolvedValueOnce(undefined);
    await expect(
      service.setGameStatusForGames(
        [
          { igdbGameId: '123', platformIgdbId: 130 },
          { igdbGameId: '456', platformIgdbId: 6 },
        ],
        'playing'
      )
    ).rejects.toThrow('Game entry no longer exists (456:6).');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listByType).toHaveBeenCalledTimes(1);

    repository.listByType.mockClear();
    repository.moveToList.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'));
    await expect(
      service.moveGamesToList(
        [
          { igdbGameId: '123', platformIgdbId: 130 },
          { igdbGameId: '456', platformIgdbId: 6 },
        ],
        'wishlist'
      )
    ).rejects.toThrow('boom');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listByType).toHaveBeenCalledTimes(1);

    repository.listByType.mockClear();
    repository.remove.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'));
    await expect(
      service.removeGames([
        { igdbGameId: '123', platformIgdbId: 130 },
        { igdbGameId: '456', platformIgdbId: 6 },
      ])
    ).rejects.toThrow('boom');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listByType).toHaveBeenCalledTimes(1);

    repository.listByType.mockClear();
    const tagChanges = { addTagIds: [1], removeTagIds: [2] };
    const tagGames = [
      { igdbGameId: '123', platformIgdbId: 130 },
      { igdbGameId: '456', platformIgdbId: 6 },
    ];
    repository.listByType.mockClear();
    repository.updateGameTags.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('boom'));
    await expect(service.updateGameTagsForGames(tagGames, tagChanges)).rejects.toThrow('boom');
    expect(repository.updateGameTags).toHaveBeenCalledWith('123', 130, tagChanges);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listByType).toHaveBeenCalledTimes(1);

    repository.listByType.mockClear();
    repository.updateGameTags.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(service.updateGameTagsForGames(tagGames, tagChanges)).resolves.toBe(1);

    repository.updateGameTags.mockResolvedValue(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    repository.listByType.mockClear();
    await expect(service.updateGameTagsForGames(tagGames, tagChanges)).resolves.toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(repository.listByType).not.toHaveBeenCalled();

    subscription.unsubscribe();
  });

  it('validates tag names and normalizes tag colors', async () => {
    repository.upsertTag.mockResolvedValue({
      id: 1,
      name: 'Backlog',
      color: '#3880ff',
      createdAt: 'x',
      updatedAt: 'x',
    });

    await expect(service.createTag(' ', '#ffffff')).rejects.toThrow('Tag name is required.');
    await expect(service.updateTag(1, ' ', '#ffffff')).rejects.toThrow('Tag name is required.');

    const created = await service.createTag(' Backlog ', 'oops');
    const updated = await service.updateTag(1, ' Backlog ', '#00ff00');

    expect(repository.upsertTag).toHaveBeenCalledWith({ name: 'Backlog', color: '#3880ff' });
    expect(repository.upsertTag).toHaveBeenCalledWith({ id: 1, name: 'Backlog', color: '#00ff00' });
    expect(created.id).toBe(1);
    expect(updated.id).toBe(1);
  });

  it('supports list/get/delete tags and watch streams', async () => {
    repository.listTags.mockResolvedValue([
      { id: 1, name: 'Backlog', color: '#111111', createdAt: 'x', updatedAt: 'x' },
    ]);
    repository.listByType.mockResolvedValue([
      {
        id: 10,
        igdbGameId: '123',
        title: 'Game',
        coverUrl: null,
        coverSource: 'none',
        platform: 'Switch',
        platformIgdbId: 130,
        tagIds: [1],
        releaseDate: null,
        releaseYear: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      },
    ]);
    repository.listAll.mockResolvedValue([
      {
        id: 10,
        igdbGameId: '123',
        title: 'Game',
        coverUrl: null,
        coverSource: 'none',
        platform: 'Switch',
        platformIgdbId: 130,
        tagIds: [1],
        releaseDate: null,
        releaseYear: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      },
    ]);

    expect(await service.listTags()).toHaveLength(1);
    const list = await firstValueFrom(service.watchList('collection'));
    const summaries = await firstValueFrom(service.watchTags());
    expect(list[0].tags?.[0].name).toBe('Backlog');
    expect(summaries[0].gameCount).toBe(1);

    await service.deleteTag(1);
    expect(repository.deleteTag).toHaveBeenCalledWith(1);
  });

  it('normalizes tag ids and skips invalid tag records in watch streams', async () => {
    repository.listTags.mockResolvedValue([
      { id: 1, name: 'Backlog', color: '#111111', createdAt: 'x', updatedAt: 'x' },
      { id: 0, name: 'Invalid', color: '#222222', createdAt: 'x', updatedAt: 'x' },
    ]);
    repository.listByType.mockResolvedValue([
      {
        id: 20,
        igdbGameId: '200',
        title: 'Dup Tags',
        coverUrl: null,
        coverSource: 'none',
        platform: 'Switch',
        platformIgdbId: 130,
        tagIds: [1, 1, 0, -2],
        releaseDate: null,
        releaseYear: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      },
    ]);
    repository.listAll.mockResolvedValue([
      {
        id: 20,
        igdbGameId: '200',
        title: 'Dup Tags',
        coverUrl: null,
        coverSource: 'none',
        platform: 'Switch',
        platformIgdbId: 130,
        tagIds: [1, 1, 0, -2],
        releaseDate: null,
        releaseYear: null,
        listType: 'collection',
        createdAt: 'x',
        updatedAt: 'x',
      },
    ]);

    const list = await firstValueFrom(service.watchList('collection'));
    const summaries = await firstValueFrom(service.watchTags());

    expect(list[0].tagIds).toEqual([1]);
    expect(list[0].tags).toEqual([{ id: 1, name: 'Backlog', color: '#111111' }]);
    expect(summaries.find((tag) => tag.id === 1)?.gameCount).toBe(1);
  });

  it('refreshes metadata using normalized platformOptions when current platform is missing from refreshed platform list', async () => {
    const existingEntry: GameEntry = {
      id: 12,
      igdbGameId: '333',
      title: 'Existing Game',
      coverUrl: 'https://example.com/current-cover.jpg',
      coverSource: 'thegamesdb',
      platform: 'Nintendo Switch',
      platformIgdbId: 130,
      releaseDate: null,
      releaseYear: null,
      listType: 'collection',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const refreshedCatalog: GameCatalogResult = {
      igdbGameId: '333',
      title: 'Refreshed',
      coverUrl: null,
      coverSource: 'igdb',
      developers: [],
      franchises: [],
      genres: [],
      publishers: [],
      platforms: ['Switch 2'],
      platformOptions: [
        { id: -1, name: 'Bad Id' },
        { id: 130, name: 'Nintendo Switch Alias' },
        { id: null, name: '' },
      ],
      platform: null,
      platformIgdbId: null,
      releaseDate: null,
      releaseYear: 2026,
    };

    repository.exists.mockResolvedValue(existingEntry);
    searchApi.getGameById.mockReturnValue(of(refreshedCatalog));
    repository.upsertFromCatalog.mockImplementation((catalog: GameCatalogResult) => {
      const merged: GameEntry = {
        ...existingEntry,
        ...catalog,
        listType: 'collection',
        createdAt: existingEntry.createdAt,
        updatedAt: existingEntry.updatedAt,
        platform: catalog.platform,
        platformIgdbId: catalog.platformIgdbId,
      };
      return merged;
    });

    const result = await service.refreshGameMetadata('333', 130);

    expect(repository.upsertFromCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'Nintendo Switch Alias',
        platformIgdbId: 130,
      }),
      'collection'
    );
    expect(result.platform).toBe('Nintendo Switch Alias');
    expect(result.platformIgdbId).toBe(130);
  });

  it('creates/updates/deletes views and validates missing updates', async () => {
    repository.createView.mockResolvedValue({
      id: 11,
      name: 'My View',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
      createdAt: 'x',
      updatedAt: 'x',
    });
    repository.updateView.mockResolvedValueOnce({
      id: 11,
      name: 'Renamed',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
      createdAt: 'x',
      updatedAt: 'y',
    });
    repository.updateView.mockResolvedValueOnce({
      id: 11,
      name: 'Renamed',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'platform',
      createdAt: 'x',
      updatedAt: 'z',
    });
    repository.getView.mockResolvedValue({
      id: 11,
      name: 'Renamed',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
      createdAt: 'x',
      updatedAt: 'z',
    });
    repository.listViews.mockResolvedValue([
      {
        id: 11,
        name: 'Renamed',
        listType: 'collection',
        filters: DEFAULT_GAME_LIST_FILTERS,
        groupBy: 'none',
        createdAt: 'x',
        updatedAt: 'z',
      },
    ] as GameListView[]);

    await service.createView(' My View ', 'collection', DEFAULT_GAME_LIST_FILTERS, 'none');
    await service.renameView(11, ' Renamed ');
    await service.updateViewConfiguration(11, DEFAULT_GAME_LIST_FILTERS, 'platform');
    await service.deleteView(11);
    await service.getView(11);
    await firstValueFrom(service.watchViews('collection'));

    expect(repository.createView).toHaveBeenCalledWith({
      name: 'My View',
      listType: 'collection',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'none',
    });
    expect(repository.deleteView).toHaveBeenCalledWith(11);

    repository.updateView.mockResolvedValue(undefined);
    await expect(service.renameView(11, 'x')).rejects.toThrow('View no longer exists.');
    await expect(
      service.updateViewConfiguration(11, DEFAULT_GAME_LIST_FILTERS, 'none')
    ).rejects.toThrow('View no longer exists.');
  });

  it('sets and clears priority, and fails when the game is gone', async () => {
    const game = { igdbGameId: '123', platformIgdbId: 130, priority: 'high' } as GameEntry;
    repository.listTags.mockResolvedValue([]);

    repository.setGamePriority.mockResolvedValueOnce(game);
    await expect(service.setGamePriority('123', 130, 'high')).resolves.toMatchObject({
      priority: 'high',
    });
    expect(repository.setGamePriority).toHaveBeenCalledWith('123', 130, 'high');

    repository.setGamePriority.mockResolvedValueOnce(undefined);
    await expect(service.setGamePriority('123', 130, null)).rejects.toThrow(
      'Game entry no longer exists.'
    );
  });

  it('sets priority for several games, stopping at one that is gone', async () => {
    repository.setGamePriority.mockResolvedValueOnce({});
    repository.setGamePriority.mockResolvedValueOnce(undefined);

    await expect(
      service.setGamePriorityForGames(
        [
          { igdbGameId: '123', platformIgdbId: 130 },
          { igdbGameId: '456', platformIgdbId: 6 },
        ],
        'low'
      )
    ).rejects.toThrow('Game entry no longer exists (456:6).');
    expect(repository.setGamePriority).toHaveBeenCalledTimes(2);
  });

  it('sets copies on several games with one list refresh, stopping at one that is gone', async () => {
    const refreshSpy = vi.spyOn(
      (service as unknown as { listRefresh$: { next: () => void } }).listRefresh$,
      'next'
    );

    repository.setGameCopy.mockResolvedValue({});
    await service.setGameCopyForGames(
      [
        { igdbGameId: '123', platformIgdbId: 130, locationId: 'switch' },
        { igdbGameId: '456', platformIgdbId: 38, locationId: 'psp' },
      ],
      true
    );
    expect(repository.setGameCopy).toHaveBeenCalledWith('123', 130, 'switch', true);
    expect(repository.setGameCopy).toHaveBeenCalledWith('456', 38, 'psp', true);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    repository.setGameCopy.mockResolvedValueOnce({});
    repository.setGameCopy.mockResolvedValueOnce(undefined);
    await expect(
      service.setGameCopyForGames(
        [
          { igdbGameId: '123', platformIgdbId: 130, locationId: 'switch' },
          { igdbGameId: '456', platformIgdbId: 38, locationId: 'psp' },
        ],
        false
      )
    ).rejects.toThrow('Game entry no longer exists (456:38).');
    // The copy removed before the failure still refreshes the lists.
    expect(refreshSpy).toHaveBeenCalledTimes(2);
  });
});
