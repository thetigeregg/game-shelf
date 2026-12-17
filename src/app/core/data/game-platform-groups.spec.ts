import { describe, expect, it } from 'vitest';
import {
  defaultPrimaryRow,
  displayedRow,
  earliestReleaseDate,
  findRatingSource,
  lendsRating,
  gameRowKey,
  groupGamesByPlatform,
  normalizePrimaryPlatforms,
  normalizeUngroupedGameIds,
  resolvePrimaryRow,
  withMetricsFallback,
  type GroupableGame,
} from './game-platform-groups';
import type { GameEntry, GameStatus } from '../models/game.models';

const PC = 6;
const XBOX_360 = 12;
const PS4 = 48;
const SWITCH = 130;
const WII_U = 41;
const NEO_GEO_AES = 80;
const NGPC = 120;
const PS1 = 7;

function row(
  igdbGameId: string,
  platformIgdbId: number,
  status: GameStatus | null,
  overrides: Partial<GroupableGame> = {}
): GroupableGame {
  return {
    igdbGameId,
    platformIgdbId,
    status,
    listType: 'collection',
    createdAt: '2025-01-01T00:00:00.000Z',
    releaseDate: null,
    ...overrides,
  };
}

// Pairs from the production Collection (docs/multi-platform-games.md, Test data).
const botwSwitch = row('botw', SWITCH, 'completed', { releaseDate: '2017-03-03' });
const botwWiiU = row('botw', WII_U, null, { releaseDate: '2017-03-03' });
const bayonettaPc = row('bayonetta', PC, 'dropped', { releaseDate: '2017-04-11' });
const bayonetta360 = row('bayonetta', XBOX_360, null, { releaseDate: '2009-10-29' });
const lisPc = row('lis', PC, 'wantToPlay');
const lisPs4 = row('lis', PS4, null);
const metalSlug2Aes = row('ms2', NEO_GEO_AES, null, { createdAt: '2024-05-01T00:00:00.000Z' });
const metalSlug2Pc = row('ms2', PC, null, { createdAt: '2024-02-01T00:00:00.000Z' });
const lonelyGame = row('solo', PC, 'playing');

describe('defaultPrimaryRow', () => {
  it('skips a Dropped placeholder for a row with no status (Bayonetta)', () => {
    expect(defaultPrimaryRow([bayonettaPc, bayonetta360])).toBe(bayonetta360);
  });

  it('prefers a real status over no status (Life is Strange)', () => {
    expect(defaultPrimaryRow([lisPs4, lisPc])).toBe(lisPc);
  });

  it('prefers Completed over no status (Breath of the Wild)', () => {
    expect(defaultPrimaryRow([botwWiiU, botwSwitch])).toBe(botwSwitch);
  });

  it('breaks ties by the row added first (Metal Slug 2)', () => {
    expect(defaultPrimaryRow([metalSlug2Aes, metalSlug2Pc])).toBe(metalSlug2Pc);
  });

  it('puts rows with an unreadable date added last, then orders by platform id', () => {
    const undated = row('g', PS1, null, { createdAt: 'not a date' });
    const dated = row('g', PC, null);
    expect(defaultPrimaryRow([undated, dated])).toBe(dated);
    const a = row('g', PS4, null, { createdAt: 'x' });
    const b = row('g', PC, null, { createdAt: 'y' });
    expect(defaultPrimaryRow([a, b])).toBe(b);
  });

  it('picks a Dropped row only when every row is Dropped', () => {
    const first = row('g', PC, 'dropped', { createdAt: '2024-01-01T00:00:00.000Z' });
    const second = row('g', PS4, 'dropped', { createdAt: '2024-06-01T00:00:00.000Z' });
    expect(defaultPrimaryRow([second, first])).toBe(first);
  });

  it('throws on no rows', () => {
    expect(() => defaultPrimaryRow([])).toThrow();
  });
});

