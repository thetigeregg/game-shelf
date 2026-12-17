import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GAME_LIST_FILTERS,
  GameEntry,
  GameListFilters,
  GameStatus,
} from '../../core/models/game.models';
import { GameListFilteringEngine } from './game-list-filtering';

function makeGame(
  igdbGameId: string,
  title: string,
  platformIgdbId: number,
  platform: string,
  status: GameStatus | null,
  overrides: Partial<GameEntry> = {}
): GameEntry {
  return {
    igdbGameId,
    title,
    platformIgdbId,
    platform,
    status,
    coverUrl: null,
    coverSource: 'none',
    releaseDate: null,
    releaseYear: null,
    listType: 'collection',
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides,
  };
}

// Pairs from the production Collection (docs/multi-platform-games.md, Test data).
const botwSwitch = makeGame('botw', 'Breath of the Wild', 130, 'Nintendo Switch', 'completed', {
  releaseDate: '2017-03-03',
});
const botwWiiU = makeGame('botw', 'Breath of the Wild', 41, 'Wii U', 'wantToPlay', {
  releaseDate: '2017-03-03',
});
const bayonettaPc = makeGame('bayonetta', 'Bayonetta', 6, 'PC (Microsoft Windows)', 'dropped', {
  releaseDate: '2017-04-11',
});
const bayonetta360 = makeGame('bayonetta', 'Bayonetta', 12, 'Xbox 360', null, {
  releaseDate: '2009-10-29',
});
const metalSlugAes = makeGame('ms', 'Metal Slug', 80, 'Neo Geo AES', 'completed', {
  releaseDate: '1996-05-24',
});
const metalSlugPc = makeGame('ms', 'Metal Slug', 6, 'PC (Microsoft Windows)', 'dropped', {
  releaseDate: '2014-12-01',
});
const oblivionPc = makeGame('oblivion', 'Oblivion', 6, 'PC (Microsoft Windows)', 'completed');
const oblivion360 = makeGame('oblivion', 'Oblivion', 12, 'Xbox 360', 'completed');
const celeste = makeGame('celeste', 'Celeste', 130, 'Nintendo Switch', 'completed', {
  releaseDate: '2018-01-25',
});

const library = [
  botwSwitch,
  botwWiiU,
  bayonettaPc,
  bayonetta360,
  metalSlugAes,
  metalSlugPc,
  oblivionPc,
  oblivion360,
  celeste,
];

function filters(overrides: Partial<GameListFilters> = {}): GameListFilters {
  return { ...DEFAULT_GAME_LIST_FILTERS, ...overrides };
}

function view(
  engine: GameListFilteringEngine,
  filterOverrides: Partial<GameListFilters> = {},
  games: GameEntry[] = library
) {
  const active = filters(filterOverrides);
  const filtered = engine.applyFiltersAndSort(games, active, '');
  return engine.groupIntoCards(
    games,
    filtered,
    active.sortField,
    active.sortDirection,
    15,
    10,
    active.hltbMainHoursMin !== null || active.hltbMainHoursMax !== null
  );
}

function createEngine(primaryPlatforms: Record<string, number> = { botw: 41 }) {
  const engine = new GameListFilteringEngine('__none__');
  engine.setPlatformGroupSettings({ primaryPlatforms, ungroupedGameIds: [] });
  return engine;
}

describe('GameListFilteringEngine shared ratings', () => {
  const ratedSwitch = { ...botwSwitch, rating: 4 as const };
  const games = [ratedSwitch, botwWiiU, celeste];

  it('None hides an unrated platform when another platform of the game is rated', () => {
    expect(view(createEngine(), { ratings: ['none'] }, games).cards).toEqual([celeste]);
  });

  it('a star filter matches every platform that uses the rating', () => {
    const { cards, rowsByCardKey, ratingSourceByRowKey } = view(
      createEngine(),
      { ratings: [4] },
      games
    );
    expect(cards).toEqual([botwWiiU]);
    expect(rowsByCardKey.get('botw::41')).toEqual([botwWiiU, ratedSwitch]);
    expect([...ratingSourceByRowKey.entries()].sort()).toEqual([
      ['botw::130', ratedSwitch],
      ['botw::41', ratedSwitch],
    ]);
  });

  it('combines with filters on the unrated platform', () => {
    const active = { ratings: [4], platform: ['Wii U'] } as Partial<GameListFilters>;
    expect(view(createEngine(), active, games).cards).toEqual([botwWiiU]);
  });

  it("keeps each platform's own rating when both have one", () => {
    const ratedWiiU = { ...botwWiiU, rating: 2 as const };
    const { cards, ratingSourceByRowKey } = view(createEngine(), { ratings: [4] }, [
      ratedSwitch,
      ratedWiiU,
    ]);
    expect(cards).toEqual([ratedSwitch]);
    expect(ratingSourceByRowKey.size).toBe(0);
  });

  it("doesn't share ratings for ungrouped games, including after the setting changes", () => {
    const engine = createEngine();
    expect(view(engine, { ratings: ['none'] }, games).cards).not.toContain(botwWiiU);
    engine.setPlatformGroupSettings({ primaryPlatforms: {}, ungroupedGameIds: ['botw'] });
    expect(view(engine, { ratings: ['none'] }, games).cards).toContain(botwWiiU);
  });
});

