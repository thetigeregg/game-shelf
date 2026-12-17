import {
  CompatibilityStatus,
  DEFAULT_GAME_LIST_FILTERS,
  GameEntry,
  GameGroupByField,
  GameListFilters,
  GamePriority,
  GameRating,
  GameStatus,
  GameType,
  isGameRating,
} from '../../core/models/game.models';
import {
  isGameOnDiscount,
  normalizeBooleanFilter,
  normalizeCopyStatusFilter,
  normalizeGameRatingFilterList,
  normalizeGameStatusFilterList,
  normalizeGameTypeList,
  normalizeReleaseStatusFilter,
  normalizeStringList,
  normalizeTagFilterList,
} from '../../core/utils/game-filter-utils';
import {
  getGamePriorityFilterLabel,
  GAME_PRIORITY_OPTIONS,
  normalizeGamePriorityFilterList,
  resolveEffectiveGamePriority,
  resolveGamePriorityRank,
} from '../../core/utils/game-priority.util';
import { isCompatTrackedPlatform } from '../../core/data/emulation-compat-platforms';
import { hasCountedCopy, matchesCopyLocationFilter } from '../../core/data/game-copies';
import { PLATFORM_CATALOG } from '../../core/data/platform-catalog';
import {
  calculatePriceAdjustedTimeAdjustedScore,
  calculateTimeAdjustedScore,
  resolveEffectiveHltbHours,
  resolveEffectivePriceForGame,
  resolveNormalizedCriticScoreForGame,
} from '../../core/utils/time-adjusted-score.util';
import { isTasFeatureEnabled } from '../../core/config/runtime-config';
import {
  displayedRow,
  earliestReleaseDate,
  EMPTY_PLATFORM_GROUP_SETTINGS,
  findRatingSource,
  gameRowKey,
  groupGamesByPlatform,
  withMetricsFallback,
  type GamePlatformGroup,
  type GamePlatformGroupSettings,
} from '../../core/data/game-platform-groups';

export interface GameGroupSection {
  key: string;
  title: string;
  games: GameEntry[];
}

export interface GroupedGamesView {
  grouped: boolean;
  sections: GameGroupSection[];
  totalCount: number;
  /** Group by platform: each row sits in its own platform's section, so rows show one platform. */
  splitsPlatforms?: boolean;
}

/** Filtered rows folded into cards (docs/multi-platform-games.md). */
export interface GameCardsView {
  /** One entry per card: the row the card shows, in list order. */
  cards: GameEntry[];
  /** Card row key → the card's matching rows, primary first. Only cards with 2+ rows. */
  rowsByCardKey: Map<string, GameEntry[]>;
  /**
   * Card row key → the shown row with How Long to Beat and review score filled from another
   * platform when it has none. Only cards where something was filled. For the list row only:
   * the game page shows each platform's own values.
   */
  metricsByCardKey: Map<string, GameEntry>;
  /**
   * Row key → the row whose rating it shows, for ratings shared within a group: each unrated
   * row maps to the row it borrows from, and that row maps to itself.
   */
  ratingSourceByRowKey: ReadonlyMap<string, GameEntry>;
}

/** Sorts that read values a grouped card can take from another platform. */
const GROUP_AWARE_SORT_FIELDS: ReadonlySet<GameListFilters['sortField']> = new Set([
  'releaseDate',
  'releasingSoon',
  'hltb',
  'review',
  'metacritic',
  'tas',
  'ptas',
]);

export type PlatformDisplayNameMap = Record<string, string>;

interface NormalizedFilterGame {
  updatedAt: string;
  titleLower: string;
  platform: string;
  collections: Set<string>;
  developers: Set<string>;
  franchises: Set<string>;
  publishers: Set<string>;
  genres: Set<string>;
  tagNames: Set<string>;
  gameType: GameType | null;
  status: GameStatus | null;
  rating: GameRating | null;
  priority: GamePriority | null;
  compatStatus: CompatibilityStatus | null;
  effectiveHltbHours: number | null;
  releaseDate: string | null;
}

export class GameListFilteringEngine {
  private static readonly PLATFORM_DISPLAY_ALIAS_MAP: Record<string, string> = {
    'family computer': 'Nintendo Entertainment System',
    'family computer disk system': 'Nintendo Entertainment System',
    'super famicom': 'Super Nintendo Entertainment System',
    'new nintendo 3ds': 'Nintendo 3DS',
    'nintendo dsi': 'Nintendo DS',
    'e-reader / card-e reader': 'Game Boy Advance',
  };
  private readonly normalizedFilterGameByKey = new Map<string, NormalizedFilterGame>();
  private sortedGamesCache: {
    sourceGames: GameEntry[];
    sortField: GameListFilters['sortField'];
    sortDirection: GameListFilters['sortDirection'];
    timePreference: number;
    pricePreference: number;
    today: string | null;
    sortedGames: GameEntry[];
  } | null = null;
  private readonly platformOrderByKey = new Map<string, number>();
  private platformDisplayNameById = new Map<number, string>();
  private readonly platformNameById = PLATFORM_CATALOG.reduce((map, entry) => {
    const platformId =
      typeof entry.id === 'number' && Number.isInteger(entry.id) && entry.id > 0 ? entry.id : null;
    const platformName = entry.name.trim();

    if (platformId !== null && platformName.length > 0) {
      map.set(platformId, platformName);
    }

    return map;
  }, new Map<number, string>());
  private readonly canonicalCustomByPlatformNameKey = new Map<string, string>();
  private readonly canonicalPlatformNameKeyByCustomLabelKey = new Map<string, string>();
  private readonly canonicalPlatformLabelByCustomLabelKey = new Map<string, string>();

  private manualOnlyPlatformIgdbIds: readonly number[] = [];
  private platformGroupSettings: GamePlatformGroupSettings = EMPTY_PLATFORM_GROUP_SETTINGS;
  private platformGroupsCache: {
    sourceGames: GameEntry[];
    settings: GamePlatformGroupSettings;
    groupByRowKey: Map<string, GamePlatformGroup>;
    ratingSourceByRowKey: Map<string, GameEntry>;
  } | null = null;

  constructor(private readonly noneTagFilterValue: string) {}

  /** Platforms where only manual copies count, for the Copies filter. */
  setManualOnlyPlatformIds(platformIgdbIds: readonly number[]): void {
    this.manualOnlyPlatformIgdbIds = platformIgdbIds;
  }

  /** Primary picks and ungrouped games, for folding Collection rows into cards. */
  setPlatformGroupSettings(settings: GamePlatformGroupSettings): void {
    this.platformGroupSettings = settings;
  }

