import { describe, expect, it } from 'vitest';
import type { GameEntry, SourceCopy } from '../models/game.models';
import type {
  SeriesCatalog,
  SeriesCatalogGame,
  SeriesList,
  SeriesTimelineStatus,
} from '../models/series.models';
import {
  buildSeriesTimeline,
  isMobileOnlySeriesGame,
  isSeriesGameVisibleByRules,
  categorizeSeriesGame,
  indexLibraryForSeries,
  pickLibraryStatus,
} from './series-timeline.util';

const NOW = new Date('2026-12-02T12:00:00.000Z');

function catalogGame(
  igdbGameId: string,
  releaseDate: string | null,
  overrides: Partial<SeriesCatalogGame> = {}
): SeriesCatalogGame {
  return {
    igdbGameId,
    title: `Game ${igdbGameId}`,
    coverUrl: null,
    releaseDate,
    releaseYear: releaseDate ? new Date(releaseDate).getUTCFullYear() : null,
    gameType: 'main_game',
    parentGameIgdbId: null,
    versionParentIgdbId: null,
    platforms: [],
    releaseStatus: null,
    ...overrides,
  };
}

function buildList(overrides: Partial<SeriesList> = {}): SeriesList {
  return {
    id: 'igdb:12',
    igdbCollectionId: 12,
    igdbName: 'Metal Gear',
    customName: null,
    showRemakes: false,
    showRemasters: false,
    showMobileGames: false,
    manualOrder: null,
    games: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

const CATALOG: SeriesCatalog = {
  igdbCollectionId: 12,
  name: 'Metal Gear',
  games: [
    catalogGame('375', '1998-09-03T00:00:00.000Z'),
    catalogGame('380', '2001-11-13T00:00:00.000Z'),
    catalogGame('9001', '2004-03-09T00:00:00.000Z', {
      gameType: 'remake',
      parentGameIgdbId: '375',
    }),
    catalogGame('385', '2004-11-17T00:00:00.000Z'),
    catalogGame('9002', '2011-11-08T00:00:00.000Z', { gameType: 'remaster' }),
    catalogGame('9003', '2005-01-01T00:00:00.000Z', { versionParentIgdbId: '385' }),
    catalogGame('9004', '2003-01-01T00:00:00.000Z', { gameType: 'port' }),
    catalogGame('9999', null),
  ],
};

type LibraryEntry = Parameters<typeof indexLibraryForSeries>[0][number];

function libraryEntry(
  igdbGameId: string,
  status: GameEntry['status'],
  listType: GameEntry['listType'] = 'collection',
  extra: Partial<LibraryEntry> = {}
): LibraryEntry {
  return { igdbGameId, status, listType, platformIgdbId: 6, ...extra };
}

const LAUNCHBOX_COPY: SourceCopy = {
  source: 'launchbox',
  entryId: 'lb-1',
  title: 'Game',
  kind: 'nas',
  label: 'LaunchBox',
  status: 'present',
};

function build(
  params: {
    list?: SeriesList;
    catalog?: SeriesCatalog | null;
    library?: LibraryEntry[];
    timelineStatuses?: Record<string, SeriesTimelineStatus>;
  } = {}
) {
  return buildSeriesTimeline({
    list: params.list ?? buildList(),
    catalog: params.catalog === undefined ? CATALOG : params.catalog,
    library: indexLibraryForSeries(params.library ?? [], []),
    timelineStatuses: new Map(Object.entries(params.timelineStatuses ?? {})),
    now: NOW,
  });
}

function visibleIds(timeline: ReturnType<typeof build>): string[] {
  return timeline.entries.filter((entry) => entry.visible).map((entry) => entry.igdbGameId);
}

describe('categorizeSeriesGame', () => {
  it('sorts IGDB game types into timeline categories', () => {
    expect(categorizeSeriesGame('main_game')).toBe('main');
    expect(categorizeSeriesGame(null)).toBe('main');
    expect(categorizeSeriesGame('standalone_expansion')).toBe('main');
    expect(categorizeSeriesGame('remake')).toBe('remake');
    expect(categorizeSeriesGame('remaster')).toBe('remaster');
    expect(categorizeSeriesGame('expanded_game')).toBe('remaster');
    expect(categorizeSeriesGame('port')).toBe('other');
    expect(categorizeSeriesGame('bundle')).toBe('other');
    expect(categorizeSeriesGame('main_game', '385')).toBe('other');
  });

  it('puts cancelled and rumored games in their own category, whatever their type', () => {
    expect(categorizeSeriesGame('main_game', null, 'cancelled')).toBe('cancelled');
    expect(categorizeSeriesGame('remake', null, 'rumored')).toBe('cancelled');
    expect(categorizeSeriesGame('main_game', '385', 'cancelled')).toBe('cancelled');
    // Delisted and offline games were released, so they keep their type's category.
    expect(categorizeSeriesGame('main_game', null, 'delisted')).toBe('main');
    expect(categorizeSeriesGame('main_game', null, 'offline')).toBe('main');
  });
});

describe('pickLibraryStatus', () => {
  it('picks the most advanced status across platform entries', () => {
    expect(pickLibraryStatus(['wantToPlay', 'completed', 'playing'])).toBe('completed');
    expect(pickLibraryStatus(['dropped', 'paused'])).toBe('paused');
    // Replay means it was finished before, so it beats playing on another platform.
    expect(pickLibraryStatus(['playing', 'replay'])).toBe('replay');
    expect(pickLibraryStatus([])).toBeNull();
  });
});

describe('buildSeriesTimeline', () => {
  it('shows main games in release order and hides remakes, remasters and variants by default', () => {
    const timeline = build();

    expect(timeline.entries.map((entry) => entry.igdbGameId)).toEqual([
      '375',
      '380',
      '9004',
      '9001',
      '385',
      '9003',
      '9002',
      '9999',
    ]);
    expect(visibleIds(timeline)).toEqual(['375', '380', '385', '9999']);
  });

  it('shows remakes and remasters when the list allows them', () => {
    const timeline = build({ list: buildList({ showRemakes: true, showRemasters: true }) });

    expect(visibleIds(timeline)).toEqual(['375', '380', '9001', '385', '9002', '9999']);
  });

  it('lets a per-game override beat the list rules either way', () => {
    const timeline = build({
      list: buildList({
        games: [
          { igdbGameId: '9001', visibility: 'show', added: null },
          { igdbGameId: '380', visibility: 'hide', added: null },
        ],
      }),
    });

    expect(visibleIds(timeline)).toEqual(['375', '9001', '385', '9999']);
    const byId = new Map(timeline.entries.map((entry) => [entry.igdbGameId, entry]));
    expect(byId.get('380')?.hiddenBy).toBe('user');
    expect(byId.get('9001')?.hiddenBy).toBeNull();
    expect(byId.get('9002')?.hiddenBy).toBe('rules');
  });

  it('passes game type, edition and platforms through for the row and hidden reason', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', '1998-01-01T00:00:00.000Z', {
            platforms: [{ igdbId: 7, name: 'PlayStation' }],
          }),
          catalogGame('2', '2005-01-01T00:00:00.000Z', { versionParentIgdbId: '1' }),
        ],
      },
    });

    expect(timeline.entries[0]).toMatchObject({
      gameType: 'main_game',
      edition: false,
      platforms: [{ igdbId: 7, name: 'PlayStation' }],
      hiddenBy: null,
    });
    expect(timeline.entries[1]).toMatchObject({ edition: true, hiddenBy: 'rules' });
  });

  it('hides cancelled and rumored games unless the user shows them', () => {
    const timeline = build({
      list: buildList({
        showRemakes: true,
        showRemasters: true,
        games: [{ igdbGameId: '3', visibility: 'show', added: null }],
      }),
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', null, { releaseStatus: 'cancelled' }),
          catalogGame('2', '2004-12-31T00:00:00.000Z', { releaseStatus: 'rumored' }),
          catalogGame('3', null, { releaseStatus: 'cancelled' }),
          catalogGame('4', '2008-12-31T00:00:00.000Z', { releaseStatus: 'delisted' }),
        ],
      },
    });
    const byId = new Map(timeline.entries.map((entry) => [entry.igdbGameId, entry]));

    expect(byId.get('1')).toMatchObject({
      category: 'cancelled',
      releaseStatus: 'cancelled',
      visible: false,
      hiddenBy: 'rules',
    });
    expect(byId.get('2')).toMatchObject({ category: 'cancelled', visible: false });
    expect(byId.get('3')).toMatchObject({ visible: true, hiddenBy: null });
    expect(byId.get('4')).toMatchObject({ category: 'main', visible: true });
    // A dated cancelled game doesn't count toward progress or become next up while hidden.
    expect(timeline.totalCount).toBe(1);
    expect(timeline.nextUp?.igdbGameId).toBe('4');
  });

  it('keeps a cancelled game the user has or has played, categorized by its type', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', '1998-01-01T00:00:00.000Z', { releaseStatus: 'cancelled' }),
          catalogGame('2', null, { releaseStatus: 'cancelled' }),
          catalogGame('3', '2001-01-01T00:00:00.000Z', {
            releaseStatus: 'rumored',
            gameType: 'remake',
          }),
          catalogGame('4', '2002-01-01T00:00:00.000Z', { releaseStatus: 'cancelled' }),
        ],
      },
      library: [libraryEntry('1', 'completed'), libraryEntry('2', null, 'wishlist')],
      timelineStatuses: {
        '3': { status: 'completed', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
    });
    const byId = new Map(timeline.entries.map((entry) => [entry.igdbGameId, entry]));

    expect(byId.get('1')).toMatchObject({ category: 'main', visible: true });
    expect(byId.get('2')).toMatchObject({ category: 'main', visible: true });
    // Played, but a remake: the list's remakes setting (off) decides, as for any remake.
    expect(byId.get('3')).toMatchObject({ category: 'remake', visible: false });
    expect(byId.get('4')).toMatchObject({ category: 'cancelled', visible: false });
    expect(timeline.finishedCount).toBe(1);
  });

  it('hides mobile and browser-only games unless the list includes them', () => {
    const mobile = [{ igdbId: 55, name: 'Legacy Mobile Device' }];
    const catalog: SeriesCatalog = {
      ...CATALOG,
      games: [
        catalogGame('1', '2001-01-01T00:00:00.000Z', { platforms: mobile }),
        catalogGame('2', '2002-01-01T00:00:00.000Z', {
          platforms: [
            { igdbId: 82, name: 'Web browser' },
            { igdbId: 6, name: 'PC' },
          ],
        }),
        catalogGame('3', '2003-01-01T00:00:00.000Z', { platforms: mobile }),
        catalogGame('4', '2004-01-01T00:00:00.000Z', { platforms: mobile }),
        catalogGame('5', '2005-01-01T00:00:00.000Z', { platforms: mobile }),
      ],
    };
    const list = buildList({ games: [{ igdbGameId: '3', visibility: 'show', added: null }] });
    const timeline = build({
      list,
      catalog,
      library: [libraryEntry('4', null, 'wishlist')],
      timelineStatuses: { '5': { status: 'completed', updatedAt: '2026-01-01T00:00:00.000Z' } },
    });
    const byId = new Map(timeline.entries.map((entry) => [entry.igdbGameId, entry]));

    expect(byId.get('1')).toMatchObject({ mobileOnly: true, visible: false, hiddenBy: 'rules' });
    // Also on PC: not mobile-only.
    expect(byId.get('2')).toMatchObject({ mobileOnly: false, visible: true });
    // Shown by the user.
    expect(byId.get('3')).toMatchObject({ mobileOnly: true, visible: true, hiddenBy: null });
    // In the library or played: never hidden for its platforms.
    expect(byId.get('4')).toMatchObject({ mobileOnly: false, visible: true });
    expect(byId.get('5')).toMatchObject({ mobileOnly: false, visible: true });

    const included = build({ list: { ...list, showMobileGames: true }, catalog });
    expect(visibleIds(included)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('adds games the user added by hand, shown whatever their type', () => {
    const timeline = build({
      list: buildList({
        games: [
          {
            igdbGameId: '7777',
            visibility: null,
            added: {
              title: 'Metal Gear Acid',
              coverUrl: null,
              releaseDate: '2004-12-16T00:00:00.000Z',
              gameType: 'port',
              platforms: [{ igdbId: 38, name: 'PSP' }],
            },
          },
        ],
      }),
    });

    const added = timeline.entries.find((entry) => entry.igdbGameId === '7777');
    expect(added).toMatchObject({
      title: 'Metal Gear Acid',
      added: true,
      inCatalog: false,
      visible: true,
      platforms: [{ igdbId: 38, name: 'PSP' }],
    });
    expect(visibleIds(timeline)).toEqual(['375', '380', '385', '7777', '9999']);
    expect(timeline.entries.find((entry) => entry.igdbGameId === '375')?.inCatalog).toBe(true);
  });

  it('builds a custom list from added games alone', () => {
    const timeline = build({
      catalog: null,
      list: buildList({
        id: 'custom:abc',
        igdbCollectionId: null,
        igdbName: '',
        customName: 'Souls-likes',
        games: [
          {
            igdbGameId: '2',
            visibility: null,
            added: {
              title: 'B',
              coverUrl: null,
              releaseDate: '2011-01-01T00:00:00.000Z',
              gameType: null,
              platforms: [],
            },
          },
          {
            igdbGameId: '1',
            visibility: null,
            added: {
              title: 'A',
              coverUrl: null,
              releaseDate: '2009-01-01T00:00:00.000Z',
              gameType: null,
              platforms: [],
            },
          },
        ],
      }),
    });

    expect(timeline.entries.map((entry) => entry.title)).toEqual(['A', 'B']);
    expect(timeline.nextUp?.title).toBe('A');
  });

  it('uses the library status first and falls back to the timeline status', () => {
    const timeline = build({
      library: [libraryEntry('375', 'wantToPlay'), libraryEntry('375', 'completed', 'wishlist')],
      timelineStatuses: {
        '375': { status: 'dropped', updatedAt: '2026-01-01T00:00:00.000Z' },
        '380': { status: 'completed', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
    });

    const first = timeline.entries[0];
    const second = timeline.entries[1];
    expect(first).toMatchObject({
      status: 'completed',
      statusSource: 'library',
      inCollection: true,
      inWishlist: true,
    });
    expect(second).toMatchObject({
      status: 'completed',
      statusSource: 'timeline',
      inCollection: false,
      inWishlist: false,
    });
  });

  it('carries whether the game has a copy onto its entry', () => {
    const timeline = build({
      library: [
        libraryEntry('375', null, 'collection', { sourceCopies: [LAUNCHBOX_COPY] }),
        libraryEntry('380', null, 'collection'),
      ],
    });

    expect(timeline.entries.find((entry) => entry.igdbGameId === '375')).toMatchObject({
      inCollection: true,
      hasCopy: true,
    });
    expect(timeline.entries.find((entry) => entry.igdbGameId === '380')).toMatchObject({
      inCollection: true,
      hasCopy: false,
    });
  });

  it('uses the timeline status when the library entry has no status', () => {
    const timeline = build({
      library: [libraryEntry('375', null)],
      timelineStatuses: { '375': { status: 'completed', updatedAt: '2026-01-01T00:00:00.000Z' } },
    });

    expect(timeline.entries[0]).toMatchObject({ statusSource: 'timeline', inCollection: true });
  });

  it('picks next up past finished games, counting dropped ones but never blocking on them', () => {
    const timeline = build({
      library: [libraryEntry('375', 'completed'), libraryEntry('380', 'dropped')],
    });

    expect(timeline.nextUp?.igdbGameId).toBe('385');
    expect(timeline.entries.find((entry) => entry.igdbGameId === '385')?.state).toBe('nextUp');
    expect(timeline.finishedCount).toBe(2);
    // Undated 9999 is upcoming, so it isn't counted.
    expect(timeline.totalCount).toBe(3);
  });

  it('treats replay as finished and playing as current, not next up', () => {
    const timeline = build({
      library: [libraryEntry('375', 'replay'), libraryEntry('380', 'playing')],
    });

    expect(timeline.entries[0]?.state).toBe('completed');
    expect(timeline.entries[1]?.state).toBe('playing');
    expect(timeline.nextUp?.igdbGameId).toBe('385');
    expect(timeline.finishedCount).toBe(1);
  });

  it('lets a paused or want-to-play game be next up', () => {
    const timeline = build({ library: [libraryEntry('375', 'paused')] });

    expect(timeline.nextUp?.igdbGameId).toBe('375');
  });

  it('never makes an unreleased or hidden game next up', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', '2001-01-01T00:00:00.000Z', { gameType: 'remake' }),
          catalogGame('2', '2027-06-01T00:00:00.000Z'),
          catalogGame('3', null),
        ],
      },
    });

    expect(timeline.nextUp).toBeNull();
    expect(timeline.entries.map((entry) => entry.state)).toEqual([
      'notPlayed',
      'upcoming',
      'upcoming',
    ]);
    expect(timeline.totalCount).toBe(0);
  });

  it('shows a finished undated game as finished rather than upcoming', () => {
    const timeline = build({ library: [libraryEntry('9999', 'completed')] });

    const undated = timeline.entries.find((entry) => entry.igdbGameId === '9999');
    expect(undated?.state).toBe('completed');
    expect(timeline.totalCount).toBe(4);
  });

  it('treats an undated game as released when the user added it or owns it, not when wishlisted', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [catalogGame('1', null), catalogGame('2', null), catalogGame('3', null)],
      },
      list: buildList({
        games: [
          {
            igdbGameId: '4',
            visibility: null,
            added: {
              title: 'Added undated',
              coverUrl: null,
              releaseDate: null,
              gameType: null,
              platforms: [],
            },
          },
        ],
      }),
      library: [libraryEntry('2', null, 'collection'), libraryEntry('3', null, 'wishlist')],
    });

    const states = Object.fromEntries(
      timeline.entries.map((entry) => [entry.igdbGameId, entry.state])
    );
    expect(states).toEqual({ '1': 'upcoming', '2': 'nextUp', '3': 'upcoming', '4': 'notPlayed' });
    expect(timeline.totalCount).toBe(2);
  });

  it('keeps a future-dated game upcoming even when it is owned', () => {
    const timeline = build({
      catalog: { ...CATALOG, games: [catalogGame('1', '2027-03-01T00:00:00.000Z')] },
      library: [libraryEntry('1', null, 'collection')],
    });

    expect(timeline.entries[0]?.state).toBe('upcoming');
  });

  it('counts replay on one platform as finished over playing on another', () => {
    const timeline = build({
      library: [libraryEntry('375', 'playing'), libraryEntry('375', 'replay', 'wishlist')],
    });

    expect(timeline.entries[0]).toMatchObject({ status: 'replay', state: 'completed' });
    expect(timeline.finishedCount).toBe(1);
  });

  it('orders by date value, not by the text of the date', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', '2003-01-01T00:00:00.000Z'),
          catalogGame('2', '2020-01-01T00:00:00.000Z'),
        ],
      },
      list: buildList({
        games: [
          {
            igdbGameId: '3',
            visibility: null,
            added: {
              title: 'Text date',
              coverUrl: null,
              releaseDate: 'May 1, 2005',
              gameType: null,
              platforms: [],
            },
          },
        ],
      }),
    });

    expect(timeline.entries.map((entry) => entry.igdbGameId)).toEqual(['1', '3', '2']);
  });

  it('slots a new game into a manual order by date value', () => {
    const timeline = build({
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('1', '2003-01-01T00:00:00.000Z'),
          catalogGame('2', 'May 1, 2005'),
          catalogGame('3', '2020-01-01T00:00:00.000Z'),
        ],
      },
      list: buildList({ manualOrder: ['3', '1'] }),
    });

    // 2005 goes before the first ordered game released after it: 3 (2020).
    expect(timeline.entries.map((entry) => entry.igdbGameId)).toEqual(['2', '3', '1']);
  });

  it('keeps the manual order and slots games new to the series in by release date', () => {
    const timeline = build({
      list: buildList({ manualOrder: ['385', '375', 'gone'] }),
      catalog: {
        ...CATALOG,
        games: [
          catalogGame('375', '1998-09-03T00:00:00.000Z'),
          catalogGame('385', '2004-11-17T00:00:00.000Z'),
          catalogGame('380', '2001-11-13T00:00:00.000Z'),
          catalogGame('400', '2008-06-12T00:00:00.000Z'),
          catalogGame('9999', null),
        ],
      },
    });

    // 380 (2001) goes before the first ordered game released after it: 385 (2004).
    expect(timeline.entries.map((entry) => entry.igdbGameId)).toEqual([
      '380',
      '385',
      '375',
      '400',
      '9999',
    ]);
  });
});

