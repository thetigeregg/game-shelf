import {
  DEFAULT_GAME_LIST_FILTERS,
  GameGroupByField,
  GameListFilters,
} from '../core/models/game.models';
import {
  normalizeCompatibilityFilterList,
  normalizeGameRatingFilterList,
  normalizeGameStatusFilterList,
  normalizeGameTypeList,
  normalizeNonNegativeNumber,
  normalizeReleaseStatusFilter,
  normalizeCopyStatusFilter,
  normalizeStringList,
  normalizeTagFilterList,
} from '../core/utils/game-filter-utils';
import { normalizeGamePriorityFilterList } from '../core/utils/game-priority.util';
import { isTasFeatureEnabled } from '../core/config/runtime-config';

const VALID_GROUP_BY_VALUES: readonly GameGroupByField[] = [
  'none',
  'platform',
  'developer',
  'franchise',
  'collection',
  'tag',
  'genre',
  'publisher',
  'releaseYear',
  'priority',
];

export interface ListPagePreferences {
  filters: GameListFilters;
  groupBy: GameGroupByField;
}

interface ListPageSortOptions {
  listType?: 'collection' | 'wishlist';
}

export function normalizeListPageGroupBy(value: unknown): GameGroupByField {
  if (typeof value === 'string' && VALID_GROUP_BY_VALUES.includes(value as GameGroupByField)) {
    return value as GameGroupByField;
  }

  return 'none';
}

export function normalizeListPageStoredFilters(
  value: unknown,
  noneTagFilterValue: string,
  options: ListPageSortOptions = {}
): GameListFilters {
  const parsed = isRecord(value) ? value : {};
  const hltbMainHoursMin = normalizeNonNegativeNumber(parsed['hltbMainHoursMin']);
  const hltbMainHoursMax = normalizeNonNegativeNumber(parsed['hltbMainHoursMax']);

  return {
    sortField: normalizeSortField(parsed['sortField'], options),
    sortDirection: parsed['sortDirection'] === 'desc' ? 'desc' : 'asc',
    platform: normalizeStringList(parsed['platform']),
    collections: normalizeStringList(parsed['collections']),
    developers: normalizeStringList(parsed['developers']),
    franchises: normalizeStringList(parsed['franchises']),
    publishers: normalizeStringList(parsed['publishers']),
    gameTypes: normalizeGameTypeList(parsed['gameTypes']),
    genres: normalizeStringList(parsed['genres']),
    statuses: normalizeGameStatusFilterList(parsed['statuses']),
    tags: normalizeTagFilterList(parsed['tags'], noneTagFilterValue),
    excludedPlatform: normalizeStringList(parsed['excludedPlatform']),
    excludedGenres: normalizeStringList(parsed['excludedGenres']),
    excludedStatuses: normalizeGameStatusFilterList(parsed['excludedStatuses']).filter(
      (status) => status !== 'none'
    ),
    excludedTags: normalizeStringList(parsed['excludedTags']).filter(
      (tag) => tag !== noneTagFilterValue
    ),
    excludedGameTypes: normalizeGameTypeList(parsed['excludedGameTypes']),
    excludedCompatibility: normalizeCompatibilityFilterList(parsed['excludedCompatibility']),
    ratings: normalizeGameRatingFilterList(parsed['ratings']),
    priorities: normalizeGamePriorityFilterList(parsed['priorities']),
    compatibility: normalizeCompatibilityFilterList(parsed['compatibility']),
    hltbMainHoursMin:
      hltbMainHoursMin !== null && hltbMainHoursMax !== null && hltbMainHoursMin > hltbMainHoursMax
        ? hltbMainHoursMax
        : hltbMainHoursMin,
    hltbMainHoursMax:
      hltbMainHoursMin !== null && hltbMainHoursMax !== null && hltbMainHoursMin > hltbMainHoursMax
        ? hltbMainHoursMin
        : hltbMainHoursMax,
    releaseDateFrom: normalizeDateOnly(parsed['releaseDateFrom']),
    releaseDateTo: normalizeDateOnly(parsed['releaseDateTo']),
    discounted: options.listType === 'wishlist' && parsed['discounted'] === true,
    releaseStatus:
      options.listType === 'wishlist'
        ? normalizeReleaseStatusFilter(parsed['releaseStatus'])
        : 'all',
    copyStatus:
      options.listType === 'collection' ? normalizeCopyStatusFilter(parsed['copyStatus']) : 'all',
    copyLocations:
      options.listType === 'collection' ? normalizeStringList(parsed['copyLocations']) : [],
  };
}

export function parseListPagePreferences(
  rawValue: string | null,
  noneTagFilterValue: string,
  options: ListPageSortOptions = {}
): ListPagePreferences | null {
  if (typeof rawValue !== 'string' || rawValue.trim().length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(rawValue) as unknown;

    if (!isRecord(parsed)) {
      return null;
    }

    const filterSource = isRecord(parsed['filters']) ? parsed['filters'] : parsed;
    return {
      filters: normalizeListPageStoredFilters(filterSource, noneTagFilterValue, options),
      groupBy: normalizeListPageGroupBy(parsed['groupBy']),
    };
  } catch {
    return null;
  }
}

export function serializeListPagePreferences(value: ListPagePreferences): string {
  return JSON.stringify({
    filters: value.filters,
    groupBy: value.groupBy,
    // Keep legacy top-level fields for older clients that read the original shape.
    sortField: value.filters.sortField,
    sortDirection: value.filters.sortDirection,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isValidSortField(
  value: unknown,
  options: ListPageSortOptions
): value is GameListFilters['sortField'] {
  const allowWishlistOnlySorts = options.listType === 'wishlist';

  return (
    value === 'title' ||
    value === 'releaseDate' ||
    value === 'createdAt' ||
    value === 'hltb' ||
    (value === 'tas' && isTasFeatureEnabled()) ||
    (value === 'ptas' && isTasFeatureEnabled() && allowWishlistOnlySorts) ||
    (value === 'price' && allowWishlistOnlySorts) ||
    (value === 'releasingSoon' && allowWishlistOnlySorts) ||
    value === 'review' ||
    value === 'priority' ||
    value === 'metacritic' ||
    value === 'platform'
  );
}

function normalizeSortField(
  value: unknown,
  options: ListPageSortOptions
): GameListFilters['sortField'] {
  if (!isValidSortField(value, options)) {
    return DEFAULT_GAME_LIST_FILTERS.sortField;
  }

  return value === 'metacritic' ? 'review' : value;
}

function normalizeDateOnly(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const candidate = value.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : null;
}