describe('resolvePrimaryRow', () => {
  it("uses the user's pick over the default rule (Wii U for Breath of the Wild)", () => {
    expect(resolvePrimaryRow([botwSwitch, botwWiiU], { botw: WII_U })).toEqual({
      primary: botwWiiU,
      chosen: true,
    });
  });

  it('falls back to the rule when the picked platform is no longer a row', () => {
    expect(resolvePrimaryRow([lisPc, lisPs4], { lis: SWITCH })).toEqual({
      primary: lisPc,
      chosen: false,
    });
  });
});

describe('groupGamesByPlatform', () => {
  it("groups a game's Collection rows into one card with the primary first", () => {
    const groups = groupGamesByPlatform([bayonettaPc, lonelyGame, bayonetta360]);
    expect(groups.map((group) => group.key)).toEqual(['bayonetta', gameRowKey(lonelyGame)]);
    expect(groups[0].rows).toEqual([bayonetta360, bayonettaPc]);
    expect(groups[0].primary).toBe(bayonetta360);
    expect(groups[0].primaryChosen).toBe(false);
    expect(groups[1].rows).toEqual([lonelyGame]);
  });

  it('applies the primary setting', () => {
    const [group] = groupGamesByPlatform([botwSwitch, botwWiiU], {
      primaryPlatforms: { botw: WII_U },
      ungroupedGameIds: [],
    });
    expect(group.primary).toBe(botwWiiU);
    expect(group.primaryChosen).toBe(true);
    expect(group.rows).toEqual([botwWiiU, botwSwitch]);
  });

  it('keeps an ungrouped game as one card per platform (Cotton)', () => {
    const cottonNgpc = row('cotton', NGPC, 'wantToPlay');
    const cottonPs1 = row('cotton', PS1, null);
    const groups = groupGamesByPlatform([cottonNgpc, cottonPs1], {
      primaryPlatforms: {},
      ungroupedGameIds: ['cotton'],
    });
    expect(groups.map((group) => group.key)).toEqual([
      gameRowKey(cottonNgpc),
      gameRowKey(cottonPs1),
    ]);
    expect(groups.every((group) => group.rows.length === 1)).toBe(true);
  });

  it('never groups Wishlist rows, or a Wishlist row with a Collection row', () => {
    const wishA = row('w', PC, null, { listType: 'wishlist' });
    const wishB = row('w', PS4, null, { listType: 'wishlist' });
    const owned = row('w', SWITCH, null);
    const groups = groupGamesByPlatform([wishA, wishB, owned]);
    expect(groups).toHaveLength(3);
    expect(groups.map((group) => group.key)).toEqual([
      gameRowKey(wishA),
      gameRowKey(wishB),
      gameRowKey(owned),
    ]);
  });

  it('gives a lone Collection row the row key, so a card key is stable per row', () => {
    const [group] = groupGamesByPlatform([lonelyGame]);
    expect(group.key).toBe(gameRowKey(lonelyGame));
  });
});

describe('displayedRow', () => {
  const [botw] = groupGamesByPlatform([botwSwitch, botwWiiU], {
    primaryPlatforms: { botw: WII_U },
    ungroupedGameIds: [],
  });

  it('shows the primary when unfiltered or when it matched', () => {
    expect(displayedRow(botw)).toBe(botwWiiU);
    expect(displayedRow(botw, [botwWiiU, botwSwitch])).toBe(botwWiiU);
  });

  it('shows the matching row when the primary was filtered out (Completed → Switch)', () => {
    expect(displayedRow(botw, [botwSwitch])).toBe(botwSwitch);
  });

  it('returns null when no row is visible', () => {
    expect(displayedRow(botw, [])).toBeNull();
  });
});