  /**
   * Folds filtered rows into cards: a game's matching Collection rows become one card showing
   * its primary row when it matched, else the first match by the default rule. Cards keep the
   * position of the row they show, except for sorts on values a card can take from another
   * platform: release dates use the earliest across all its rows, and How Long to Beat and
   * review scores fall back to another platform's when the shown row has none (How Long to
   * Beat only without an hours filter, which already judged each row on its own times).
   */
  groupIntoCards(
    allGames: GameEntry[],
    filteredGames: GameEntry[],
    sortField: GameListFilters['sortField'],
    sortDirection: GameListFilters['sortDirection'],
    timePreference = 15,
    pricePreference = 10,
    hltbFiltered = false
  ): GameCardsView {
    const { groupByRowKey, ratingSourceByRowKey } = this.getPlatformGroups(allGames);
    const visibleByGroup = new Map<GamePlatformGroup, Set<GameEntry>>();

    filteredGames.forEach((game) => {
      const group = groupByRowKey.get(gameRowKey(game));
      if (!group || group.rows.length < 2) {
        return;
      }
      const visible = visibleByGroup.get(group);
      if (visible) {
        visible.add(game);
      } else {
        visibleByGroup.set(group, new Set([game]));
      }
    });

    if (visibleByGroup.size === 0) {
      return {
        cards: filteredGames,
        rowsByCardKey: new Map(),
        metricsByCardKey: new Map(),
        ratingSourceByRowKey,
      };
    }

    const rowsByCardKey = new Map<string, GameEntry[]>();
    const metricsByCardKey = new Map<string, GameEntry>();
    const hiddenRows = new Set<GameEntry>();
    const sortStandInByCard = new Map<GameEntry, GameEntry>();

    visibleByGroup.forEach((visible, group) => {
      // Group rows are the stored entries, and filteredGames holds the same objects.
      const visibleRows = group.rows.filter((row) => visible.has(row));
      const shown = displayedRow(group, visibleRows);
      if (!shown) {
        return;
      }
      visibleRows.forEach((row) => {
        if (row !== shown) {
          hiddenRows.add(row);
        }
      });
      const key = gameRowKey(shown);
      if (visibleRows.length > 1) {
        rowsByCardKey.set(key, visibleRows);
      }
      // An hours filter judged each row on its own times, so don't borrow another platform's.
      const metrics = withMetricsFallback(shown, group, { fillHltb: !hltbFiltered });
      if (metrics !== shown) {
        metricsByCardKey.set(key, metrics);
      }
      sortStandInByCard.set(shown, { ...metrics, releaseDate: earliestReleaseDate(group.rows) });
    });

    const cards = filteredGames.filter((game) => !hiddenRows.has(game));

    if (!GROUP_AWARE_SORT_FIELDS.has(sortField)) {
      return { cards, rowsByCardKey, metricsByCardKey, ratingSourceByRowKey };
    }

    // Sort stand-ins carrying the card's values, then map back to the rows themselves.
    const cardByStandIn = new Map<GameEntry, GameEntry>();
    const standIns = cards.map((card) => {
      const standIn = sortStandInByCard.get(card) ?? card;
      cardByStandIn.set(standIn, card);
      return standIn;
    });
    const sorted = this.sortGames(
      standIns,
      sortField,
      sortDirection,
      timePreference,
      pricePreference,
      this.getDateOnly(new Date().toISOString())
    ).map((standIn) => cardByStandIn.get(standIn) ?? standIn);
    return { cards: sorted, rowsByCardKey, metricsByCardKey, ratingSourceByRowKey };
  }

  private getPlatformGroups(games: GameEntry[]): {
    groupByRowKey: ReadonlyMap<string, GamePlatformGroup>;
    ratingSourceByRowKey: ReadonlyMap<string, GameEntry>;
  } {
    const cache = this.platformGroupsCache;
    if (cache && cache.sourceGames === games && cache.settings === this.platformGroupSettings) {
      return cache;
    }
    const groupByRowKey = new Map<string, GamePlatformGroup>();
    const ratingSourceByRowKey = new Map<string, GameEntry>();
    groupGamesByPlatform(games, this.platformGroupSettings).forEach((group) => {
      group.rows.forEach((row) => {
        const key = gameRowKey(row);
        groupByRowKey.set(key, group);
        const ratingSource = findRatingSource(row, group);
        if (ratingSource) {
          ratingSourceByRowKey.set(key, ratingSource);
          ratingSourceByRowKey.set(gameRowKey(ratingSource), ratingSource);
        }
      });
    });
    const groups = {
      sourceGames: games,
      settings: this.platformGroupSettings,
      groupByRowKey,
      ratingSourceByRowKey,
    };
    this.platformGroupsCache = groups;
    return groups;
  }

  setPlatformOrder(platformNames: string[]): void {
    this.platformOrderByKey.clear();

    platformNames.forEach((name, index) => {
      const key = this.normalizePlatformOrderKey(name);

      if (key.length > 0 && !this.platformOrderByKey.has(key)) {
        this.platformOrderByKey.set(key, index);
      }
    });
  }

  setPlatformDisplayNames(displayNames: PlatformDisplayNameMap): void {
    const nextMap = new Map<number, string>();
    const nextCanonicalCustomByPlatformNameKey = new Map<string, string>();
    const nextCanonicalPlatformNameKeyByCustomLabelKey = new Map<string, string>();
    const nextCanonicalPlatformLabelByCustomLabelKey = new Map<string, string>();
    const customPlatformEntries: {
      customLabel: string;
      canonicalPlatformName: string;
      canonicalPlatformNameKey: string;
    }[] = [];

    Object.entries(displayNames).forEach(([rawKey, rawValue]) => {
      const platformId = Number.parseInt(rawKey, 10);
      const normalizedName = rawValue.trim();

      if (Number.isInteger(platformId) && platformId > 0 && normalizedName.length > 0) {
        nextMap.set(platformId, normalizedName);

        const platformName = this.platformNameById.get(platformId) ?? '';
        const platformNameKey = this.normalizePlatformKey(platformName);
        const canonicalPlatformName = this.getAliasedPlatformName(platformName);
        const canonicalPlatformNameKey = this.normalizePlatformKey(canonicalPlatformName);

        if (canonicalPlatformNameKey.length > 0) {
          customPlatformEntries.push({
            customLabel: normalizedName,
            canonicalPlatformName,
            canonicalPlatformNameKey,
          });
        }

        // Only treat custom labels on the canonical destination platform as canonical aliases.
        if (
          canonicalPlatformNameKey.length > 0 &&
          platformNameKey === canonicalPlatformNameKey &&
          !nextCanonicalCustomByPlatformNameKey.has(canonicalPlatformNameKey)
        ) {
          nextCanonicalCustomByPlatformNameKey.set(canonicalPlatformNameKey, normalizedName);
        }
      }
    });

    customPlatformEntries.forEach((entry) => {
      const customLabelKey = this.normalizePlatformKey(entry.customLabel);
      const canonicalLabel =
        nextCanonicalCustomByPlatformNameKey.get(entry.canonicalPlatformNameKey) ??
        entry.canonicalPlatformName;

      if (
        customLabelKey.length > 0 &&
        canonicalLabel.trim().length > 0 &&
        !nextCanonicalPlatformNameKeyByCustomLabelKey.has(customLabelKey)
      ) {
        nextCanonicalPlatformNameKeyByCustomLabelKey.set(
          customLabelKey,
          entry.canonicalPlatformNameKey
        );
      }

      if (
        customLabelKey.length > 0 &&
        canonicalLabel.trim().length > 0 &&
        !nextCanonicalPlatformLabelByCustomLabelKey.has(customLabelKey)
      ) {
        nextCanonicalPlatformLabelByCustomLabelKey.set(customLabelKey, canonicalLabel.trim());
      }
    });

    const unchanged =
      nextMap.size === this.platformDisplayNameById.size &&
      [...nextMap.entries()].every(
        ([platformId, name]) => this.platformDisplayNameById.get(platformId) === name
      );

    if (unchanged) {
      return;
    }

    this.platformDisplayNameById = nextMap;
    this.canonicalCustomByPlatformNameKey.clear();
    nextCanonicalCustomByPlatformNameKey.forEach((value, key) =>
      this.canonicalCustomByPlatformNameKey.set(key, value)
    );
    this.canonicalPlatformNameKeyByCustomLabelKey.clear();
    nextCanonicalPlatformNameKeyByCustomLabelKey.forEach((value, key) =>
      this.canonicalPlatformNameKeyByCustomLabelKey.set(key, value)
    );
    this.canonicalPlatformLabelByCustomLabelKey.clear();
    nextCanonicalPlatformLabelByCustomLabelKey.forEach((value, key) =>
      this.canonicalPlatformLabelByCustomLabelKey.set(key, value)
    );
    this.normalizedFilterGameByKey.clear();
    this.sortedGamesCache = null;
  }

