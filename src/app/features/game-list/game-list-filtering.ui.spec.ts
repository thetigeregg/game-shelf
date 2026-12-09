import {
  DEFAULT_GAME_LIST_FILTERS,
  GameEntry,
  GameListFilters,
} from '../../core/models/game.models';
import { GameListFilteringEngine } from './game-list-filtering';

function makeGame(
  partial: Partial<GameEntry> & Pick<GameEntry, 'igdbGameId' | 'platformIgdbId' | 'title'>
): GameEntry {
  return {
    igdbGameId: partial.igdbGameId,
    platformIgdbId: partial.platformIgdbId,
    title: partial.title,
    coverUrl: partial.coverUrl ?? null,
    coverSource: partial.coverSource ?? 'none',
    platform: partial.platform ?? 'Nintendo Switch',
    releaseDate: partial.releaseDate ?? null,
    releaseYear: partial.releaseYear ?? null,
    listType: partial.listType ?? 'collection',
    createdAt: partial.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: partial.updatedAt ?? '2026-01-01T00:00:00.000Z',
    collections: partial.collections,
    developers: partial.developers,
    franchises: partial.franchises,
    publishers: partial.publishers,
    genres: partial.genres,
    tags: partial.tags,
    hltbMainHours: partial.hltbMainHours ?? null,
    rating: partial.rating ?? null,
    priority: partial.priority,
    compatStatus: partial.compatStatus ?? null,
    copies: partial.copies,
    sourceCopies: partial.sourceCopies,
    status: partial.status ?? null,
    gameType: partial.gameType ?? null,
    metacriticScore: partial.metacriticScore,
    metacriticUrl: partial.metacriticUrl,
    similarGameIgdbIds: partial.similarGameIgdbIds,
    hltbMainExtraHours: partial.hltbMainExtraHours,
    hltbCompletionistHours: partial.hltbCompletionistHours,
    storyline: partial.storyline,
    summary: partial.summary,
    tagIds: partial.tagIds,
    id: partial.id,
    reviewScore: partial.reviewScore,
    reviewSource: partial.reviewSource,
    reviewUrl: partial.reviewUrl,
    mobyScore: partial.mobyScore,
    priceAmount: partial.priceAmount ?? null,
    priceRegularAmount: partial.priceRegularAmount ?? null,
    priceDiscountPercent: partial.priceDiscountPercent ?? null,
    priceIsFree: partial.priceIsFree ?? null,
    priceCurrency: partial.priceCurrency ?? null,
    priceSource: partial.priceSource ?? null,
    priceFetchedAt: partial.priceFetchedAt ?? null,
    priceUrl: partial.priceUrl ?? null,
  };
}