describe('earliestReleaseDate', () => {
  it('uses the earliest date across rows (Bayonetta: Xbox 360 before PC)', () => {
    expect(earliestReleaseDate([bayonettaPc, bayonetta360])).toBe('2009-10-29');
  });

  it('ignores rows without a readable date', () => {
    expect(
      earliestReleaseDate([row('g', PC, null, { releaseDate: 'soon' }), lisPc, bayonettaPc])
    ).toBe('2017-04-11');
    expect(earliestReleaseDate([lisPc, lisPs4])).toBeNull();
  });
});

describe('normalizers', () => {
  it('keeps only positive integer platform ids under non-empty game ids', () => {
    expect(
      normalizePrimaryPlatforms({ botw: WII_U, ' lis ': PS4, bad: 0, worse: 1.5, x: '48', '': 6 })
    ).toEqual({ botw: WII_U, lis: PS4 });
    expect(normalizePrimaryPlatforms(['botw'])).toEqual({});
    expect(normalizePrimaryPlatforms(null)).toEqual({});
  });

  it('trims, dedupes and sorts ungrouped ids', () => {
    expect(normalizeUngroupedGameIds([' pocket ', 'cotton', 'cotton', '', 7])).toEqual([
      'cotton',
      'pocket',
    ]);
    expect(normalizeUngroupedGameIds('cotton')).toEqual([]);
  });
});

describe('entry fallbacks', () => {
  function entry(platformIgdbId: number, overrides: Partial<GameEntry> = {}): GameEntry {
    return {
      igdbGameId: 'g',
      title: 'G',
      platformIgdbId,
      platform: String(platformIgdbId),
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

  it('borrows a rating from the primary first, then the rest, and only when it has none', () => {
    const unrated = entry(1);
    const other = entry(2, { rating: 2, createdAt: '2024-01-01T00:00:00.000Z' });
    const primary = entry(3, { rating: 4 });
    const settings = { primaryPlatforms: { g: 3 }, ungroupedGameIds: [] };
    const [group] = groupGamesByPlatform([unrated, other, primary], settings);
    expect(findRatingSource(unrated, group)).toBe(primary);
    expect(findRatingSource(other, group)).toBeNull();
    expect(lendsRating(primary, group)).toBe(true);
    expect(lendsRating(other, group)).toBe(false);

    const [unratedPrimary] = groupGamesByPlatform([unrated, other, entry(3)], settings);
    expect(findRatingSource(unrated, unratedPrimary)).toBe(other);
    expect(findRatingSource(unratedPrimary.primary, unratedPrimary)).toBe(other);

    const [allUnrated] = groupGamesByPlatform([unrated, entry(3)], settings);
    expect(findRatingSource(unrated, allUnrated)).toBeNull();
  });

  it('prefers the primary, then other rows, copying each set from one platform', () => {
    const shown = entry(1, { reviewScore: 80, reviewSource: 'metacritic' });
    const primary = entry(2, { hltbMainHours: 5 });
    const other = entry(3, { hltbMainHours: 9, hltbCompletionistHours: 20, reviewScore: 40 });
    const [group] = groupGamesByPlatform([shown, primary, other], {
      primaryPlatforms: { g: 2 },
      ungroupedGameIds: [],
    });
    const filled = withMetricsFallback(shown, group);
    expect(filled.hltbMainHours).toBe(5);
    expect(filled.hltbCompletionistHours).toBeUndefined();
    expect(filled.reviewScore).toBe(80);
  });

  it('returns the row itself when nothing is missing or nothing can fill it', () => {
    const shown = entry(1, { hltbMainHours: 3, metacriticScore: 70 });
    const bare = entry(2);
    const [group] = groupGamesByPlatform([shown, bare]);
    expect(withMetricsFallback(shown, group)).toBe(shown);
    expect(withMetricsFallback(bare, group)).not.toBe(bare);
    const [emptyGroup] = groupGamesByPlatform([entry(1), entry(2)]);
    expect(withMetricsFallback(emptyGroup.primary, emptyGroup)).toBe(emptyGroup.primary);
  });
});