  normalizeFilters(filters: GameListFilters): GameListFilters {
    const normalizedPlatforms = [
      ...new Set(
        normalizeStringList(filters.platform)
          .map((platform) => this.getCanonicalPlatformLabel(platform))
          .filter((platform) => platform.length > 0)
      ),
    ];
    const normalizedGenres = normalizeStringList(filters.genres);
    const normalizedCollections = normalizeStringList(filters.collections);
    const normalizedDevelopers = normalizeStringList(filters.developers);
    const normalizedFranchises = normalizeStringList(filters.franchises);
    const normalizedPublishers = normalizeStringList(filters.publishers);
    const normalizedGameTypes = normalizeGameTypeList(filters.gameTypes);
    const normalizedStatuses = normalizeGameStatusFilterList(filters.statuses);
    const normalizedTags = normalizeTagFilterList(filters.tags, this.noneTagFilterValue);
    const normalizedExcludedPlatforms = [
      ...new Set(
        normalizeStringList(filters.excludedPlatform)
          .map((platform) => this.getCanonicalPlatformLabel(platform))
          .filter((platform) => platform.length > 0)
      ),
    ];
    const normalizedExcludedGenres = normalizeStringList(filters.excludedGenres);
    const normalizedExcludedStatuses = normalizeGameStatusFilterList(
      filters.excludedStatuses
    ).filter((status) => status !== 'none');
    const normalizedExcludedTags = normalizeStringList(filters.excludedTags).filter(
      (tag) => tag !== this.noneTagFilterValue
    );
    const normalizedExcludedGameTypes = normalizeGameTypeList(filters.excludedGameTypes);
    const normalizedRatings = normalizeGameRatingFilterList(filters.ratings);
    const hltbMainHoursMin = this.normalizeFilterHours(filters.hltbMainHoursMin);
    const hltbMainHoursMax = this.normalizeFilterHours(filters.hltbMainHoursMax);

    return {
      ...DEFAULT_GAME_LIST_FILTERS,
      ...filters,
      platform: normalizedPlatforms,
      collections: normalizedCollections,
      developers: normalizedDevelopers,
      franchises: normalizedFranchises,
      publishers: normalizedPublishers,
      gameTypes: normalizedGameTypes,
      genres: normalizedGenres,
      statuses: normalizedStatuses,
      tags: normalizedTags,
      excludedPlatform: normalizedExcludedPlatforms,
      excludedGenres: normalizedExcludedGenres,
      excludedStatuses: normalizedExcludedStatuses,
      excludedTags: normalizedExcludedTags,
      excludedGameTypes: normalizedExcludedGameTypes,
      ratings: normalizedRatings,
      priorities: normalizeGamePriorityFilterList(filters.priorities),
      hltbMainHoursMin:
        hltbMainHoursMin !== null &&
        hltbMainHoursMax !== null &&
        hltbMainHoursMin > hltbMainHoursMax
          ? hltbMainHoursMax
          : hltbMainHoursMin,
      hltbMainHoursMax:
        hltbMainHoursMin !== null &&
        hltbMainHoursMax !== null &&
        hltbMainHoursMin > hltbMainHoursMax
          ? hltbMainHoursMin
          : hltbMainHoursMax,
      discounted: normalizeBooleanFilter(filters.discounted),
      releaseStatus: normalizeReleaseStatusFilter(filters.releaseStatus),
      copyStatus: normalizeCopyStatusFilter(filters.copyStatus),
      copyLocations: normalizeStringList(filters.copyLocations),
    };
  }

  extractPlatforms(games: GameEntry[]): string[] {
    return [
      ...new Set(
        games
          .map((game) =>
            this.getCanonicalPlatformLabel(
              this.getDisplayPlatformName(game),
              this.getDisplayPlatformIgdbId(game)
            )
          )
          .filter((platform) => platform.length > 0)
      ),
    ].sort((a, b) => this.comparePlatformNames(a, b));
  }

  extractGenres(games: GameEntry[]): string[] {
    const genreSet = new Set<string>();

    games.forEach((game) => {
      normalizeStringList(game.genres).forEach((genre) => genreSet.add(genre));
    });

    return Array.from(genreSet).sort((a, b) => this.compareTitles(a, b));
  }

  extractCollections(games: GameEntry[]): string[] {
    const collectionSet = new Set<string>();

    games.forEach((game) => {
      normalizeStringList(game.collections).forEach((collection) => collectionSet.add(collection));
    });

    return Array.from(collectionSet).sort((a, b) => this.compareTitles(a, b));
  }

  extractGameTypes(games: GameEntry[]): GameType[] {
    const gameTypeSet = new Set<GameType>();

    games.forEach((game) => {
      const gameType = game.gameType ?? null;

      if (gameType && normalizeGameTypeList([gameType]).length > 0) {
        gameTypeSet.add(gameType);
      }
    });

    return Array.from(gameTypeSet).sort((a, b) => a.localeCompare(b));
  }

  extractTags(games: GameEntry[]): string[] {
    const tagSet = new Set<string>();

    games.forEach((game) => {
      normalizeStringList((game.tags ?? []).map((tag) => tag.name)).forEach((tagName) =>
        tagSet.add(tagName)
      );
    });

    return Array.from(tagSet).sort((a, b) => this.compareTitles(a, b));
  }

  applyFiltersAndSort(
    games: GameEntry[],
    filters: GameListFilters,
    searchQuery: string,
    timePreference = 15,
    pricePreference = 10
  ): GameEntry[] {
    this.pruneNormalizedFilterCache(games);
    const normalizedSearchQuery = this.normalizeForSearch(searchQuery);
    const minMainHours = this.normalizeFilterHours(filters.hltbMainHoursMin);
    const maxMainHours = this.normalizeFilterHours(filters.hltbMainHoursMax);
    const sortedGames = this.getSortedGames(
      games,
      filters.sortField,
      filters.sortDirection,
      timePreference,
      pricePreference
    );

    if (
      normalizedSearchQuery.length === 0 &&
      !this.hasActiveFilterConstraints(filters, minMainHours, maxMainHours)
    ) {
      return sortedGames;
    }

    // The release status filter follows the device's local calendar date, not UTC.
    const localToday = filters.releaseStatus !== 'all' ? this.getLocalDateOnly() : null;

    // A grouped game is rated once: an unrated platform counts as having its group's rating.
    const ratingSourceByRowKey =
      filters.ratings.length > 0 ? this.getPlatformGroups(games).ratingSourceByRowKey : null;

    return sortedGames.filter((game) =>
      this.matchesFilters(
        game,
        filters,
        normalizedSearchQuery,
        minMainHours,
        maxMainHours,
        localToday,
        ratingSourceByRowKey?.get(gameRowKey(game))?.rating ?? null
      )
    );
  }