describe('indexLibraryForSeries', () => {
  it('merges platform entries of one game', () => {
    const index = indexLibraryForSeries(
      [
        libraryEntry('1', 'completed', 'collection'),
        libraryEntry('1', null, 'wishlist'),
        libraryEntry('2', null, 'wishlist'),
      ],
      []
    );

    expect(index.get('1')).toEqual({
      statuses: ['completed'],
      inCollection: true,
      hasCopy: false,
      inWishlist: true,
    });
    expect(index.get('2')).toEqual({
      statuses: [],
      inCollection: false,
      hasCopy: false,
      inWishlist: true,
    });
  });

  it('marks a game owned when any Collection entry has a copy that counts', () => {
    const index = indexLibraryForSeries(
      [
        libraryEntry('1', null, 'collection'),
        libraryEntry('1', null, 'collection', {
          platformIgdbId: 19,
          copies: [{ locationId: 'shelf', addedAt: '2026-01-01T00:00:00.000Z' }],
        }),
        libraryEntry('2', null, 'collection', { sourceCopies: [LAUNCHBOX_COPY] }),
      ],
      []
    );

    expect(index.get('1')?.hasCopy).toBe(true);
    expect(index.get('2')?.hasCopy).toBe(true);
  });

  it('does not count missing files, manual-only platforms or Wishlist copies', () => {
    const index = indexLibraryForSeries(
      [
        libraryEntry('1', null, 'collection', {
          sourceCopies: [{ ...LAUNCHBOX_COPY, status: 'fileMissing' }],
        }),
        // PS Vita: only manual copies count.
        libraryEntry('2', null, 'collection', {
          platformIgdbId: 46,
          sourceCopies: [LAUNCHBOX_COPY],
        }),
        libraryEntry('3', null, 'wishlist', {
          copies: [{ locationId: 'shelf', addedAt: '2026-01-01T00:00:00.000Z' }],
        }),
      ],
      [46]
    );

    expect(index.get('1')?.hasCopy).toBe(false);
    expect(index.get('2')?.hasCopy).toBe(false);
    expect(index.get('3')).toMatchObject({ inWishlist: true, hasCopy: false });
  });
});

