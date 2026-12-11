import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { IgdbProxyService } from '../core/api/igdb-proxy.service';
import type { GameEntry, ListType } from '../core/models/game.models';
import type { SeriesCatalog } from '../core/models/series.models';
import {
  COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY,
  CopySettingsService,
} from '../core/services/copy-settings.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import {
  SERIES_LISTS_STORAGE_KEY,
  SERIES_TIMELINE_STATUSES_STORAGE_KEY,
  SeriesService,
} from '../core/services/series.service';
import { SyncEventsService } from '../core/services/sync-events.service';
import {
  SeriesDataService,
  buildGameSeriesRow,
  countNewSeriesGames,
  resolveSeriesEntryCoverUrl,
  type GameSeriesInfo,
  type SeriesOverview,
} from './series-data.service';

const CATALOG: SeriesCatalog = {
  igdbCollectionId: 44,
  name: 'Metal Gear',
  games: [
    {
      igdbGameId: '1',
      title: 'Metal Gear',
      coverUrl: null,
      releaseDate: '1987-07-13T00:00:00.000Z',
      releaseYear: 1987,
      gameType: 'main_game',
      parentGameIgdbId: null,
      versionParentIgdbId: null,
      platforms: [],
      releaseStatus: null,
    },
    {
      igdbGameId: '2',
      title: 'Metal Gear 2',
      coverUrl: null,
      releaseDate: '1990-07-20T00:00:00.000Z',
      releaseYear: 1990,
      gameType: 'main_game',
      parentGameIgdbId: null,
      versionParentIgdbId: null,
      platforms: [],
      releaseStatus: null,
    },
  ],
};

function libraryGame(
  igdbGameId: string,
  listType: ListType,
  platformIgdbId: number,
  extra: Partial<GameEntry> = {}
): GameEntry {
  return {
    igdbGameId,
    listType,
    platformIgdbId,
    platform: `Platform ${String(platformIgdbId)}`,
    coverUrl: null,
    status: null,
    title: `Game ${igdbGameId}`,
    ...extra,
  } as GameEntry;
}