describe('GameListFilteringEngine UI behavior', () => {
  const noneTagFilterValue = '__none__';
  let engine: GameListFilteringEngine;

  afterEach(() => {
    delete window.__GAME_SHELF_RUNTIME_CONFIG__;
  });

  beforeEach(() => {
    engine = new GameListFilteringEngine(noneTagFilterValue);
  });

  function enableTasFeature(): void {
    window.__GAME_SHELF_RUNTIME_CONFIG__ = { featureFlags: { tasEnabled: true } };
  }

  it('normalizes filters and swaps invalid hltb range', () => {
    const normalized = engine.normalizeFilters({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['  Switch ', 'Switch', ''],
      tags: ['Action', noneTagFilterValue, ' Action '],
      excludedPlatform: [' Family Computer ', 'Nintendo Entertainment System'],
      excludedTags: [' RPG ', noneTagFilterValue, 'RPG'],
      excludedStatuses: ['playing', 'none'],
      hltbMainHoursMin: 20,
      hltbMainHoursMax: 10,
    });

    expect(normalized.platform).toEqual(['Switch']);
    expect(normalized.tags).toEqual([noneTagFilterValue, 'Action']);
    expect(normalized.excludedPlatform).toEqual(['Nintendo Entertainment System']);
    expect(normalized.excludedTags).toEqual(['RPG']);
    expect(normalized.excludedStatuses).toEqual(['playing']);
    expect(normalized.hltbMainHoursMin).toBe(10);
    expect(normalized.hltbMainHoursMax).toBe(20);
  });

  it('keeps games with missing hltb values when hltb range filter is active', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'A', hltbMainHours: 6 }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'B', hltbMainHours: null }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'C', hltbMainHours: 15 }),
    ];
    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      hltbMainHoursMin: 5,
      hltbMainHoursMax: 10,
    };

    const result = engine.applyFiltersAndSort(games, filters, '');

    expect(result.map((game) => game.title)).toEqual(['A', 'B']);
  });

  it('sorts collection date added by enteredCollectionAt and wishlist by createdAt', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Older Collection Entry',
        listType: 'collection',
        createdAt: '2024-01-01T00:00:00.000Z',
        enteredCollectionAt: '2025-08-05T00:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Newer Wishlist Add',
        listType: 'wishlist',
        createdAt: '2026-01-02T00:00:00.000Z',
        enteredCollectionAt: null,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Newest Collection Entry',
        listType: 'collection',
        createdAt: '2024-02-01T00:00:00.000Z',
        enteredCollectionAt: '2025-09-01T00:00:00.000Z',
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'createdAt', sortDirection: 'desc' },
      ''
    );

    expect(result.map((game) => game.title)).toEqual([
      'Newer Wishlist Add',
      'Newest Collection Entry',
      'Older Collection Entry',
    ]);
  });

  it('applies hltb range filtering using main -> main+extra -> completionist fallback order', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'Main', hltbMainHours: 9 }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Main+Extra',
        hltbMainHours: null,
        hltbMainExtraHours: 11,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Completionist',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: 8,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Missing',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
      }),
    ];
    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      hltbMainHoursMin: 8,
      hltbMainHoursMax: 10,
    };

    const result = engine.applyFiltersAndSort(games, filters, '');

    expect(result.map((game) => game.title)).toEqual(['Completionist', 'Main', 'Missing']);
  });

  it('supports none-tag filter for untagged games', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Tagged',
        tags: [{ id: 1, name: 'Action', color: '#fff' }],
      }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Untagged', tags: [] }),
    ];
    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      tags: [noneTagFilterValue],
    };

    const result = engine.applyFiltersAndSort(games, filters, '');

    expect(result.map((game) => game.title)).toEqual(['Untagged']);
  });

  it('does not treat partially numeric rating strings as valid ratings', () => {
    const malformedRating = makeGame({
      igdbGameId: '1',
      platformIgdbId: 130,
      title: 'Malformed Rating',
    });
    (malformedRating as unknown as { rating: unknown }).rating = '2.5x';

    const validRating = makeGame({
      igdbGameId: '2',
      platformIgdbId: 130,
      title: 'Valid Rating',
      rating: 2.5,
    });

    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      ratings: [2.5],
    };

    const result = engine.applyFiltersAndSort([malformedRating, validRating], filters, '');
    expect(result.map((game) => game.title)).toEqual(['Valid Rating']);
  });

  it('builds grouped sections with no-series bucket', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'With Series',
        collections: ['Zelda'],
      }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Without Series', collections: [] }),
    ];

    const grouped = engine.buildGroupedView(games, 'collection');

    expect(grouped.grouped).toBe(true);
    expect(grouped.totalCount).toBe(2);
    expect(grouped.sections.map((section) => section.title)).toEqual(['[No Series]', 'Zelda']);
  });

  it('extracts normalized option lists', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Alpha',
        platform: ' Nintendo Switch ',
        genres: ['Action', ' Action ', 'RPG'],
        collections: ['Series A', 'Series A', 'Series B'],
        tags: [
          { id: 1, name: 'Favorite', color: '#fff' },
          { id: 2, name: ' Favorite ', color: '#000' },
        ],
        gameType: 'main_game',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 6,
        title: 'Beta',
        platform: 'PC (Microsoft Windows)',
        genres: ['RPG'],
        collections: ['Series B'],
        tags: [{ id: 3, name: 'Backlog', color: '#aaa' }],
        gameType: 'expansion',
      }),
    ];

    expect(engine.extractPlatforms(games)).toEqual(['Nintendo Switch', 'PC (Microsoft Windows)']);
    expect(engine.extractGenres(games)).toEqual(['Action', 'RPG']);
    expect(engine.extractCollections(games)).toEqual(['Series A', 'Series B']);
    expect(engine.extractTags(games)).toEqual(['Backlog', 'Favorite']);
    expect(engine.extractGameTypes(games)).toEqual(['expansion', 'main_game']);
  });

  it('treats Family Computer as Nintendo Entertainment System for platform filters/options', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 99,
        title: 'JP Game',
        platform: 'Family Computer',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 18,
        title: 'US Game',
        platform: 'Nintendo Entertainment System',
      }),
    ];

    expect(engine.extractPlatforms(games)).toEqual(['Nintendo Entertainment System']);

    const normalizedFilters = engine.normalizeFilters({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['Family Computer'],
    });

    expect(normalizedFilters.platform).toEqual(['Nintendo Entertainment System']);

    const filtered = engine.applyFiltersAndSort(games, normalizedFilters, '');
    expect(filtered.map((game) => game.title)).toEqual(['JP Game', 'US Game']);
  });

  it('treats Super Famicom as Super Nintendo Entertainment System for platform grouping', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 58,
        title: 'JP SNES',
        platform: 'Super Famicom',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 19,
        title: 'US SNES',
        platform: 'Super Nintendo Entertainment System',
      }),
    ];

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title)).toEqual([
      'Super Nintendo Entertainment System',
    ]);
    expect(grouped.sections[0].games.map((game) => game.title)).toEqual(['JP SNES', 'US SNES']);
  });

  it('treats Family Computer Disk System as NES and e-Reader / Card-e Reader as Game Boy Advance', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 51,
        title: 'Disk System Game',
        platform: 'Family Computer Disk System',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 18,
        title: 'NES Game',
        platform: 'Nintendo Entertainment System',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 510,
        title: 'e-Reader Game',
        platform: 'e-Reader / Card-e Reader',
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 24,
        title: 'GBA Game',
        platform: 'Game Boy Advance',
      }),
    ];

    expect(engine.extractPlatforms(games).sort()).toEqual(
      ['Nintendo Entertainment System', 'Game Boy Advance'].sort()
    );

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title).sort()).toEqual(
      ['Nintendo Entertainment System', 'Game Boy Advance'].sort()
    );
  });

  it('does not treat shorthand e-Reader label as a canonical platform alias', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 510,
        title: 'Card-e Game',
        platform: 'e-Reader',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 24,
        title: 'GBA Game',
        platform: 'Game Boy Advance',
      }),
    ];

    expect(engine.extractPlatforms(games).sort()).toEqual(['e-Reader', 'Game Boy Advance'].sort());

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title).sort()).toEqual(
      ['e-Reader', 'Game Boy Advance'].sort()
    );

    const normalizedFilters = engine.normalizeFilters({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['e-Reader'],
    });
    expect(normalizedFilters.platform).toEqual(['e-Reader']);

    const filtered = engine.applyFiltersAndSort(games, normalizedFilters, '');
    expect(filtered.map((game) => game.title)).toEqual(['Card-e Game']);
  });

  it('treats New Nintendo 3DS as Nintendo 3DS and Nintendo DSi as Nintendo DS', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 137,
        title: 'New 3DS Game',
        platform: 'New Nintendo 3DS',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 37,
        title: '3DS Game',
        platform: 'Nintendo 3DS',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 159,
        title: 'DSi Game',
        platform: 'Nintendo DSi',
      }),
      makeGame({ igdbGameId: '4', platformIgdbId: 20, title: 'DS Game', platform: 'Nintendo DS' }),
    ];

    expect(engine.extractPlatforms(games).sort()).toEqual(['Nintendo 3DS', 'Nintendo DS'].sort());

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title).sort()).toEqual(
      ['Nintendo 3DS', 'Nintendo DS'].sort()
    );
  });

  it('applies custom platform order when extracting platform lists', () => {
    engine.setPlatformOrder(['PC (Microsoft Windows)', 'Nintendo Switch']);

    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Switch Game',
        platform: 'Nintendo Switch',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 6,
        title: 'PC Game',
        platform: 'PC (Microsoft Windows)',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 167,
        title: 'PS5 Game',
        platform: 'PlayStation 5',
      }),
    ];

    expect(engine.extractPlatforms(games)).toEqual([
      'PC (Microsoft Windows)',
      'Nintendo Switch',
      'PlayStation 5',
    ]);
  });

  it('applies custom platform display names by platform id for extraction and filtering', () => {
    engine.setPlatformDisplayNames({ '130': 'Switch' });

    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Mario',
        platform: 'Nintendo Switch',
      }),
      makeGame({ igdbGameId: '2', platformIgdbId: 167, title: 'Astro', platform: 'PlayStation 5' }),
    ];

    expect(engine.extractPlatforms(games)).toEqual(['PlayStation 5', 'Switch']);

    const normalizedFilters = engine.normalizeFilters({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['Switch'],
    });

    const filtered = engine.applyFiltersAndSort(games, normalizedFilters, '');
    expect(filtered.map((game) => game.title)).toEqual(['Mario']);
  });

  it('uses canonical custom names for aliased platforms and keeps default platform order ranking', () => {
    engine.setPlatformOrder([
      'Family Computer',
      'Nintendo Entertainment System',
      'Super Famicom',
      'Super Nintendo Entertainment System',
      'Nintendo 64',
    ]);
    engine.setPlatformDisplayNames({
      '99': 'Famicom',
      '18': 'NES',
      '19': 'SNES',
    });

    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 99,
        title: 'JP NES',
        platform: 'Family Computer',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 18,
        title: 'US NES',
        platform: 'Nintendo Entertainment System',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 58,
        title: 'JP SNES',
        platform: 'Super Famicom',
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 19,
        title: 'US SNES',
        platform: 'Super Nintendo Entertainment System',
      }),
      makeGame({ igdbGameId: '5', platformIgdbId: 4, title: 'N64', platform: 'Nintendo 64' }),
    ];

    expect(engine.extractPlatforms(games)).toEqual(['NES', 'SNES', 'Nintendo 64']);

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title)).toEqual([
      'NES',
      'SNES',
      'Nintendo 64',
    ]);
  });

  it('keeps aliased source custom names from splitting canonical destination grouping', () => {
    engine.setPlatformDisplayNames({
      '510': 'e-Reader',
    });

    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 510,
        title: 'Card-e Game',
        platform: 'e-Reader / Card-e Reader',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 24,
        title: 'GBA Game',
        platform: 'Game Boy Advance',
      }),
    ];

    expect(engine.extractPlatforms(games)).toEqual(['Game Boy Advance']);

    const grouped = engine.buildGroupedView(games, 'platform');
    expect(grouped.sections.map((section) => section.title)).toEqual(['Game Boy Advance']);

    const normalizedFilters = engine.normalizeFilters({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['e-Reader'],
    });
    expect(normalizedFilters.platform).toEqual(['Game Boy Advance']);

    const filtered = engine.applyFiltersAndSort(games, normalizedFilters, '');
    expect(filtered.map((game) => game.title).sort()).toEqual(['Card-e Game', 'GBA Game'].sort());
  });

  it('filters by metadata fields, status, rating, and game type', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Target',
        platform: 'Nintendo Switch',
        genres: ['Action'],
        collections: ['Series A'],
        developers: ['Dev A'],
        franchises: ['Franchise A'],
        publishers: ['Pub A'],
        gameType: 'main_game',
        status: 'playing',
        rating: 4,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Other',
        platform: 'Nintendo Switch',
        genres: ['RPG'],
        collections: ['Series B'],
        developers: ['Dev B'],
        franchises: ['Franchise B'],
        publishers: ['Pub B'],
        gameType: 'expansion',
        status: 'completed',
        rating: 5,
      }),
    ];

    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['Nintendo Switch'],
      genres: ['Action'],
      collections: ['Series A'],
      developers: ['Dev A'],
      franchises: ['Franchise A'],
      publishers: ['Pub A'],
      gameTypes: ['main_game'],
      statuses: ['playing'],
      ratings: [4],
    };

    const result = engine.applyFiltersAndSort(games, filters, '');
    expect(result.map((game) => game.title)).toEqual(['Target']);
  });

  it('filters to games currently on discount', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Discounted By Amount',
        listType: 'wishlist',
        priceAmount: 10,
        priceRegularAmount: 20,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Discounted By Percent',
        listType: 'wishlist',
        priceDiscountPercent: 15,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Full Price',
        listType: 'wishlist',
        priceAmount: 20,
        priceRegularAmount: 20,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Free Game',
        listType: 'wishlist',
        priceIsFree: true,
        priceDiscountPercent: 15,
      }),
      makeGame({
        igdbGameId: '5',
        platformIgdbId: 130,
        title: 'No Pricing',
        listType: 'wishlist',
      }),
    ];

    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      discounted: true,
    };

    const result = engine.applyFiltersAndSort(games, filters, '');
    expect(result.map((game) => game.title).sort()).toEqual(
      ['Discounted By Amount', 'Discounted By Percent'].sort()
    );
  });

  it('filters wishlist games by release status relative to the local date', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 5, 15, 12));

    try {
      const games: GameEntry[] = [
        makeGame({
          igdbGameId: '1',
          platformIgdbId: 130,
          title: 'Past',
          listType: 'wishlist',
          releaseDate: '2020-01-01T00:00:00.000Z',
        }),
        makeGame({
          igdbGameId: '2',
          platformIgdbId: 130,
          title: 'Today',
          listType: 'wishlist',
          releaseDate: '2026-06-15',
        }),
        makeGame({
          igdbGameId: '3',
          platformIgdbId: 130,
          title: 'Tomorrow',
          listType: 'wishlist',
          releaseDate: '2026-06-16',
        }),
        makeGame({
          igdbGameId: '4',
          platformIgdbId: 130,
          title: 'Undated',
          listType: 'wishlist',
          releaseDate: null,
        }),
        makeGame({
          igdbGameId: '5',
          platformIgdbId: 130,
          title: 'Malformed',
          listType: 'wishlist',
          releaseDate: 'not-a-date',
        }),
        makeGame({
          igdbGameId: '6',
          platformIgdbId: 130,
          title: 'Collection Future',
          listType: 'collection',
          releaseDate: '2027-01-01',
        }),
      ];
      const titlesFor = (releaseStatus: GameListFilters['releaseStatus']): string[] =>
        engine
          .applyFiltersAndSort(games, { ...DEFAULT_GAME_LIST_FILTERS, releaseStatus }, '')
          .map((game) => game.title);

      expect(titlesFor('released')).toEqual(['Collection Future', 'Past', 'Today']);
      expect(titlesFor('unreleased')).toEqual([
        'Collection Future',
        'Malformed',
        'Tomorrow',
        'Undated',
      ]);
      expect(titlesFor('all')).toHaveLength(games.length);
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters Collection games by whether they have a copy that counts', () => {
    const source = (status: string) => [
      { source: 'launchbox', entryId: 'lb', title: 'X', kind: 'nas', label: 'LaunchBox', status },
    ];
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Manual',
        copies: [{ locationId: 'psp', addedAt: 'x' }],
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'LaunchBox',
        sourceCopies: source('present') as never,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Missing file',
        sourceCopies: source('fileMissing') as never,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 46,
        title: 'Vita emulated',
        sourceCopies: source('present') as never,
      }),
      makeGame({ igdbGameId: '5', platformIgdbId: 130, title: 'Nothing' }),
      makeGame({ igdbGameId: '6', platformIgdbId: 130, title: 'Wishlist', listType: 'wishlist' }),
    ];
    const titlesFor = (copyStatus: GameListFilters['copyStatus']): string[] =>
      engine
        .applyFiltersAndSort(games, { ...DEFAULT_GAME_LIST_FILTERS, copyStatus }, '')
        .map((game) => game.title);

    engine.setManualOnlyPlatformIds([46]);
    expect(titlesFor('hasCopy')).toEqual(['LaunchBox', 'Manual', 'Wishlist']);
    expect(titlesFor('noCopy')).toEqual(['Missing file', 'Nothing', 'Vita emulated', 'Wishlist']);
    expect(titlesFor('all')).toHaveLength(games.length);

    // Turning a platform manual-only off lets its LaunchBox copies count again.
    engine.setManualOnlyPlatformIds([]);
    expect(titlesFor('hasCopy')).toEqual(['LaunchBox', 'Manual', 'Vita emulated', 'Wishlist']);
  });

  it('filters Collection games by copy location, counting only automatic copies that count', () => {
    const copy = (kind: string, status = 'present') => ({
      source: 'launchbox',
      entryId: `lb-${kind}`,
      title: 'X',
      kind,
      label: kind,
      status,
    });
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 38,
        title: 'On PSP',
        copies: [{ locationId: 'psp', addedAt: 'x' }],
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'NAS file',
        sourceCopies: [copy('nas')] as never,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'NAS missing',
        sourceCopies: [copy('nas', 'fileMissing')] as never,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 6,
        title: 'Steam',
        sourceCopies: [copy('store', 'owned')] as never,
      }),
      makeGame({ igdbGameId: '5', platformIgdbId: 130, title: 'Wishlist', listType: 'wishlist' }),
    ];
    const titlesFor = (copyLocations: string[]): string[] =>
      engine
        .applyFiltersAndSort(games, { ...DEFAULT_GAME_LIST_FILTERS, copyLocations }, '')
        .map((game) => game.title);

    engine.setManualOnlyPlatformIds([]);
    expect(titlesFor(['psp'])).toEqual(['On PSP', 'Wishlist']);
    expect(titlesFor(['auto:nas'])).toEqual(['NAS file', 'Wishlist']);
    expect(titlesFor(['psp', 'auto:store'])).toEqual(['On PSP', 'Steam', 'Wishlist']);
    expect(titlesFor([])).toHaveLength(games.length);
  });

  it('re-evaluates release status when the local date rolls over', () => {
    vi.useFakeTimers();

    try {
      const games: GameEntry[] = [
        makeGame({
          igdbGameId: '1',
          platformIgdbId: 130,
          title: 'Launch Day',
          listType: 'wishlist',
          releaseDate: '2026-06-15',
        }),
      ];
      const released: GameListFilters = { ...DEFAULT_GAME_LIST_FILTERS, releaseStatus: 'released' };
      const unreleased: GameListFilters = {
        ...DEFAULT_GAME_LIST_FILTERS,
        releaseStatus: 'unreleased',
      };

      vi.setSystemTime(new Date(2026, 5, 14, 23, 59, 59));
      expect(engine.applyFiltersAndSort(games, released, '')).toEqual([]);
      expect(engine.applyFiltersAndSort(games, unreleased, '')).toHaveLength(1);

      vi.setSystemTime(new Date(2026, 5, 15, 0, 0, 1));
      expect(engine.applyFiltersAndSort(games, released, '')).toHaveLength(1);
      expect(engine.applyFiltersAndSort(games, unreleased, '')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('excludes games that match exclusion filters', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Excluded By Tag',
        tags: [{ id: 1, name: 'Backlog', color: '#fff' }],
        genres: ['Action'],
        status: 'playing',
        gameType: 'main_game',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Excluded By None Status',
        tags: [],
        genres: ['RPG'],
        status: null,
        gameType: 'expansion',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 6,
        title: 'Allowed',
        tags: [{ id: 2, name: 'Favorite', color: '#000' }],
        genres: ['Strategy'],
        status: 'completed',
        gameType: 'season',
        platform: 'PC (Microsoft Windows)',
      }),
    ];
    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      excludedPlatform: ['Nintendo Switch'],
      excludedGenres: ['Action'],
      excludedStatuses: ['playing'],
      excludedTags: ['Backlog'],
      excludedGameTypes: ['expansion'],
    };

    const result = engine.applyFiltersAndSort(games, filters, '');
    expect(result.map((game) => game.title)).toEqual(['Allowed']);
  });

  it('strips legacy none exclusion values during normalization', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'No Status No Tags',
        status: null,
        tags: [],
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Playing With Tag',
        status: 'playing',
        tags: [{ id: 1, name: 'Backlog', color: '#fff' }],
      }),
    ];
    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      excludedStatuses: ['none', 'playing'],
      excludedTags: [noneTagFilterValue, 'Backlog'],
    };
    const normalizedFilters = engine.normalizeFilters(filters);

    const result = engine.applyFiltersAndSort(games, normalizedFilters, '');
    expect(result.map((game) => game.title)).toEqual(['No Status No Tags']);
  });

  it('supports none status and none rating filters', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'No Data',
        status: null,
        rating: null,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Has Data',
        status: 'playing',
        rating: 3,
      }),
    ];

    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      statuses: ['none'],
      ratings: ['none'],
    };

    const result = engine.applyFiltersAndSort(games, filters, '');
    expect(result.map((game) => game.title)).toEqual(['No Data']);
  });

  it('supports half-step rating filters', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Half Step Match',
        rating: 4.5,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Whole Step',
        rating: 4,
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        ratings: [4.5],
      },
      ''
    );
    expect(result.map((game) => game.title)).toEqual(['Half Step Match']);
  });

  it('filters by compatibility status, excluding games with no compat data', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 21,
        title: 'Perfect Game',
        compatStatus: 'perfect',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 21,
        title: 'Playable Game',
        compatStatus: 'playable',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 21,
        title: 'Incomplete Game',
        compatStatus: 'incomplete',
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'No Compat Data',
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        compatibility: ['perfect', 'playable'],
      },
      ''
    );

    expect(result.map((game) => game.title).sort()).toEqual(['Perfect Game', 'Playable Game']);
  });

  it('filters by "guaranteed" compatibility for games on untracked platforms', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 21,
        title: 'Perfect Game',
        compatStatus: 'perfect',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Untracked Platform Game',
      }),
    ];

    const guaranteedOnly = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        compatibility: ['guaranteed'],
      },
      ''
    );
    expect(guaranteedOnly.map((game) => game.title)).toEqual(['Untracked Platform Game']);

    const trackedOnly = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        compatibility: ['perfect', 'playable'],
      },
      ''
    );
    expect(trackedOnly.map((game) => game.title)).toEqual(['Perfect Game']);
  });

  it('excludes games with an invalid/unknown platform from "guaranteed" compatibility', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 0,
        title: 'Invalid Platform Game',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Untracked Platform Game',
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        compatibility: ['guaranteed'],
      },
      ''
    );

    expect(result.map((game) => game.title)).toEqual(['Untracked Platform Game']);
  });

  it('excludes games matching the excluded compatibility filter', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 21,
        title: 'Perfect Game',
        compatStatus: 'perfect',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 21,
        title: 'Incomplete Game',
        compatStatus: 'incomplete',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Untracked Platform Game',
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        excludedCompatibility: ['incomplete'],
      },
      ''
    );

    expect(result.map((game) => game.title).sort()).toEqual([
      'Perfect Game',
      'Untracked Platform Game',
    ]);

    const guaranteedExcluded = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        excludedCompatibility: ['guaranteed'],
      },
      ''
    );

    expect(guaranteedExcluded.map((game) => game.title).sort()).toEqual([
      'Incomplete Game',
      'Perfect Game',
    ]);
  });

  it('filters by release date range and search query', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Super Mario',
        releaseDate: '2020-01-10T00:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Metroid Prime',
        releaseDate: '2022-05-15T00:00:00.000Z',
      }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'Zelda', releaseDate: null }),
    ];

    const filters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      releaseDateFrom: '2020-01-01',
      releaseDateTo: '2021-12-31',
    };

    const result = engine.applyFiltersAndSort(games, filters, '  mario  ');
    expect(result.map((game) => game.title)).toEqual(['Super Mario']);
  });

  it('matches search queries with diacritic-insensitive normalization', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'Pokémon Emerald' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Metroid Prime' }),
    ];

    const result = engine.applyFiltersAndSort(games, DEFAULT_GAME_LIST_FILTERS, 'pokemon');
    expect(result.map((game) => game.title)).toEqual(['Pokémon Emerald']);
  });

  it('sorts by title and ignores leading articles', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'The Last Game' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'A Better Game' }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'Final Game' }),
    ];

    const result = engine.applyFiltersAndSort(games, DEFAULT_GAME_LIST_FILTERS, '');
    expect(result.map((game) => game.title)).toEqual([
      'A Better Game',
      'Final Game',
      'The Last Game',
    ]);
  });

  it('sorts by platform with title fallback', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'B Game', platform: 'Switch' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 6, title: 'C Game', platform: 'PC' }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'A Game', platform: 'Switch' }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'platform',
        sortDirection: 'asc',
      },
      ''
    );

    expect(result.map((game) => `${game.platform}:${game.title}`)).toEqual([
      'PC:C Game',
      'Switch:B Game',
      'Switch:A Game',
    ]);
  });

  it('sorts by hltb using row fallback order and treats missing values as less-than', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'No HLTB' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Main', hltbMainHours: 8 }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Main+Extra',
        hltbMainHours: 0,
        hltbMainExtraHours: 12,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Completionist',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: 15,
      }),
      makeGame({ igdbGameId: '5', platformIgdbId: 130, title: 'Zero Main', hltbMainHours: 0 }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'hltb',
        sortDirection: 'asc',
      },
      ''
    );
    expect(asc.map((game) => game.title)).toEqual([
      'No HLTB',
      'Zero Main',
      'Main',
      'Main+Extra',
      'Completionist',
    ]);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'hltb',
        sortDirection: 'desc',
      },
      ''
    );
    expect(desc.map((game) => game.title)).toEqual([
      'Completionist',
      'Main+Extra',
      'Main',
      'Zero Main',
      'No HLTB',
    ]);
  });

  it('sorts by price and always keeps missing price last', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 6, title: 'No Price' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 6, title: 'Priced High', priceAmount: 59.9 }),
      makeGame({ igdbGameId: '3', platformIgdbId: 6, title: 'Priced Low', priceAmount: 19.9 }),
      makeGame({ igdbGameId: '4', platformIgdbId: 6, title: 'Free', priceIsFree: true }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'price',
        sortDirection: 'asc',
      },
      ''
    );
    expect(asc.map((game) => game.title)).toEqual([
      'Free',
      'Priced Low',
      'Priced High',
      'No Price',
    ]);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'price',
        sortDirection: 'desc',
      },
      ''
    );
    expect(desc.map((game) => game.title)).toEqual([
      'Priced High',
      'Priced Low',
      'Free',
      'No Price',
    ]);
  });

  it('uses title fallback when effective hltb values are equal or both missing', () => {
    const equalNumeric: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Bravo',
        hltbMainHours: null,
        hltbMainExtraHours: 10,
      }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Alpha', hltbMainHours: 10 }),
    ];

    const sortedEqualNumeric = engine.applyFiltersAndSort(
      equalNumeric,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'hltb',
        sortDirection: 'asc',
      },
      ''
    );
    expect(sortedEqualNumeric.map((game) => game.title)).toEqual(['Alpha', 'Bravo']);

    const equalMissing: GameEntry[] = [
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'B Missing', hltbMainHours: null }),
      makeGame({ igdbGameId: '4', platformIgdbId: 130, title: 'A Missing', hltbMainHours: null }),
    ];

    const sortedEqualMissing = engine.applyFiltersAndSort(
      equalMissing,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'hltb',
        sortDirection: 'asc',
      },
      ''
    );
    expect(sortedEqualMissing.map((game) => game.title)).toEqual(['B Missing', 'A Missing']);
  });

  it('sorts by metacritic and always keeps missing scores last in both directions', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'No Score' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'High', metacriticScore: 90 }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'Mid', metacriticScore: 70 }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Invalid',
        metacriticScore: 101,
      }),
      makeGame({ igdbGameId: '5', platformIgdbId: 130, title: 'Low', metacriticScore: 45 }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'asc',
      },
      ''
    );
    expect(asc.map((game) => game.title)).toEqual(['Low', 'Mid', 'High', 'Invalid', 'No Score']);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'desc',
      },
      ''
    );
    expect(desc.map((game) => game.title)).toEqual(['High', 'Mid', 'Low', 'Invalid', 'No Score']);

    const equalScores = engine.applyFiltersAndSort(
      [
        makeGame({ igdbGameId: '6', platformIgdbId: 130, title: 'Beta', metacriticScore: 70 }),
        makeGame({ igdbGameId: '7', platformIgdbId: 130, title: 'Alpha', metacriticScore: 70 }),
      ],
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'asc',
      },
      ''
    );
    expect(equalScores.map((game) => game.title)).toEqual(['Alpha', 'Beta']);
  });

  it('sorts MobyGames 0–10 scale reviewScore correctly against Metacritic 0–100 scores', () => {
    const games: GameEntry[] = [
      // MobyGames score on 0–10 scale (8.8 → equivalent to 88/100)
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Moby High',
        reviewScore: 8.8,
        reviewSource: 'mobygames',
      }),
      // Metacritic score on 0–100 scale
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Meta Mid',
        reviewScore: 70,
        reviewSource: 'metacritic',
      }),
      // MobyGames score on 0–100 scale (already normalized)
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Moby Norm',
        reviewScore: 88,
        reviewSource: 'mobygames',
      }),
      // No review score
      makeGame({ igdbGameId: '4', platformIgdbId: 130, title: 'No Score' }),
    ];

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'desc',
      },
      ''
    );
    // Moby High (8.8 → 88) and Moby Norm (88) tie, Meta Mid (70) is lower, No Score last
    expect(desc.map((game) => game.title)).toEqual([
      'Moby High',
      'Moby Norm',
      'Meta Mid',
      'No Score',
    ]);

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'asc',
      },
      ''
    );
    expect(asc.map((game) => game.title)).toEqual([
      'Meta Mid',
      'Moby High',
      'Moby Norm',
      'No Score',
    ]);
  });

  it('does not scale MobyGames critic_score ≤10 on 0–100 scale when mobyScore differs', () => {
    const games: GameEntry[] = [
      // critic_score=10 on 0–100 scale; mobyScore=1.0 differs → should NOT scale (stays at 10)
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Low Critic',
        reviewScore: 10,
        reviewSource: 'mobygames',
        mobyScore: 1.0,
      }),
      // moby_score=8.0 on 0–10 scale; reviewScore matches mobyScore → scales to 80
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'High Moby',
        reviewScore: 8.0,
        reviewSource: 'mobygames',
        mobyScore: 8.0,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Mid Normal',
        reviewScore: 50,
        reviewSource: 'metacritic',
      }),
    ];

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'desc',
      },
      ''
    );
    // High Moby (8.0 → 80) > Mid Normal (50) > Low Critic (10, not scaled to 100)
    expect(desc.map((game) => game.title)).toEqual(['High Moby', 'Mid Normal', 'Low Critic']);
  });

  it('does not scale metacriticScore fallback when reviewScore is null', () => {
    const games: GameEntry[] = [
      // reviewScore is null, falls back to metacriticScore — should NOT scale even if reviewSource is mobygames
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Fallback',
        reviewScore: null,
        reviewSource: 'mobygames',
        metacriticScore: 75,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Normal',
        reviewScore: 80,
        reviewSource: 'metacritic',
      }),
    ];

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'metacritic',
        sortDirection: 'desc',
      },
      ''
    );
    expect(desc.map((game) => game.title)).toEqual(['Normal', 'Fallback']);
  });

  it('sorts by TAS using HLTB fallback hierarchy and falls back to completion-time/review tiers', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Main',
        releaseDate: '2020-01-01',
        reviewScore: 80,
        reviewSource: 'metacritic',
        hltbMainHours: 10,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Main+Extra',
        releaseDate: '2020-01-01',
        reviewScore: 80,
        reviewSource: 'metacritic',
        hltbMainHours: null,
        hltbMainExtraHours: 5,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Completionist',
        releaseDate: '2020-01-01',
        reviewScore: 80,
        reviewSource: 'metacritic',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: 2,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Moby',
        releaseDate: '2020-01-01',
        reviewScore: 8.5,
        reviewSource: 'mobygames',
        mobyScore: 8.5,
        hltbMainHours: 10,
      }),
      makeGame({
        igdbGameId: '5',
        platformIgdbId: 130,
        title: 'No Hours',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
      }),
      makeGame({
        igdbGameId: '6',
        platformIgdbId: 130,
        title: 'No Score',
        releaseDate: '2020-01-01',
        reviewScore: null,
        hltbMainHours: 10,
      }),
    ];

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'tas',
        sortDirection: 'desc',
      },
      '',
      20
    );
    // 'No Score' has HLTB only (tier 2) and 'No Hours' has review only (tier 3), so
    // tier order places 'No Score' before 'No Hours' regardless of direction.
    expect(desc.map((game) => game.title)).toEqual([
      'Completionist',
      'Moby',
      'Main+Extra',
      'Main',
      'No Score',
      'No Hours',
    ]);

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'tas',
        sortDirection: 'asc',
      },
      '',
      20
    );
    expect(asc.map((game) => game.title)).toEqual([
      'Main',
      'Main+Extra',
      'Moby',
      'Completionist',
      'No Score',
      'No Hours',
    ]);
  });

  it('groups TAS sort into fixed tiers by data completeness, unaffected by direction', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Full Data',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: 10,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Hltb Only',
        releaseDate: '2020-01-01',
        reviewScore: null,
        hltbMainHours: 15,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Review Only',
        releaseDate: '2020-01-01',
        reviewScore: 70,
        reviewSource: 'metacritic',
        hltbMainHours: null,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'No Data',
        releaseDate: '2019-01-01',
        reviewScore: null,
        hltbMainHours: null,
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'tas', sortDirection: 'asc' },
      '',
      20
    );
    expect(asc.map((game) => game.title)).toEqual([
      'Full Data',
      'Hltb Only',
      'Review Only',
      'No Data',
    ]);

    const desc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'tas', sortDirection: 'desc' },
      '',
      20
    );
    // Tier order (1-4) is fixed regardless of direction; only within-tier ordering flips.
    // Since each tier here has exactly one game, the tier order is identical to asc.
    expect(desc.map((game) => game.title)).toEqual([
      'Full Data',
      'Hltb Only',
      'Review Only',
      'No Data',
    ]);
  });

  it('forces TAS games with unknown or future release dates into the release-date tier', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Fully Qualified Past',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: 10,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Fully Qualified Future',
        releaseDate: '2999-01-01',
        reviewScore: 95,
        reviewSource: 'metacritic',
        hltbMainHours: 8,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Fully Qualified Unknown',
        releaseDate: null,
        reviewScore: 92,
        reviewSource: 'metacritic',
        hltbMainHours: 9,
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'tas', sortDirection: 'asc' },
      '',
      20
    );

    // Only the past-dated game qualifies for tier 1; future/unknown dates are forced
    // into the release-date tier and sorted chronologically, with unknown last.
    expect(asc.map((game) => game.title)).toEqual([
      'Fully Qualified Past',
      'Fully Qualified Future',
      'Fully Qualified Unknown',
    ]);
  });

  it('sorts the TAS release-date fallback tier chronologically with unknown dates always last', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Unknown Date',
        releaseDate: null,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Far Future',
        releaseDate: '2999-06-01',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Near Future',
        releaseDate: '2999-01-01',
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'tas', sortDirection: 'asc' },
      '',
      20
    );
    expect(asc.map((game) => game.title)).toEqual(['Near Future', 'Far Future', 'Unknown Date']);

    const desc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'tas', sortDirection: 'desc' },
      '',
      20
    );
    // Direction reverses known-date ordering, but unknown dates stay pinned last.
    expect(desc.map((game) => game.title)).toEqual(['Far Future', 'Near Future', 'Unknown Date']);
  });

  it('sorts by PTAS using price penalty and falls back to TAS tier when price is missing', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Short Premium',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 85,
        reviewSource: 'metacritic',
        hltbMainHours: 5,
        priceAmount: 59.99,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Long Cheap',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: 20,
        priceAmount: 9.99,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Balanced',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 88,
        reviewSource: 'metacritic',
        hltbMainHours: 8,
        priceAmount: 19.99,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'No Price',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 95,
        reviewSource: 'metacritic',
        hltbMainHours: 3,
        priceAmount: null,
      }),
    ];

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'ptas',
        sortDirection: 'desc',
      },
      '',
      20,
      10
    );

    // Short Premium/Long Cheap/Balanced all have price+review+HLTB (tier 1, ranked by PTAS).
    // No Price has review+HLTB but no price, so it falls to tier 3 (ranked by TAS) and
    // therefore always sorts after every tier-1 game, regardless of direction.
    expect(desc.map((game) => game.title)).toEqual([
      'Long Cheap',
      'Balanced',
      'Short Premium',
      'No Price',
    ]);
  });

  it('groups PTAS sort into fixed tiers by data completeness, unaffected by direction', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Full Data',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: 10,
        priceAmount: 20,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Price Only',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: null,
        hltbMainHours: null,
        priceAmount: 15,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Review And Hltb',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 80,
        reviewSource: 'metacritic',
        hltbMainHours: 12,
        priceAmount: null,
      }),
      makeGame({
        igdbGameId: '4',
        platformIgdbId: 130,
        title: 'Review Only',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 70,
        reviewSource: 'metacritic',
        hltbMainHours: null,
        priceAmount: null,
      }),
      makeGame({
        igdbGameId: '5',
        platformIgdbId: 130,
        title: 'No Data',
        listType: 'wishlist',
        releaseDate: '2019-01-01',
        reviewScore: null,
        hltbMainHours: null,
        priceAmount: null,
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'ptas', sortDirection: 'asc' },
      '',
      20,
      10
    );
    expect(asc.map((game) => game.title)).toEqual([
      'Full Data',
      'Price Only',
      'Review And Hltb',
      'Review Only',
      'No Data',
    ]);

    const desc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'ptas', sortDirection: 'desc' },
      '',
      20,
      10
    );
    // Tier order (1-5) is fixed regardless of direction; only within-tier ordering flips.
    // Since each tier here has exactly one game, the tier order is identical to asc.
    expect(desc.map((game) => game.title)).toEqual([
      'Full Data',
      'Price Only',
      'Review And Hltb',
      'Review Only',
      'No Data',
    ]);
  });

  it('forces PTAS games with unknown or future release dates into the release-date tier', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Fully Qualified Past',
        listType: 'wishlist',
        releaseDate: '2020-01-01',
        reviewScore: 90,
        reviewSource: 'metacritic',
        hltbMainHours: 10,
        priceAmount: 20,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Fully Qualified Future',
        listType: 'wishlist',
        releaseDate: '2999-01-01',
        reviewScore: 95,
        reviewSource: 'metacritic',
        hltbMainHours: 8,
        priceAmount: 30,
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Fully Qualified Unknown',
        listType: 'wishlist',
        releaseDate: null,
        reviewScore: 92,
        reviewSource: 'metacritic',
        hltbMainHours: 9,
        priceAmount: 25,
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'ptas', sortDirection: 'asc' },
      '',
      20,
      10
    );

    // Only the past-dated game qualifies for tier 1; future/unknown dates are forced
    // into the release-date tier and sorted chronologically, with unknown last.
    expect(asc.map((game) => game.title)).toEqual([
      'Fully Qualified Past',
      'Fully Qualified Future',
      'Fully Qualified Unknown',
    ]);
  });

  it('sorts the PTAS release-date fallback tier chronologically with unknown dates always last', () => {
    enableTasFeature();
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Unknown Date',
        listType: 'wishlist',
        releaseDate: null,
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Far Future',
        listType: 'wishlist',
        releaseDate: '2999-06-01',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Near Future',
        listType: 'wishlist',
        releaseDate: '2999-01-01',
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'ptas', sortDirection: 'asc' },
      '',
      20,
      10
    );
    expect(asc.map((game) => game.title)).toEqual(['Near Future', 'Far Future', 'Unknown Date']);

    const desc = engine.applyFiltersAndSort(
      games,
      { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'ptas', sortDirection: 'desc' },
      '',
      20,
      10
    );
    // Direction reverses known-date ordering, but unknown dates stay pinned last.
    expect(desc.map((game) => game.title)).toEqual(['Far Future', 'Near Future', 'Unknown Date']);
  });

  it('reuses cached non-PTAS sorts when only price preference changes', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Bravo',
        reviewScore: 80,
        reviewSource: 'metacritic',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Alpha',
        reviewScore: 90,
        reviewSource: 'metacritic',
      }),
    ];

    const firstResult = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'review',
        sortDirection: 'desc',
      },
      '',
      20,
      10
    );

    const secondResult = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'review',
        sortDirection: 'desc',
      },
      '',
      20,
      30
    );

    expect(secondResult).toBe(firstResult);
  });

  it('uses title fallback when TAS values are equal', () => {
    enableTasFeature();
    const result = engine.applyFiltersAndSort(
      [
        makeGame({
          igdbGameId: '1',
          platformIgdbId: 130,
          title: 'Beta',
          releaseDate: '2020-01-01',
          reviewScore: 80,
          reviewSource: 'metacritic',
          hltbMainHours: 10,
        }),
        makeGame({
          igdbGameId: '2',
          platformIgdbId: 130,
          title: 'Alpha',
          releaseDate: '2020-01-01',
          reviewScore: 80,
          reviewSource: 'metacritic',
          hltbMainHours: 10,
        }),
      ],
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'tas',
        sortDirection: 'desc',
      },
      '',
      20
    );

    expect(result.map((game) => game.title)).toEqual(['Alpha', 'Beta']);
  });

  it('sorts by createdAt and handles invalid timestamps', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Old',
        createdAt: '2020-01-01T00:00:00.000Z',
      }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Invalid', createdAt: 'not-a-date' }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'New',
        createdAt: '2023-01-01T00:00:00.000Z',
      }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'createdAt',
        sortDirection: 'asc',
      },
      ''
    );

    expect(result.map((game) => game.title)).toEqual(['Old', 'New', 'Invalid']);
  });

  it('sorts by releaseDate and supports descending order', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'No Date', releaseDate: null }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Early',
        releaseDate: '2000-01-01T00:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Late',
        releaseDate: '2020-01-01T00:00:00.000Z',
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'asc',
      },
      ''
    );
    expect(asc.map((game) => game.title)).toEqual(['Early', 'Late', 'No Date']);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'desc',
      },
      ''
    );
    expect(desc.map((game) => game.title)).toEqual(['Late', 'Early', 'No Date']);
  });

  it('builds grouped view for tag and releaseYear with fallback buckets', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Tagged',
        releaseYear: 2020,
        tags: [{ id: 1, name: 'Tag A', color: '#fff' }],
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Untagged',
        releaseYear: null,
        tags: [],
      }),
    ];

    const byTag = engine.buildGroupedView(games, 'tag');
    expect(byTag.sections.map((section) => section.title)).toEqual(['[No Tag]', 'Tag A']);

    const byYear = engine.buildGroupedView(games, 'releaseYear');
    expect(byYear.sections.map((section) => section.title)).toEqual(['[No Release Year]', '2020']);
  });

  it('returns non-grouped view when groupBy is none', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'A' }),
      makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'B' }),
    ];

    const grouped = engine.buildGroupedView(games, 'none');
    expect(grouped.grouped).toBe(false);
    expect(grouped.sections).toHaveLength(1);
    expect(grouped.sections[0].title).toBe('All Games');
  });

  it('uses title fallback for createdAt sort when timestamps are equal or invalid', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'The Same',
        createdAt: '2020-01-01T00:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Same',
        createdAt: '2020-01-01T00:00:00.000Z',
      }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'B Invalid', createdAt: 'bad-date' }),
      makeGame({ igdbGameId: '4', platformIgdbId: 130, title: 'A Invalid', createdAt: 'bad-date' }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'createdAt',
        sortDirection: 'asc',
      },
      ''
    );

    expect(result.map((game) => game.title)).toEqual([
      'Same',
      'The Same',
      'B Invalid',
      'A Invalid',
    ]);
  });

  it('uses releaseDate right-date branch and title fallback for missing dates', () => {
    const games: GameEntry[] = [
      makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'No Date B', releaseDate: null }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Has Date',
        releaseDate: '2021-01-01T00:00:00.000Z',
      }),
      makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'No Date A', releaseDate: null }),
    ];

    const result = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'asc',
      },
      ''
    );

    expect(result.map((game) => game.title)).toEqual(['Has Date', 'No Date A', 'No Date B']);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'desc',
      },
      ''
    );

    expect(desc.map((game) => game.title)).toEqual(['Has Date', 'No Date A', 'No Date B']);
  });

  it('breaks same-day releaseDate ties by title in both directions', () => {
    const games: GameEntry[] = [
      makeGame({
        igdbGameId: '1',
        platformIgdbId: 130,
        title: 'Same Day B',
        releaseDate: '2021-01-01T18:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '2',
        platformIgdbId: 130,
        title: 'Older',
        releaseDate: '2019-01-01T00:00:00.000Z',
      }),
      makeGame({
        igdbGameId: '3',
        platformIgdbId: 130,
        title: 'Same Day A',
        releaseDate: '2021-01-01T00:00:00.000Z',
      }),
      makeGame({ igdbGameId: '4', platformIgdbId: 130, title: 'Malformed', releaseDate: '2021' }),
      makeGame({
        igdbGameId: '5',
        platformIgdbId: 130,
        title: 'Not A Date',
        releaseDate: 'not-a-date',
      }),
    ];

    const asc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'asc',
      },
      ''
    );

    expect(asc.map((game) => game.title)).toEqual([
      'Older',
      'Same Day A',
      'Same Day B',
      'Malformed',
      'Not A Date',
    ]);

    const desc = engine.applyFiltersAndSort(
      games,
      {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate',
        sortDirection: 'desc',
      },
      ''
    );

    expect(desc.map((game) => game.title)).toEqual([
      'Same Day A',
      'Same Day B',
      'Older',
      'Malformed',
      'Not A Date',
    ]);
  });

  it('sorts releasing soon as upcoming, then undated, then released, relative to today', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

    try {
      const games: GameEntry[] = [
        makeGame({ igdbGameId: '1', platformIgdbId: 130, title: 'Old', releaseDate: '2020-01-01' }),
        makeGame({ igdbGameId: '2', platformIgdbId: 130, title: 'Far', releaseDate: '2027-03-01' }),
        makeGame({ igdbGameId: '3', platformIgdbId: 130, title: 'Undated B', releaseDate: null }),
        makeGame({
          igdbGameId: '4',
          platformIgdbId: 130,
          title: 'Yesterday',
          releaseDate: '2026-06-14T23:00:00.000Z',
        }),
        makeGame({
          igdbGameId: '5',
          platformIgdbId: 130,
          title: 'Today',
          releaseDate: '2026-06-15T00:00:00.000Z',
        }),
        makeGame({ igdbGameId: '6', platformIgdbId: 130, title: 'Malformed', releaseDate: '2027' }),
        makeGame({
          igdbGameId: '9',
          platformIgdbId: 130,
          title: 'Impossible Date',
          releaseDate: '2026-99-99',
        }),
        makeGame({
          igdbGameId: '10',
          platformIgdbId: 130,
          title: 'Not A Leap Day',
          releaseDate: '2027-02-29',
        }),
        makeGame({
          igdbGameId: '11',
          platformIgdbId: 130,
          title: 'Leap Day',
          releaseDate: '2028-02-29',
        }),
        makeGame({
          igdbGameId: '7',
          platformIgdbId: 130,
          title: 'Next Week B',
          releaseDate: '2026-06-22',
        }),
        makeGame({
          igdbGameId: '8',
          platformIgdbId: 130,
          title: 'Next Week A',
          releaseDate: '2026-06-22',
        }),
      ];
      const expected = [
        'Today',
        'Next Week A',
        'Next Week B',
        'Far',
        'Leap Day',
        'Impossible Date',
        'Malformed',
        'Not A Leap Day',
        'Undated B',
        'Yesterday',
        'Old',
      ];

      const asc = engine.applyFiltersAndSort(
        games,
        { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'releasingSoon', sortDirection: 'asc' },
        ''
      );
      expect(asc.map((game) => game.title)).toEqual(expected);

      const desc = engine.applyFiltersAndSort(
        games,
        { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'releasingSoon', sortDirection: 'desc' },
        ''
      );
      expect(desc.map((game) => game.title)).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-sorts releasing soon when the current date changes', () => {
    vi.useFakeTimers();

    try {
      const games: GameEntry[] = [
        makeGame({
          igdbGameId: '1',
          platformIgdbId: 130,
          title: 'June',
          releaseDate: '2026-06-20',
        }),
        makeGame({
          igdbGameId: '2',
          platformIgdbId: 130,
          title: 'July',
          releaseDate: '2026-07-20',
        }),
      ];
      const filters = { ...DEFAULT_GAME_LIST_FILTERS, sortField: 'releasingSoon' as const };

      vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
      expect(engine.applyFiltersAndSort(games, filters, '').map((game) => game.title)).toEqual([
        'June',
        'July',
      ]);

      vi.setSystemTime(new Date('2026-06-21T12:00:00.000Z'));
      expect(engine.applyFiltersAndSort(games, filters, '').map((game) => game.title)).toEqual([
        'July',
        'June',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('priority', () => {
    const game = (title: string, partial: Partial<GameEntry> = {}): GameEntry =>
      makeGame({ igdbGameId: title, platformIgdbId: 130, title, ...partial });
    const games = [
      game('Unset'),
      game('Low', { priority: 'low' }),
      game('High B', { priority: 'high' }),
      game('Done', { priority: 'high', status: 'completed' }),
      game('Medium', { priority: 'medium' }),
      game('High A', { priority: 'high' }),
      game('Dropped', { priority: 'high', status: 'dropped' }),
    ];
    const titles = (filters: Partial<GameListFilters>): string[] =>
      engine
        .applyFiltersAndSort(games, { ...DEFAULT_GAME_LIST_FILTERS, ...filters }, '')
        .map((entry) => entry.title);

    it('sorts either way with unset, completed and dropped games last', () => {
      expect(titles({ sortField: 'priority', sortDirection: 'desc' })).toEqual([
        'High A',
        'High B',
        'Medium',
        'Low',
        'Done',
        'Dropped',
        'Unset',
      ]);
      expect(titles({ sortField: 'priority', sortDirection: 'asc' })).toEqual([
        'Low',
        'Medium',
        'High A',
        'High B',
        'Done',
        'Dropped',
        'Unset',
      ]);
    });

    it('filters by level, with none matching every game without an effective priority', () => {
      expect(titles({ priorities: ['high'] })).toEqual(['High A', 'High B']);
      expect(titles({ priorities: ['none'] })).toEqual(['Done', 'Dropped', 'Unset']);
      expect(titles({ priorities: ['low', 'none'] })).toEqual(['Done', 'Dropped', 'Low', 'Unset']);
    });

    it('normalizes the filter', () => {
      const normalized = engine.normalizeFilters({
        ...DEFAULT_GAME_LIST_FILTERS,
        priorities: ['high', 'high', 'max' as never],
      });
      expect(normalized.priorities).toEqual(['high']);
    });

    it('groups highest first with no priority at the end, keeping the sort within groups', () => {
      const view = engine.buildGroupedView(games, 'priority');

      expect(
        view.sections.map((section) => [section.title, section.games.map((entry) => entry.title)])
      ).toEqual([
        ['High', ['High B', 'High A']],
        ['Medium', ['Medium']],
        ['Low', ['Low']],
        ['[No Priority]', ['Unset', 'Done', 'Dropped']],
      ]);
    });
  });
});