describe('isSeriesGameVisibleByRules', () => {
  const rules = { showRemakes: false, showRemasters: true, showMobileGames: false };
  const game = (
    category: 'main' | 'remake' | 'remaster' | 'other',
    added = false,
    mobileOnly = false
  ) => ({ category, added, mobileOnly });

  it('shows main games and added games, and remakes or remasters per the list', () => {
    expect(isSeriesGameVisibleByRules(rules, game('main'))).toBe(true);
    expect(isSeriesGameVisibleByRules(rules, game('remake'))).toBe(false);
    expect(isSeriesGameVisibleByRules(rules, game('remaster'))).toBe(true);
    expect(isSeriesGameVisibleByRules(rules, game('other'))).toBe(false);
    expect(isSeriesGameVisibleByRules(rules, game('other', true))).toBe(true);
  });

  it('hides mobile-only games per the list, except ones the user added', () => {
    expect(isSeriesGameVisibleByRules(rules, game('main', false, true))).toBe(false);
    expect(isSeriesGameVisibleByRules(rules, game('main', true, true))).toBe(true);
    const withMobile = { ...rules, showMobileGames: true };
    expect(isSeriesGameVisibleByRules(withMobile, game('main', false, true))).toBe(true);
    // The type rules still apply to a mobile remake.
    expect(isSeriesGameVisibleByRules(withMobile, game('remake', false, true))).toBe(false);
  });
});