describe('SeriesDataService', () => {
  let collection$: BehaviorSubject<GameEntry[]>;
  let wishlist$: BehaviorSubject<GameEntry[]>;
  let catalogResponses: Map<number, Subject<SeriesCatalog>>;
  const igdbProxyMock = {
    getSeriesById: vi.fn(),
    getGameById: vi.fn(),
    lookupSeries: vi.fn(),
    searchSeries: vi.fn(),
  };

  function configure(): { data: SeriesDataService; series: SeriesService } {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SyncEventsService, useValue: { changed$: new Subject<void>() } },
        { provide: IgdbProxyService, useValue: igdbProxyMock },
        {
          provide: GameShelfService,
          useValue: {
            watchList: (listType: ListType) =>
              listType === 'collection' ? collection$ : wishlist$,
          },
        },
      ],
    });
    return { data: TestBed.inject(SeriesDataService), series: TestBed.inject(SeriesService) };
  }

  beforeEach(() => {
    localStorage.removeItem(SERIES_LISTS_STORAGE_KEY);
    localStorage.removeItem(SERIES_TIMELINE_STATUSES_STORAGE_KEY);
    localStorage.removeItem(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY);
    vi.clearAllMocks();
    collection$ = new BehaviorSubject<GameEntry[]>([]);
    wishlist$ = new BehaviorSubject<GameEntry[]>([]);
    catalogResponses = new Map();
    igdbProxyMock.getSeriesById.mockImplementation((id: number) => {
      const response = new Subject<SeriesCatalog>();
      catalogResponses.set(id, response);
      return response;
    });
  });

  it('shows a tracked series as loading, then builds its timeline from the library', () => {
    const { data, series } = configure();
    series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
    collection$.next([libraryGame('1', 'collection', 18, { status: 'completed' })]);

    const emitted: SeriesOverview[][] = [];
    data.watchOverviews().subscribe((overviews) => emitted.push(overviews));
    expect(emitted.at(-1)?.[0]).toMatchObject({
      name: 'Metal Gear',
      loading: true,
      timeline: null,
    });

    catalogResponses.get(44)?.next(CATALOG);
    const overview = emitted.at(-1)?.[0];
    expect(overview).toMatchObject({ loading: false, error: false });
    expect(overview?.timeline?.finishedCount).toBe(1);
    expect(overview?.timeline?.nextUp?.igdbGameId).toBe('2');
  });

  it('fetches each IGDB series once per session', () => {
    const { data, series } = configure();
    series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });

    data.watchOverviews().subscribe();
    data.watchList('igdb:44').subscribe();
    catalogResponses.get(44)?.next(CATALOG);
    data.watchList('igdb:44').subscribe();

    expect(igdbProxyMock.getSeriesById).toHaveBeenCalledTimes(1);
  });

  it('reports a failed series and fetches it again on retry', () => {
    igdbProxyMock.getSeriesById.mockReturnValueOnce(throwError(() => new Error('boom')));
    const { data, series } = configure();
    series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });

    const emitted: Array<SeriesOverview | null> = [];
    data.watchList('igdb:44').subscribe((overview) => emitted.push(overview));
    expect(emitted.at(-1)).toMatchObject({ error: true, loading: false, timeline: null });

    data.reloadCatalog(44);
    expect(emitted.at(-1)).toMatchObject({ loading: true });
    catalogResponses.get(44)?.next(CATALOG);
    expect(emitted.at(-1)?.timeline?.entries).toHaveLength(2);
    expect(igdbProxyMock.getSeriesById).toHaveBeenCalledTimes(2);
  });

  it('keeps a retry in flight when the request it replaced fails late', () => {
    const { data, series } = configure();
    series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
    const emitted: Array<SeriesOverview | null> = [];
    data.watchList('igdb:44').subscribe((overview) => emitted.push(overview));
    const firstRequest = catalogResponses.get(44);

    data.reloadCatalog(44);
    firstRequest?.error(new Error('late failure'));
    data.watchList('igdb:44').subscribe();
    catalogResponses.get(44)?.next(CATALOG);

    expect(igdbProxyMock.getSeriesById).toHaveBeenCalledTimes(2);
    expect(emitted.at(-1)?.timeline?.entries).toHaveLength(2);
  });

  it('builds custom lists without IGDB and emits null once a list is deleted', () => {
    const { data, series } = configure();
    const custom = series.createCustomList('Mine');
    const id = custom?.id ?? '';

    const emitted: Array<SeriesOverview | null> = [];
    data.watchList(id).subscribe((overview) => emitted.push(overview));
    expect(emitted.at(-1)).toMatchObject({ name: 'Mine', loading: false });
    expect(emitted.at(-1)?.timeline?.entries).toEqual([]);
    expect(igdbProxyMock.getSeriesById).not.toHaveBeenCalled();

    series.deleteList(id);
    expect(emitted.at(-1)).toBeNull();
  });

  it('emits an empty list when nothing is tracked', async () => {
    const { data } = configure();
    await expect(firstValueFrom(data.watchOverviews())).resolves.toEqual([]);
  });

  it('opens a library game from Collection before Wishlist', async () => {
    const { data } = configure();
    wishlist$.next([libraryGame('1', 'wishlist', 6), libraryGame('2', 'wishlist', 7)]);
    collection$.next([
      libraryGame('1', 'collection', 18, {
        platform: 'NES',
        coverUrl: 'https://cdn.example/igdb-1.jpg',
        customCoverUrl: 'https://cdn.example/custom-1.jpg',
      }),
      libraryGame('1', 'collection', 19, { platform: 'SNES' }),
      libraryGame('1', 'collection', 18, { platform: 'NES' }),
    ]);

    const library = await firstValueFrom(data.library$);
    expect(data.getLibraryTarget(library, '1')).toEqual({
      listType: 'collection',
      platformIgdbId: 18,
      coverUrl: 'https://cdn.example/custom-1.jpg',
      platforms: [
        { igdbId: 18, name: 'NES' },
        { igdbId: 19, name: 'SNES' },
      ],
    });
    expect(data.getLibraryTarget(library, '2')).toEqual({
      listType: 'wishlist',
      platformIgdbId: 7,
      coverUrl: null,
      platforms: [{ igdbId: 7, name: 'Platform 7' }],
    });
    expect(data.getLibraryTarget(library, '3')).toBeNull();
  });

  it('suggests untracked series of library games with IGDB names', async () => {
    const { data, series } = configure();
    series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
    collection$.next([libraryGame('1', 'collection', 18, { collectionIds: [44, 7] })]);
    wishlist$.next([libraryGame('2', 'wishlist', 18, { collectionIds: [7, 8] })]);
    igdbProxyMock.lookupSeries.mockReturnValue(
      of([
        { igdbCollectionId: 8, name: 'Eight', gameCount: 3 },
        { igdbCollectionId: 7, name: 'Seven', gameCount: 5 },
      ])
    );

    await expect(data.loadSuggestions()).resolves.toEqual([
      { igdbCollectionId: 7, name: 'Seven', gameCount: 5, libraryGameCount: 2 },
      { igdbCollectionId: 8, name: 'Eight', gameCount: 3, libraryGameCount: 1 },
    ]);
    expect(igdbProxyMock.lookupSeries).toHaveBeenCalledWith([7, 8]);
  });

  it('picks the library cover over IGDB as a row thumbnail', () => {
    const library = {
      index: new Map(),
      targets: new Map([
        [
          '1',
          {
            listType: 'collection' as const,
            platformIgdbId: 18,
            coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/lib.jpg',
            platforms: [],
          },
        ],
      ]),
    };
    const igdbCover = 'https://images.igdb.com/igdb/image/upload/t_cover_big/igdb.jpg';

    expect(resolveSeriesEntryCoverUrl({ igdbGameId: '1', coverUrl: igdbCover }, library)).toContain(
      'lib.jpg'
    );
    expect(resolveSeriesEntryCoverUrl({ igdbGameId: '2', coverUrl: igdbCover }, library)).toContain(
      'igdb.jpg'
    );
    expect(resolveSeriesEntryCoverUrl({ igdbGameId: '2', coverUrl: null }, library)).toBeNull();
  });

  it('passes searches through to the API', () => {
    const { data } = configure();
    const results = of([]);
    igdbProxyMock.searchSeries.mockReturnValue(results);

    expect(data.searchSeries('zelda')).toBe(results);
    expect(igdbProxyMock.searchSeries).toHaveBeenCalledWith('zelda');
  });

  it('passes game lookups through to the API', () => {
    const { data } = configure();
    const game = of({ igdbGameId: '1' });
    igdbProxyMock.getGameById.mockReturnValue(game);

    expect(data.getGame('1')).toBe(game);
    expect(igdbProxyMock.getGameById).toHaveBeenCalledWith('1');
  });

  it('marks games with a counted copy, following the manual-only platforms setting', () => {
    const { data } = configure();
    const launchBoxCopy = {
      source: 'launchbox' as const,
      entryId: 'lb-1',
      title: 'Game',
      kind: 'pc' as const,
      label: 'LaunchBox',
      status: 'unverified' as const,
    };
    // PS Vita (46) is manual-only by default, so its LaunchBox copy doesn't count.
    collection$.next([
      libraryGame('1', 'collection', 6, { sourceCopies: [launchBoxCopy] }),
      libraryGame('2', 'collection', 46, { sourceCopies: [launchBoxCopy] }),
    ]);
    const emitted: boolean[][] = [];
    data.library$.subscribe((library) =>
      emitted.push(['1', '2'].map((id) => library.index.get(id)?.hasCopy ?? false))
    );
    expect(emitted.at(-1)).toEqual([true, false]);

    const copySettings = TestBed.inject(CopySettingsService);
    copySettings.refreshFromStorage();
    expect(emitted).toHaveLength(1);

    copySettings.setManualOnlyPlatformIds([]);
    expect(emitted.at(-1)).toEqual([true, true]);
  });

  it('keeps every library entry of a game for status changes', async () => {
    const { data } = configure();
    collection$.next([libraryGame('1', 'collection', 18), libraryGame('1', 'collection', 6)]);
    wishlist$.next([libraryGame('1', 'wishlist', 130), libraryGame('2', 'wishlist', 130)]);

    const library = await firstValueFrom(data.library$);

    expect(library.identities.get('1')).toEqual([
      { igdbGameId: '1', platformIgdbId: 18 },
      { igdbGameId: '1', platformIgdbId: 6 },
      { igdbGameId: '1', platformIgdbId: 130 },
    ]);
    expect(library.identities.get('2')).toEqual([{ igdbGameId: '2', platformIgdbId: 130 }]);
  });

  describe('new games', () => {
    const remaster = {
      ...CATALOG.games[1],
      igdbGameId: '3',
      title: 'Metal Gear HD',
      gameType: 'remaster',
    };

    function latestOverview(data: SeriesDataService): SeriesOverview | null | undefined {
      let latest: SeriesOverview | null | undefined;
      data
        .watchList('igdb:44')
        .subscribe((overview) => (latest = overview))
        .unsubscribe();
      return latest;
    }

    it('flags nothing until the list has been opened once', () => {
      const { data, series } = configure();
      series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
      const subscription = data.watchList('igdb:44').subscribe();
      catalogResponses.get(44)?.next(CATALOG);

      const overview = latestOverview(data);
      expect(overview?.newGameIds.size).toBe(0);
      expect(overview ? countNewSeriesGames(overview) : -1).toBe(0);
      subscription.unsubscribe();
    });

    it('flags games added to the series since, counting only the ones shown', () => {
      const { data, series } = configure();
      series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
      series.markGamesSeen('igdb:44', ['1']);
      const subscription = data.watchList('igdb:44').subscribe();
      expect(latestOverview(data)?.newGameIds.size).toBe(0);

      catalogResponses.get(44)?.next({ ...CATALOG, games: [...CATALOG.games, remaster] });

      const overview = latestOverview(data);
      expect([...(overview?.newGameIds ?? [])]).toEqual(['2', '3']);
      // The remaster is hidden by the list's rules.
      expect(overview ? countNewSeriesGames(overview) : -1).toBe(1);

      series.markGamesSeen('igdb:44', ['1', '2', '3']);
      expect(latestOverview(data)?.newGameIds.size).toBe(0);
      subscription.unsubscribe();
    });

    it('flags nothing while the series fails to load', () => {
      igdbProxyMock.getSeriesById.mockReturnValueOnce(throwError(() => new Error('boom')));
      const { data, series } = configure();
      series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
      series.markGamesSeen('igdb:44', []);

      const overview = latestOverview(data);
      expect(overview?.error).toBe(true);
      expect(overview?.newGameIds.size).toBe(0);
      expect(overview ? countNewSeriesGames(overview) : -1).toBe(0);
    });
  });

  describe("a game's series", () => {
    function watch(data: SeriesDataService, igdbGameId: string, collectionIds: number[]) {
      const emitted: GameSeriesInfo[] = [];
      const subscription = data
        .watchGameSeries(igdbGameId, collectionIds)
        .subscribe((info) => emitted.push(info));
      return { emitted, subscription };
    }

    it('shows where the game sits in each tracked list that has it', () => {
      const { data, series } = configure();
      series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
      series.trackIgdbSeries({ igdbCollectionId: 9, name: 'Unrelated' });
      igdbProxyMock.lookupSeries.mockReturnValue(of([]));

      const { emitted, subscription } = watch(data, '1', [44]);
      expect(emitted.at(-1)?.tracked).toEqual([
        expect.objectContaining({ listId: 'igdb:44', state: 'loading', position: null }),
      ]);

      catalogResponses.get(44)?.next(CATALOG);
      expect(emitted.at(-1)?.tracked).toEqual([
        {
          listId: 'igdb:44',
          name: 'Metal Gear',
          state: 'ready',
          position: 1,
          total: 2,
          hidden: false,
          previousTitle: null,
          nextTitle: 'Metal Gear 2',
        },
      ]);
      expect(catalogResponses.has(9)).toBe(false);
      subscription.unsubscribe();
    });

    it("offers the game's IGDB series that are not tracked yet", () => {
      const { data, series } = configure();
      series.trackIgdbSeries({ igdbCollectionId: 44, name: 'Metal Gear' });
      igdbProxyMock.lookupSeries.mockReturnValue(
        of([
          { igdbCollectionId: 44, name: 'Metal Gear', gameCount: 2 },
          { igdbCollectionId: 7, name: 'Metal Gear Acid', gameCount: 2 },
        ])
      );

      const { emitted, subscription } = watch(data, '1', [44, 7]);
      expect(igdbProxyMock.lookupSeries).toHaveBeenCalledWith([44, 7]);
      expect(emitted.at(-1)?.untracked).toEqual([
        { igdbCollectionId: 7, name: 'Metal Gear Acid', gameCount: 2 },
      ]);

      series.trackIgdbSeries({ igdbCollectionId: 7, name: 'Metal Gear Acid' });
      expect(emitted.at(-1)?.untracked).toEqual([]);
      expect(emitted.at(-1)?.tracked.map((row) => row.listId)).toEqual(['igdb:44', 'igdb:7']);
      expect(igdbProxyMock.lookupSeries).toHaveBeenCalledTimes(1);
      subscription.unsubscribe();
    });

    it('offers nothing when the series lookup fails or the game has no series', () => {
      const { data } = configure();
      igdbProxyMock.lookupSeries.mockReturnValue(throwError(() => new Error('boom')));

      const failed = watch(data, '1', [7]);
      expect(failed.emitted.at(-1)).toEqual({ tracked: [], untracked: [] });
      failed.subscription.unsubscribe();

      igdbProxyMock.lookupSeries.mockClear();
      const none = watch(data, '1', []);
      expect(none.emitted.at(-1)).toEqual({ tracked: [], untracked: [] });
      expect(igdbProxyMock.lookupSeries).not.toHaveBeenCalled();
      none.subscription.unsubscribe();
    });
  });

  describe('buildGameSeriesRow', () => {
    function overviewWith(
      entries: Array<{ igdbGameId: string; title: string; visible: boolean }>,
      extra: Partial<SeriesOverview> = {}
    ): SeriesOverview {
      return {
        list: { id: 'igdb:44' },
        name: 'Metal Gear',
        loading: false,
        error: false,
        newGameIds: new Set<string>(),
        timeline: { entries, totalCount: 0, finishedCount: 0, nextUp: null },
        ...extra,
      } as unknown as SeriesOverview;
    }

    const entries = [
      { igdbGameId: '1', title: 'One', visible: true },
      { igdbGameId: '2', title: 'Two (hidden)', visible: false },
      { igdbGameId: '3', title: 'Three', visible: true },
      { igdbGameId: '4', title: 'Four', visible: true },
    ];

    it('counts the position and neighbors among the games shown', () => {
      expect(buildGameSeriesRow(overviewWith(entries), '3')).toMatchObject({
        position: 2,
        total: 3,
        hidden: false,
        previousTitle: 'One',
        nextTitle: 'Four',
      });
      expect(buildGameSeriesRow(overviewWith(entries), '4')).toMatchObject({
        position: 3,
        previousTitle: 'Three',
        nextTitle: null,
      });
    });

    it('marks a game the list hides, and one it does not have', () => {
      expect(buildGameSeriesRow(overviewWith(entries), '2')).toMatchObject({
        position: null,
        hidden: true,
      });
      expect(buildGameSeriesRow(overviewWith(entries), '9')).toMatchObject({
        position: null,
        hidden: false,
      });
    });

    it('reports a list that failed to load', () => {
      expect(
        buildGameSeriesRow(overviewWith([], { error: true, timeline: null }), '1')
      ).toMatchObject({ state: 'error', position: null, total: 0 });
    });
  });
});