describe('GameListFilteringEngine.groupIntoCards', () => {
  it('shows one card per game, showing the primary row, with every row on it', () => {
    const { cards, rowsByCardKey } = view(createEngine());
    expect(cards).toHaveLength(5);
    expect(cards).toContain(botwWiiU);
    expect(cards).toContain(bayonetta360);
    expect(cards).toContain(metalSlugAes);
    expect(rowsByCardKey.get('botw::41')).toEqual([botwWiiU, botwSwitch]);
    expect(rowsByCardKey.get('bayonetta::12')).toEqual([bayonetta360, bayonettaPc]);
    expect(rowsByCardKey.has('celeste::130')).toBe(false);
  });

  it('Want to Play shows Breath of the Wild with only its Wii U row', () => {
    const { cards, rowsByCardKey } = view(createEngine(), { statuses: ['wantToPlay'] });
    expect(cards).toEqual([botwWiiU]);
    expect(rowsByCardKey.size).toBe(0);
  });

  it('Completed shows Breath of the Wild as its Switch row, and Oblivion once with both rows', () => {
    const { cards, rowsByCardKey } = view(createEngine(), { statuses: ['completed'] });
    expect(cards).toContain(botwSwitch);
    expect(cards).not.toContain(botwWiiU);
    expect(cards.filter((card) => card.igdbGameId === 'oblivion')).toHaveLength(1);
    const oblivionCard = cards.find((card) => card.igdbGameId === 'oblivion');
    expect(
      oblivionCard && rowsByCardKey.get(`oblivion::${String(oblivionCard.platformIgdbId)}`)
    ).toHaveLength(2);
  });

  it('matches every filter on the same row: Completed + Wii U excludes Breath of the Wild', () => {
    const { cards } = view(createEngine(), { statuses: ['completed'], platform: ['Wii U'] });
    expect(cards).toEqual([]);
  });

  it('Dropped shows Bayonetta with only its PC row', () => {
    const { cards } = view(createEngine(), { statuses: ['dropped'] });
    expect(cards).toContain(bayonettaPc);
    expect(cards).not.toContain(bayonetta360);
  });

  it('sorts by the earliest release date across all of a game’s rows', () => {
    const { cards } = view(createEngine(), { sortField: 'releaseDate', sortDirection: 'asc' });
    expect(cards.map((card) => card.igdbGameId)).toEqual([
      'ms',
      'bayonetta',
      'botw',
      'celeste',
      'oblivion',
    ]);
  });

  it('uses the earliest date even when only the later row matched (Bayonetta PC)', () => {
    const { cards } = view(createEngine(), {
      statuses: ['dropped'],
      sortField: 'releaseDate',
      sortDirection: 'desc',
    });
    // PC rows: Bayonetta (earliest 2009) and Metal Slug (earliest 1996).
    expect(cards).toEqual([bayonettaPc, metalSlugPc]);
  });

  it('keeps an ungrouped game as one card per platform', () => {
    const engine = new GameListFilteringEngine('__none__');
    engine.setPlatformGroupSettings({ primaryPlatforms: {}, ungroupedGameIds: ['bayonetta'] });
    const { cards } = view(engine);
    expect(cards).toContain(bayonettaPc);
    expect(cards).toContain(bayonetta360);
  });

  it('does nothing to the Wishlist', () => {
    const wishlist = library.map((game) => ({ ...game, listType: 'wishlist' as const }));
    const { cards } = view(createEngine(), {}, wishlist);
    expect(cards).toHaveLength(wishlist.length);
  });

  it('group by platform lists a card under every matching platform, as that row', () => {
    const engine = createEngine();
    const { cards, rowsByCardKey } = view(engine);
    const grouped = engine.buildGroupedView(cards, 'platform', rowsByCardKey);
    expect(grouped.splitsPlatforms).toBe(true);
    expect(grouped.totalCount).toBe(5);
    const section = (title: string) =>
      grouped.sections.find((entry) => entry.title === title)?.games ?? [];
    expect(section('Neo Geo AES')).toContain(metalSlugAes);
    expect(section('PC (Microsoft Windows)')).toContain(metalSlugPc);
    expect(section('Wii U')).toEqual([botwWiiU]);
    expect(section('Nintendo Switch')).toEqual(expect.arrayContaining([botwSwitch, celeste]));
  });

  it('other group-bys and no grouping use the cards as they are', () => {
    const engine = createEngine();
    const { cards, rowsByCardKey } = view(engine);
    const grouped = engine.buildGroupedView(cards, 'none', rowsByCardKey);
    expect(grouped.sections[0].games).toBe(cards);
    expect(grouped.splitsPlatforms).toBeUndefined();
  });

  describe('How Long to Beat and review fallback', () => {
    // Sable: PC is primary with times and a score; the Xbox row has neither.
    const sablePc = makeGame('sable', 'Sable', 6, 'PC', 'wantToPlay', {
      hltbMainHours: 10,
      hltbMainExtraHours: 14,
      reviewScore: 76,
      reviewSource: 'metacritic',
      metacriticScore: 76,
    });
    const sableXbox = makeGame('sable', 'Sable', 169, 'Xbox Series X|S', null);
    const shortGame = makeGame('short', 'Short', 6, 'PC', 'wantToPlay', {
      hltbMainHours: 2,
      reviewScore: 90,
      reviewSource: 'metacritic',
    });
    const longGame = makeGame('long', 'Long', 6, 'PC', 'wantToPlay', {
      hltbMainHours: 30,
      reviewScore: 60,
      reviewSource: 'metacritic',
    });
    const games = [sablePc, sableXbox, shortGame, longGame];

    function xboxPrimaryEngine() {
      const engine = new GameListFilteringEngine('__none__');
      engine.setPlatformGroupSettings({ primaryPlatforms: { sable: 169 }, ungroupedGameIds: [] });
      return engine;
    }

    it("fills a shown row's missing values from another platform, for the row only", () => {
      // Xbox is primary, so the card shows the Xbox row.
      const { cards, metricsByCardKey } = view(xboxPrimaryEngine(), {}, games);
      expect(cards).toContain(sableXbox);
      const metrics = metricsByCardKey.get('sable::169');
      expect(metrics?.hltbMainHours).toBe(10);
      expect(metrics?.hltbMainExtraHours).toBe(14);
      expect(metrics?.reviewScore).toBe(76);
      expect(metrics?.platformIgdbId).toBe(169);
      // The row itself is untouched, so the game page shows its own (missing) values.
      expect(sableXbox.hltbMainHours).toBeUndefined();
    });

    it("doesn't borrow How Long to Beat while an hours filter is active", () => {
      // The Xbox row has no hours, so it passes a max 5 h filter; PC's 10 h must not fill it.
      const { cards, metricsByCardKey } = view(xboxPrimaryEngine(), { hltbMainHoursMax: 5 }, games);
      expect(cards).toContain(sableXbox);
      const metrics = metricsByCardKey.get('sable::169');
      expect(metrics?.hltbMainHours).toBeUndefined();
      expect(metrics?.reviewScore).toBe(76);
    });

    it('leaves cards whose shown row has its own values', () => {
      const { metricsByCardKey } = view(createEngine({}), {}, games);
      expect(metricsByCardKey.size).toBe(0);
    });

    it('sorts by the filled values (How Long to Beat ascending)', () => {
      const { cards } = view(
        xboxPrimaryEngine(),
        { sortField: 'hltb', sortDirection: 'asc' },
        games
      );
      expect(cards.map((card) => card.igdbGameId)).toEqual(['short', 'sable', 'long']);
    });

    it('sorts by the filled values (review descending)', () => {
      const { cards } = view(
        xboxPrimaryEngine(),
        { sortField: 'review', sortDirection: 'desc' },
        games
      );
      expect(cards.map((card) => card.igdbGameId)).toEqual(['short', 'sable', 'long']);
    });
  });
});