  /**
   * Sections for the list. `rowsByCardKey` (from groupIntoCards) lets group by platform list a
   * card under every platform it matched, each time as that platform's row.
   */
  buildGroupedView(
    games: GameEntry[],
    groupBy: GameGroupByField,
    rowsByCardKey: ReadonlyMap<string, GameEntry[]> = new Map()
  ): GroupedGamesView {
    if (groupBy === 'none') {
      return {
        grouped: false,
        sections: [{ key: 'none', title: 'All Games', games }],
        totalCount: games.length,
      };
    }

    const sectionsMap = new Map<string, GameEntry[]>();
    const splitsPlatforms = groupBy === 'platform' && rowsByCardKey.size > 0;
    const sectionRows = splitsPlatforms
      ? games.flatMap((game) => rowsByCardKey.get(gameRowKey(game)) ?? [game])
      : games;

    sectionRows.forEach((game) => {
      this.getGroupTitlesForGame(game, groupBy).forEach((title) => {
        const normalized = title.trim();

        if (!sectionsMap.has(normalized)) {
          sectionsMap.set(normalized, []);
        }

        sectionsMap.get(normalized)?.push(game);
      });
    });

    const sortedSections = [...sectionsMap.entries()]
      .sort(([left], [right]) => this.compareGroupTitles(left, right, groupBy))
      .map(([title, groupedGames]) => ({
        key: `${groupBy}-${title}`,
        title,
        games: groupedGames,
      }));

    return {
      grouped: true,
      sections: sortedSections,
      totalCount: games.length,
      ...(splitsPlatforms ? { splitsPlatforms } : {}),
    };
  }

  private getGroupTitlesForGame(game: GameEntry, groupBy: GameGroupByField): string[] {
    const noGroupLabel = this.getNoGroupLabel(groupBy);

    if (groupBy === 'platform') {
      return [
        this.getCanonicalPlatformLabel(
          this.getDisplayPlatformName(game),
          this.getDisplayPlatformIgdbId(game)
        ) || noGroupLabel,
      ];
    }

    if (groupBy === 'releaseYear') {
      return [game.releaseYear ? String(game.releaseYear) : noGroupLabel];
    }

    if (groupBy === 'priority') {
      const priority = resolveEffectiveGamePriority(game);
      return [priority !== null ? getGamePriorityFilterLabel(priority) : noGroupLabel];
    }

    if (groupBy === 'tag') {
      const tagNames = normalizeStringList((game.tags ?? []).map((tag) => tag.name));
      return tagNames.length > 0 ? tagNames : [noGroupLabel];
    }

    if (groupBy === 'developer') {
      return this.getMetadataGroupValues(game.developers, noGroupLabel);
    }

    if (groupBy === 'franchise') {
      return this.getMetadataGroupValues(game.franchises, noGroupLabel);
    }

    if (groupBy === 'collection') {
      return this.getMetadataGroupValues(game.collections, noGroupLabel);
    }

    if (groupBy === 'genre') {
      return this.getMetadataGroupValues(game.genres, noGroupLabel);
    }

    if (groupBy === 'publisher') {
      return this.getMetadataGroupValues(game.publishers, noGroupLabel);
    }

    return ['All Games'];
  }

  private getMetadataGroupValues(values: string[] | undefined, fallback: string): string[] {
    const normalizedValues = normalizeStringList(values);
    return normalizedValues.length > 0 ? normalizedValues : [fallback];
  }

  private compareGroupTitles(left: string, right: string, groupBy: GameGroupByField): number {
    // Highest first, so games without a priority belong at the end rather than the top.
    if (groupBy === 'priority') {
      return this.getPriorityGroupRank(left) - this.getPriorityGroupRank(right);
    }

    const noGroupLabel = this.getNoGroupLabel(groupBy);

    if (left === noGroupLabel && right !== noGroupLabel) {
      return -1;
    }

    if (right === noGroupLabel && left !== noGroupLabel) {
      return 1;
    }

    if (groupBy === 'releaseYear') {
      const leftYear = Number.parseInt(left, 10);
      const rightYear = Number.parseInt(right, 10);

      if (!Number.isNaN(leftYear) && !Number.isNaN(rightYear) && leftYear !== rightYear) {
        return rightYear - leftYear;
      }
    }

    if (groupBy === 'platform') {
      return this.comparePlatformNames(left, right);
    }

    return this.compareTitles(left, right);
  }

  private getPriorityGroupRank(title: string): number {
    const index = GAME_PRIORITY_OPTIONS.findIndex((option) => option.label === title);
    return index >= 0 ? index : GAME_PRIORITY_OPTIONS.length;
  }

  private comparePlatformNames(left: string, right: string): number {
    const leftRank = this.getPlatformOrderRank(left);
    const rightRank = this.getPlatformOrderRank(right);

    if (leftRank !== null && rightRank !== null && leftRank !== rightRank) {
      return leftRank - rightRank;
    }

    if (leftRank !== null && rightRank === null) {
      return -1;
    }

    if (leftRank === null && rightRank !== null) {
      return 1;
    }

    return this.compareTitles(left, right);
  }

  private getPlatformOrderRank(value: string): number | null {
    const key = this.normalizePlatformOrderKey(value);
    const directRank = this.platformOrderByKey.get(key);

    if (typeof directRank === 'number') {
      return directRank;
    }

    const canonicalPlatformNameKey = this.canonicalPlatformNameKeyByCustomLabelKey.get(key);

    if (canonicalPlatformNameKey) {
      return this.platformOrderByKey.get(canonicalPlatformNameKey) ?? null;
    }

    return null;
  }

  private normalizePlatformOrderKey(value: string): string {
    return this.normalizePlatformKey(this.getAliasedPlatformName(value));
  }

  private getCanonicalPlatformLabel(
    value: string | null | undefined,
    platformIgdbId?: number | null
  ): string {
    const trimmed = (value ?? '').trim();

    if (trimmed.length === 0) {
      return '';
    }

    const trimmedKey = this.normalizePlatformKey(trimmed);
    const canonicalLabelFromCustom = this.canonicalPlatformLabelByCustomLabelKey.get(trimmedKey);

    if (
      typeof canonicalLabelFromCustom === 'string' &&
      canonicalLabelFromCustom.trim().length > 0
    ) {
      return canonicalLabelFromCustom.trim();
    }

    const aliased = this.getAliasedPlatformName(trimmed);
    const aliasedKey = this.normalizePlatformKey(aliased);
    const aliasWasApplied =
      trimmedKey.length > 0 && aliasedKey.length > 0 && trimmedKey !== aliasedKey;
    const canonicalCustomName = this.canonicalCustomByPlatformNameKey.get(aliasedKey);

    if (typeof canonicalCustomName === 'string' && canonicalCustomName.trim().length > 0) {
      return canonicalCustomName.trim();
    }

    if (aliasWasApplied) {
      return aliased;
    }

    const platformId =
      typeof platformIgdbId === 'number' && Number.isInteger(platformIgdbId) && platformIgdbId > 0
        ? platformIgdbId
        : null;

    if (platformId !== null) {
      const customName = this.platformDisplayNameById.get(platformId);

      if (typeof customName === 'string' && customName.trim().length > 0) {
        return customName.trim();
      }
    }

    return aliased;
  }