describe('isMobileOnlySeriesGame', () => {
  it('is true only when every platform is a mobile, browser or similar one', () => {
    expect(
      isMobileOnlySeriesGame([
        { igdbId: 82, name: 'Web browser' },
        { igdbId: 55, name: 'Legacy Mobile Device' },
        { igdbId: 39, name: 'iOS' },
        { igdbId: 34, name: 'Android' },
        { igdbId: 42, name: 'N-Gage' },
        { igdbId: 306, name: 'Satellaview' },
        { igdbId: 510, name: 'e-Reader' },
        { igdbId: 377, name: 'Plug & Play' },
      ])
    ).toBe(true);
    expect(
      isMobileOnlySeriesGame([
        { igdbId: 55, name: 'Legacy Mobile Device' },
        { igdbId: 19, name: 'SNES' },
      ])
    ).toBe(false);
    // A console game with a phone port is not mobile-only.
    expect(
      isMobileOnlySeriesGame([
        { igdbId: 29, name: 'Sega Mega Drive/Genesis' },
        { igdbId: 39, name: 'iOS' },
      ])
    ).toBe(false);
    expect(isMobileOnlySeriesGame([{ igdbId: null, name: 'Unknown' }])).toBe(false);
    // Snapshots saved before platforms were kept have none: never hidden for that.
    expect(isMobileOnlySeriesGame([])).toBe(false);
  });
});