  private getAliasedPlatformName(value: string | null | undefined): string {
    const trimmed = (value ?? '').trim();

    if (trimmed.length === 0) {
      return '';
    }

    const normalizedKey = this.normalizePlatformKey(trimmed);
    return GameListFilteringEngine.PLATFORM_DISPLAY_ALIAS_MAP[normalizedKey] ?? trimmed;
  }

  private normalizePlatformKey(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  private getNoGroupLabel(groupBy: GameGroupByField): string {
    if (groupBy === 'platform') {
      return '[No Platform]';
    }

    if (groupBy === 'developer') {
      return '[No Developer]';
    }

    if (groupBy === 'franchise') {
      return '[No Franchise]';
    }

    if (groupBy === 'collection') {
      return '[No Series]';
    }

    if (groupBy === 'tag') {
      return '[No Tag]';
    }

    if (groupBy === 'genre') {
      return '[No Genre]';
    }

    if (groupBy === 'publisher') {
      return '[No Publisher]';
    }

    if (groupBy === 'releaseYear') {
      return '[No Release Year]';
    }

    if (groupBy === 'priority') {
      return '[No Priority]';
    }

    return '[No Group]';
  }

  private matchesFilters(
    game: GameEntry,
    filters: GameListFilters,
    normalizedSearchQuery: string,
    minMainHours: number | null,
    maxMainHours: number | null,
    localToday: string | null,
    borrowedRating: GameRating | null
  ): boolean {
    const normalized = this.getNormalizedFilterGame(game);

    if (
      normalizedSearchQuery.length > 0 &&
      !normalized.titleLower.includes(normalizedSearchQuery)
    ) {
      return false;
    }

    if (filters.platform.length > 0 && !filters.platform.includes(normalized.platform)) {
      return false;
    }

    if (
      filters.genres.length > 0 &&
      !filters.genres.some((selectedGenre) => normalized.genres.has(selectedGenre))
    ) {
      return false;
    }

    if (filters.discounted && game.listType === 'wishlist' && !isGameOnDiscount(game)) {
      return false;
    }

    if (
      filters.copyStatus !== 'all' &&
      game.listType === 'collection' &&
      hasCountedCopy(game, this.manualOnlyPlatformIgdbIds) !== (filters.copyStatus === 'hasCopy')
    ) {
      return false;
    }

    if (
      filters.copyLocations.length > 0 &&
      game.listType === 'collection' &&
      !matchesCopyLocationFilter(game, filters.copyLocations, this.manualOnlyPlatformIgdbIds)
    ) {
      return false;
    }

    if (filters.releaseStatus !== 'all' && game.listType === 'wishlist') {
      // Games without a usable release date are treated as unreleased.
      const isReleased =
        normalized.releaseDate !== null &&
        localToday !== null &&
        normalized.releaseDate <= localToday;

      if (isReleased !== (filters.releaseStatus === 'released')) {
        return false;
      }
    }

    if (
      filters.collections.length > 0 &&
      !filters.collections.some((selectedCollection) =>
        normalized.collections.has(selectedCollection)
      )
    ) {
      return false;
    }

    if (
      filters.developers.length > 0 &&
      !filters.developers.some((selectedDeveloper) => normalized.developers.has(selectedDeveloper))
    ) {
      return false;
    }

    if (
      filters.franchises.length > 0 &&
      !filters.franchises.some((selectedFranchise) => normalized.franchises.has(selectedFranchise))
    ) {
      return false;
    }

    if (
      filters.publishers.length > 0 &&
      !filters.publishers.some((selectedPublisher) => normalized.publishers.has(selectedPublisher))
    ) {
      return false;
    }

    if (filters.gameTypes.length > 0) {
      const gameType = normalized.gameType;

      if (!gameType || !filters.gameTypes.includes(gameType)) {
        return false;
      }
    }

    if (filters.statuses.length > 0) {
      const gameStatus = normalized.status;
      const matchesNone = gameStatus === null && filters.statuses.includes('none');
      const matchesStatus = gameStatus !== null && filters.statuses.includes(gameStatus);

      if (!matchesNone && !matchesStatus) {
        return false;
      }
    }

    if (filters.tags.length > 0) {
      if (!this.matchesTagFilter(normalized.tagNames, filters.tags)) {
        return false;
      }
    }

    if (
      filters.excludedPlatform.length > 0 &&
      filters.excludedPlatform.includes(normalized.platform)
    ) {
      return false;
    }

    if (
      filters.excludedGenres.length > 0 &&
      filters.excludedGenres.some((excludedGenre) => normalized.genres.has(excludedGenre))
    ) {
      return false;
    }

    if (filters.excludedStatuses.length > 0) {
      const gameStatus = normalized.status;
      const matchesStatus = gameStatus !== null && filters.excludedStatuses.includes(gameStatus);

      if (matchesStatus) {
        return false;
      }
    }

    if (
      filters.excludedTags.length > 0 &&
      this.matchesTagFilter(normalized.tagNames, filters.excludedTags)
    ) {
      return false;
    }

    if (filters.excludedGameTypes.length > 0) {
      const gameType = normalized.gameType;

      if (gameType && filters.excludedGameTypes.includes(gameType)) {
        return false;
      }
    }

    if (
      filters.priorities.length > 0 &&
      !filters.priorities.includes(normalized.priority ?? 'none')
    ) {
      return false;
    }

    if (filters.ratings.length > 0) {
      const gameRating = normalized.rating ?? borrowedRating;
      const matchesNone = gameRating === null && filters.ratings.includes('none');
      const matchesRating = gameRating !== null && filters.ratings.includes(gameRating);

      if (!matchesNone && !matchesRating) {
        return false;
      }
    }

    if (filters.compatibility.length > 0) {
      const compatStatus = normalized.compatStatus;
      const platformIgdbId = this.getDisplayPlatformIgdbId(game);
      const matchesGuaranteed =
        filters.compatibility.includes('guaranteed') &&
        platformIgdbId !== null &&
        !isCompatTrackedPlatform(platformIgdbId);
      const matchesStatus = compatStatus !== null && filters.compatibility.includes(compatStatus);

      if (!matchesGuaranteed && !matchesStatus) {
        return false;
      }
    }

    if (filters.excludedCompatibility.length > 0) {
      const compatStatus = normalized.compatStatus;
      const platformIgdbId = this.getDisplayPlatformIgdbId(game);
      const matchesGuaranteed =
        filters.excludedCompatibility.includes('guaranteed') &&
        platformIgdbId !== null &&
        !isCompatTrackedPlatform(platformIgdbId);
      const matchesStatus =
        compatStatus !== null && filters.excludedCompatibility.includes(compatStatus);

      if (matchesGuaranteed || matchesStatus) {
        return false;
      }
    }

    const gameMainHours = normalized.effectiveHltbHours;

    if (gameMainHours !== null) {
      if (minMainHours !== null && gameMainHours < minMainHours) {
        return false;
      }

      if (maxMainHours !== null && gameMainHours > maxMainHours) {
        return false;
      }
    }

    const gameDate = normalized.releaseDate;

    if (filters.releaseDateFrom && (!gameDate || gameDate < filters.releaseDateFrom)) {
      return false;
    }

    if (filters.releaseDateTo && (!gameDate || gameDate > filters.releaseDateTo)) {
      return false;
    }

    return true;
  }

  private getSortedGames(
    games: GameEntry[],
    sortField: GameListFilters['sortField'],
    sortDirection: GameListFilters['sortDirection'],
    timePreference: number,
    pricePreference: number
  ): GameEntry[] {
    const existingCache = this.sortedGamesCache;
    const cachePricePreference =
      sortField === 'ptas' && isTasFeatureEnabled() ? pricePreference : 0;
    const today = this.getDateOnly(new Date().toISOString());
    const cacheToday =
      sortField === 'releasingSoon' ||
      ((sortField === 'ptas' || sortField === 'tas') && isTasFeatureEnabled())
        ? today
        : null;

    if (
      existingCache &&
      existingCache.sourceGames === games &&
      existingCache.sortField === sortField &&
      existingCache.sortDirection === sortDirection &&
      existingCache.timePreference === timePreference &&
      existingCache.pricePreference === cachePricePreference &&
      existingCache.today === cacheToday
    ) {
      return existingCache.sortedGames;
    }

    const sortedGames = this.sortGames(
      games,
      sortField,
      sortDirection,
      timePreference,
      pricePreference,
      today
    );
    this.sortedGamesCache = {
      sourceGames: games,
      sortField,
      sortDirection,
      timePreference,
      pricePreference: cachePricePreference,
      today: cacheToday,
      sortedGames,
    };
    return sortedGames;
  }

  private sortGames(
    games: GameEntry[],
    sortField: GameListFilters['sortField'],
    sortDirection: GameListFilters['sortDirection'],
    timePreference: number,
    pricePreference: number,
    today: string | null
  ): GameEntry[] {
    return sortField === 'metacritic' || sortField === 'review'
      ? [...games].sort((left, right) => this.compareGamesByMetacritic(left, right, sortDirection))
      : sortField === 'price'
        ? [...games].sort((left, right) => this.compareGamesByPrice(left, right, sortDirection))
        : sortField === 'ptas' && isTasFeatureEnabled()
          ? [...games].sort((left, right) =>
              this.compareGamesByPriceAdjustedTimeAdjustedScore(
                left,
                right,
                sortDirection,
                timePreference,
                pricePreference,
                today
              )
            )
          : sortField === 'tas' && isTasFeatureEnabled()
            ? [...games].sort((left, right) =>
                this.compareGamesByTimeAdjustedScore(
                  left,
                  right,
                  sortDirection,
                  timePreference,
                  today
                )
              )
            : sortField === 'releaseDate'
              ? [...games].sort((left, right) =>
                  this.compareReleaseDatesUnknownLast(left, right, sortDirection)
                )
              : sortField === 'releasingSoon'
                ? [...games].sort((left, right) =>
                    this.compareGamesByReleasingSoon(left, right, today)
                  )
                : sortField === 'priority'
                  ? [...games].sort((left, right) =>
                      this.compareNumericSortValues(
                        resolveGamePriorityRank(left),
                        resolveGamePriorityRank(right),
                        sortDirection,
                        left,
                        right
                      )
                    )
                  : this.applySortDirection(
                      [...games].sort((left, right) => this.compareGames(left, right, sortField)),
                      sortDirection
                    );
  }

  private applySortDirection(
    sortedAsc: GameEntry[],
    sortDirection: GameListFilters['sortDirection']
  ): GameEntry[] {
    if (sortDirection !== 'desc') {
      return sortedAsc;
    }

    return [...sortedAsc].reverse();
  }

  private hasActiveFilterConstraints(
    filters: GameListFilters,
    minMainHours: number | null,
    maxMainHours: number | null
  ): boolean {
    return (
      filters.platform.length > 0 ||
      filters.genres.length > 0 ||
      filters.collections.length > 0 ||
      filters.developers.length > 0 ||
      filters.franchises.length > 0 ||
      filters.publishers.length > 0 ||
      filters.gameTypes.length > 0 ||
      filters.statuses.length > 0 ||
      filters.tags.length > 0 ||
      filters.excludedPlatform.length > 0 ||
      filters.excludedGenres.length > 0 ||
      filters.excludedStatuses.length > 0 ||
      filters.excludedTags.length > 0 ||
      filters.excludedGameTypes.length > 0 ||
      filters.ratings.length > 0 ||
      filters.priorities.length > 0 ||
      filters.compatibility.length > 0 ||
      filters.excludedCompatibility.length > 0 ||
      minMainHours !== null ||
      maxMainHours !== null ||
      !!filters.releaseDateFrom ||
      !!filters.releaseDateTo ||
      filters.discounted ||
      filters.releaseStatus !== 'all' ||
      filters.copyStatus !== 'all' ||
      filters.copyLocations.length > 0
    );
  }

  private pruneNormalizedFilterCache(games: GameEntry[]): void {
    const activeKeys = new Set(games.map((game) => this.getGameKey(game)));

    this.normalizedFilterGameByKey.forEach((_value, key) => {
      if (!activeKeys.has(key)) {
        this.normalizedFilterGameByKey.delete(key);
      }
    });
  }

  private getNormalizedFilterGame(game: GameEntry): NormalizedFilterGame {
    const gameKey = this.getGameKey(game);
    const existing = this.normalizedFilterGameByKey.get(gameKey);
    const gameUpdatedAt = typeof game.updatedAt === 'string' ? game.updatedAt : '';

    if (existing && existing.updatedAt === gameUpdatedAt) {
      return existing;
    }

    const normalized: NormalizedFilterGame = {
      updatedAt: gameUpdatedAt,
      titleLower: this.normalizeForSearch(this.getDisplayTitle(game)),
      platform: this.getCanonicalPlatformLabel(
        this.getDisplayPlatformName(game),
        this.getDisplayPlatformIgdbId(game)
      ),
      collections: new Set(normalizeStringList(game.collections)),
      developers: new Set(normalizeStringList(game.developers)),
      franchises: new Set(normalizeStringList(game.franchises)),
      publishers: new Set(normalizeStringList(game.publishers)),
      genres: new Set(normalizeStringList(game.genres)),
      tagNames: new Set(normalizeStringList((game.tags ?? []).map((tag) => tag.name))),
      gameType: game.gameType ?? null,
      status: this.normalizeStatus(game.status),
      rating: this.normalizeRating(game.rating),
      priority: resolveEffectiveGamePriority(game),
      compatStatus: game.compatStatus ?? null,
      effectiveHltbHours: this.selectEffectiveHltbHours(game),
      releaseDate: this.getDateOnly(game.releaseDate),
    };

    this.normalizedFilterGameByKey.set(gameKey, normalized);
    return normalized;
  }

  private normalizeForSearch(value: string | null | undefined): string {
    return (value ?? '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  private matchesTagFilter(tagNames: Set<string>, filterTags: string[]): boolean {
    const matchesNoneTagFilter = filterTags.includes(this.noneTagFilterValue);
    const selectedTagNames = filterTags.filter((tag) => tag !== this.noneTagFilterValue);
    const matchesSelectedTag = selectedTagNames.some((selectedTag) => tagNames.has(selectedTag));
    const matchesNoTags = matchesNoneTagFilter && tagNames.size === 0;
    return matchesSelectedTag || matchesNoTags;
  }

  private sortGamesByTitleFallback(left: GameEntry, right: GameEntry): number {
    return this.compareTitles(this.getDisplayTitle(left), this.getDisplayTitle(right));
  }

  private compareGames(
    left: GameEntry,
    right: GameEntry,
    sortField: GameListFilters['sortField']
  ): number {
    if (sortField === 'title') {
      return this.sortGamesByTitleFallback(left, right);
    }

    if (sortField === 'platform') {
      const leftPlatform =
        this.getCanonicalPlatformLabel(
          this.getDisplayPlatformName(left),
          this.getDisplayPlatformIgdbId(left)
        ) || 'Unknown platform';
      const rightPlatform =
        this.getCanonicalPlatformLabel(
          this.getDisplayPlatformName(right),
          this.getDisplayPlatformIgdbId(right)
        ) || 'Unknown platform';
      const platformCompare = leftPlatform.localeCompare(rightPlatform, undefined, {
        sensitivity: 'base',
      });

      if (platformCompare !== 0) {
        return platformCompare;
      }

      return this.sortGamesByTitleFallback(left, right);
    }

    if (sortField === 'createdAt') {
      const leftCreatedAt = Date.parse(this.getSortCreatedAt(left));
      const rightCreatedAt = Date.parse(this.getSortCreatedAt(right));
      const leftValid = Number.isNaN(leftCreatedAt) ? null : leftCreatedAt;
      const rightValid = Number.isNaN(rightCreatedAt) ? null : rightCreatedAt;

      if (leftValid !== null && rightValid !== null && leftValid !== rightValid) {
        return leftValid - rightValid;
      }

      if (leftValid !== null && rightValid === null) {
        return -1;
      }

      if (leftValid === null && rightValid !== null) {
        return 1;
      }

      return this.sortGamesByTitleFallback(left, right);
    }

    if (sortField === 'hltb') {
      const leftHltb = this.selectSortHltbHours(left);
      const rightHltb = this.selectSortHltbHours(right);

      if (leftHltb === null && rightHltb === null) {
        return this.sortGamesByTitleFallback(left, right);
      }

      if (leftHltb === null) {
        return -1;
      }

      if (rightHltb === null) {
        return 1;
      }

      if (leftHltb !== rightHltb) {
        return leftHltb - rightHltb;
      }

      return this.sortGamesByTitleFallback(left, right);
    }

    const leftDate = this.getDateOnly(left.releaseDate);
    const rightDate = this.getDateOnly(right.releaseDate);

    if (leftDate && rightDate) {
      return leftDate.localeCompare(rightDate);
    }

    if (leftDate) {
      return -1;
    }

    if (rightDate) {
      return 1;
    }

    return this.sortGamesByTitleFallback(left, right);
  }

  private compareTitles(leftTitle: string, rightTitle: string): number {
    const normalizedLeft = this.normalizeTitleForSort(leftTitle);
    const normalizedRight = this.normalizeTitleForSort(rightTitle);
    const normalizedCompare = normalizedLeft.localeCompare(normalizedRight, undefined, {
      sensitivity: 'base',
    });

    if (normalizedCompare !== 0) {
      return normalizedCompare;
    }

    return leftTitle.localeCompare(rightTitle, undefined, { sensitivity: 'base' });
  }

  private normalizeTitleForSort(title: string): string {
    const normalized = typeof title === 'string' ? title.trim() : '';
    return normalized.replace(/^(?:the|a)\s+/i, '');
  }

  private getDateOnly(releaseDate: string | null): string | null {
    if (typeof releaseDate !== 'string' || releaseDate.length < 10) {
      return null;
    }

    const dateOnly = releaseDate.slice(0, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly);

    if (!match) {
      return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    if (month < 1 || month > 12 || day < 1) {
      return null;
    }

    // Day 0 of the following month is the last day of this one.
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate() ? dateOnly : null;
  }

  private getLocalDateOnly(now: Date = new Date()): string {
    const year = String(now.getFullYear()).padStart(4, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  private resolveReleaseDateStatus(
    game: GameEntry,
    today: string | null
  ): 'past' | 'future' | 'unknown' {
    const dateOnly = this.getDateOnly(game.releaseDate);

    if (!dateOnly) {
      return 'unknown';
    }

    return today !== null && dateOnly > today ? 'future' : 'past';
  }

  private normalizeFilterHours(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private selectEffectiveHltbHours(game: GameEntry): number | null {
    const main = this.normalizeFilterHours(game.hltbMainHours);

    if (main !== null) {
      return main;
    }

    const mainExtra = this.normalizeFilterHours(game.hltbMainExtraHours);

    if (mainExtra !== null) {
      return mainExtra;
    }

    return this.normalizeFilterHours(game.hltbCompletionistHours);
  }

  private selectSortHltbHours(game: GameEntry): number | null {
    const candidates = [game.hltbMainHours, game.hltbMainExtraHours, game.hltbCompletionistHours];

    for (const candidate of candidates) {
      if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
        return candidate;
      }
    }

    return null;
  }

  private compareGamesByMetacritic(
    left: GameEntry,
    right: GameEntry,
    sortDirection: GameListFilters['sortDirection']
  ): number {
    return this.compareNumericSortValues(
      resolveNormalizedCriticScoreForGame(left),
      resolveNormalizedCriticScoreForGame(right),
      sortDirection,
      left,
      right
    );
  }

  private compareGamesByTimeAdjustedScore(
    left: GameEntry,
    right: GameEntry,
    sortDirection: GameListFilters['sortDirection'],
    timePreference: number,
    today: string | null
  ): number {
    const leftTier = this.classifyTasTier(left, timePreference, today);
    const rightTier = this.classifyTasTier(right, timePreference, today);

    if (leftTier.tier !== rightTier.tier) {
      return leftTier.tier - rightTier.tier;
    }

    if (leftTier.tier === 4) {
      return this.compareReleaseDatesUnknownLast(left, right, sortDirection);
    }

    return this.compareNumericSortValues(
      leftTier.value,
      rightTier.value,
      sortDirection,
      left,
      right
    );
  }

  private classifyTasTier(
    game: GameEntry,
    timePreference: number,
    today: string | null
  ): { tier: 1 | 2 | 3 | 4; value: number | null } {
    if (this.resolveReleaseDateStatus(game, today) === 'past') {
      const reviewScore = resolveNormalizedCriticScoreForGame(game);
      const hltbHours = resolveEffectiveHltbHours(game);

      if (reviewScore !== null && hltbHours !== null) {
        return {
          tier: 1,
          value: calculateTimeAdjustedScore(reviewScore, hltbHours, timePreference),
        };
      }

      if (hltbHours !== null) {
        return { tier: 2, value: -hltbHours };
      }

      if (reviewScore !== null) {
        return { tier: 3, value: reviewScore };
      }
    }

    return { tier: 4, value: null };
  }

  private compareGamesByPriceAdjustedTimeAdjustedScore(
    left: GameEntry,
    right: GameEntry,
    sortDirection: GameListFilters['sortDirection'],
    timePreference: number,
    pricePreference: number,
    today: string | null
  ): number {
    const leftTier = this.classifyWishlistPtasTier(left, timePreference, pricePreference, today);
    const rightTier = this.classifyWishlistPtasTier(right, timePreference, pricePreference, today);

    if (leftTier.tier !== rightTier.tier) {
      return leftTier.tier - rightTier.tier;
    }

    if (leftTier.tier === 5) {
      return this.compareReleaseDatesUnknownLast(left, right, sortDirection);
    }

    return this.compareNumericSortValues(
      leftTier.value,
      rightTier.value,
      sortDirection,
      left,
      right
    );
  }

  private classifyWishlistPtasTier(
    game: GameEntry,
    timePreference: number,
    pricePreference: number,
    today: string | null
  ): { tier: 1 | 2 | 3 | 4 | 5; value: number | null } {
    if (this.resolveReleaseDateStatus(game, today) === 'past') {
      const price = resolveEffectivePriceForGame(game);
      const reviewScore = resolveNormalizedCriticScoreForGame(game);
      const hltbHours = resolveEffectiveHltbHours(game);

      if (price !== null && reviewScore !== null && hltbHours !== null) {
        return {
          tier: 1,
          value: calculatePriceAdjustedTimeAdjustedScore(
            reviewScore,
            hltbHours,
            timePreference,
            price,
            pricePreference
          ),
        };
      }

      if (price !== null) {
        return { tier: 2, value: -price };
      }

      if (reviewScore !== null && hltbHours !== null) {
        return {
          tier: 3,
          value: calculateTimeAdjustedScore(reviewScore, hltbHours, timePreference),
        };
      }

      if (reviewScore !== null) {
        return { tier: 4, value: reviewScore };
      }
    }

    return { tier: 5, value: null };
  }

  private compareReleaseDatesUnknownLast(
    left: GameEntry,
    right: GameEntry,
    sortDirection: GameListFilters['sortDirection']
  ): number {
    const leftDate = this.getDateOnly(left.releaseDate);
    const rightDate = this.getDateOnly(right.releaseDate);

    if (leftDate === null && rightDate === null) {
      return this.sortGamesByTitleFallback(left, right);
    }

    if (leftDate === null) {
      return 1;
    }

    if (rightDate === null) {
      return -1;
    }

    if (leftDate !== rightDate) {
      return sortDirection === 'desc'
        ? rightDate.localeCompare(leftDate)
        : leftDate.localeCompare(rightDate);
    }

    return this.sortGamesByTitleFallback(left, right);
  }

  private compareGamesByReleasingSoon(
    left: GameEntry,
    right: GameEntry,
    today: string | null
  ): number {
    const leftDate = this.getDateOnly(left.releaseDate);
    const rightDate = this.getDateOnly(right.releaseDate);
    const leftTier = this.classifyReleasingSoonTier(leftDate, today);
    const rightTier = this.classifyReleasingSoonTier(rightDate, today);

    if (leftTier !== rightTier) {
      return leftTier - rightTier;
    }

    if (leftDate !== null && rightDate !== null && leftDate !== rightDate) {
      return leftTier === 1 ? leftDate.localeCompare(rightDate) : rightDate.localeCompare(leftDate);
    }

    return this.sortGamesByTitleFallback(left, right);
  }

  private classifyReleasingSoonTier(dateOnly: string | null, today: string | null): 1 | 2 | 3 {
    if (dateOnly === null) {
      return 2;
    }

    return today !== null && dateOnly < today ? 3 : 1;
  }

  private compareGamesByPrice(
    left: GameEntry,
    right: GameEntry,
    sortDirection: GameListFilters['sortDirection']
  ): number {
    const leftValue = this.resolveSortPriceAmount(left);
    const rightValue = this.resolveSortPriceAmount(right);

    return this.compareNumericSortValues(leftValue, rightValue, sortDirection, left, right);
  }

  private resolveSortPriceAmount(game: GameEntry): number | null {
    if (game.priceIsFree === true) {
      return 0;
    }

    const amount = game.priceAmount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return null;
    }

    return amount;
  }

  private compareNumericSortValues(
    leftValue: number | null,
    rightValue: number | null,
    sortDirection: GameListFilters['sortDirection'],
    left: GameEntry,
    right: GameEntry
  ): number {
    if (leftValue === null && rightValue === null) {
      return this.sortGamesByTitleFallback(left, right);
    }

    if (leftValue === null) {
      return 1;
    }

    if (rightValue === null) {
      return -1;
    }

    if (leftValue !== rightValue) {
      return sortDirection === 'desc' ? rightValue - leftValue : leftValue - rightValue;
    }

    return this.sortGamesByTitleFallback(left, right);
  }

  private normalizeStatus(value: string | null | undefined): GameStatus | null {
    if (
      value === 'playing' ||
      value === 'wantToPlay' ||
      value === 'completed' ||
      value === 'paused' ||
      value === 'dropped' ||
      value === 'replay'
    ) {
      return value;
    }

    return null;
  }

  private normalizeRating(value: number | string | null | undefined): GameRating | null {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!/^[1-5](?:\.0|\.5)?$/.test(trimmed)) {
        return null;
      }
    }

    const numeric =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number(value.trim())
          : Number.NaN;

    if (isGameRating(numeric)) {
      return numeric;
    }

    return null;
  }

  private getGameKey(game: GameEntry): string {
    return `${game.igdbGameId}::${String(game.platformIgdbId)}`;
  }

  private getSortCreatedAt(game: GameEntry): string {
    if (game.listType === 'collection') {
      return game.enteredCollectionAt ?? game.createdAt;
    }

    return game.createdAt;
  }

  private getDisplayTitle(game: GameEntry): string {
    const customTitle = typeof game.customTitle === 'string' ? game.customTitle.trim() : '';
    const baseTitle = typeof game.title === 'string' ? game.title.trim() : '';
    return customTitle.length > 0 ? customTitle : baseTitle;
  }

  private getDisplayPlatformName(game: GameEntry): string {
    const customPlatform =
      typeof game.customPlatform === 'string' ? game.customPlatform.trim() : '';
    const customPlatformIgdbId = this.normalizeOptionalPlatformIgdbId(game.customPlatformIgdbId);

    if (customPlatform.length > 0 && customPlatformIgdbId !== null) {
      return customPlatform;
    }

    return typeof game.platform === 'string' ? game.platform.trim() : '';
  }

  private getDisplayPlatformIgdbId(game: GameEntry): number | null {
    const customPlatform =
      typeof game.customPlatform === 'string' ? game.customPlatform.trim() : '';
    const customPlatformIgdbId = this.normalizeOptionalPlatformIgdbId(game.customPlatformIgdbId);

    if (customPlatform.length > 0 && customPlatformIgdbId !== null) {
      return customPlatformIgdbId;
    }

    return this.normalizeOptionalPlatformIgdbId(game.platformIgdbId);
  }

  private normalizeOptionalPlatformIgdbId(value: unknown): number | null {
    if (typeof value !== 'number' && typeof value !== 'string') {
      return null;
    }
    const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
}
