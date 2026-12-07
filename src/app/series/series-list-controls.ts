import type { SeriesOverview } from './series-data.service';
import { normalizeForSearch } from './series-library-search';

/** Sort, search and "Hide completed" for the Series tab. */

export type SeriesListSort = 'name' | 'progress' | 'gamesLeft' | 'recentlyTracked' | 'custom';

export interface SeriesListPreferences {
  sort: SeriesListSort;
  hideCompleted: boolean;
}

/** Saved per device, like Collection's and Wishlist's sort and filters. */
export const SERIES_LIST_PREFERENCES_STORAGE_KEY = 'game-shelf:preferences:series';

export const DEFAULT_SERIES_LIST_PREFERENCES: SeriesListPreferences = {
  sort: 'name',
  hideCompleted: false,
};

export const SERIES_LIST_SORT_OPTIONS: readonly { value: SeriesListSort; label: string }[] = [
  { value: 'name', label: 'Name' },
  { value: 'progress', label: 'Progress' },
  { value: 'gamesLeft', label: 'Games left' },
  { value: 'recentlyTracked', label: 'Recently tracked' },
  { value: 'custom', label: 'Custom' },
];

const SORT_VALUES = new Set<string>(SERIES_LIST_SORT_OPTIONS.map((option) => option.value));

export function parseSeriesListPreferences(raw: string | null): SeriesListPreferences {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return DEFAULT_SERIES_LIST_PREFERENCES;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) {
      return DEFAULT_SERIES_LIST_PREFERENCES;
    }
    const record = parsed as Record<string, unknown>;
    const sort = record['sort'];
    return {
      sort:
        typeof sort === 'string' && SORT_VALUES.has(sort)
          ? (sort as SeriesListSort)
          : DEFAULT_SERIES_LIST_PREFERENCES.sort,
      hideCompleted: record['hideCompleted'] === true,
    };
  } catch {
    return DEFAULT_SERIES_LIST_PREFERENCES;
  }
}

export function serializeSeriesListPreferences(preferences: SeriesListPreferences): string {
  return JSON.stringify({ sort: preferences.sort, hideCompleted: preferences.hideCompleted });
}

/** Every shown, released game is completed or dropped: what the progress bar counts as done. */
export function isSeriesCompleted(overview: SeriesOverview): boolean {
  const timeline = overview.timeline;
  return (
    timeline !== null && timeline.totalCount > 0 && timeline.finishedCount === timeline.totalCount
  );
}

export function filterSeriesOverviews(
  overviews: readonly SeriesOverview[],
  query: string,
  hideCompleted: boolean
): SeriesOverview[] {
  const normalizedQuery = normalizeForSearch(query);
  return overviews.filter(
    (overview) =>
      (normalizedQuery.length === 0 ||
        normalizeForSearch(overview.name).includes(normalizedQuery)) &&
      !(hideCompleted && isSeriesCompleted(overview))
  );
}

/**
 * Lists in the user's custom order. Lists missing from it (tracked after it was set) go at the
 * end in the order given, which is by name.
 */
export function applySeriesCustomOrder(
  overviews: readonly SeriesOverview[],
  customOrder: readonly string[] | null
): SeriesOverview[] {
  if (!customOrder || customOrder.length === 0) {
    return [...overviews];
  }
  const rank = new Map(customOrder.map((id, index) => [id, index]));
  const ordered = overviews.filter((overview) => rank.has(overview.list.id));
  ordered.sort((left, right) => (rank.get(left.list.id) ?? 0) - (rank.get(right.list.id) ?? 0));
  return [...ordered, ...overviews.filter((overview) => !rank.has(overview.list.id))];
}

/**
 * Sorts lists that come in name order. For Progress and Games left, finished series go after
 * unfinished ones, and series still loading or with no released games go last; ties keep name
 * order.
 */
export function sortSeriesOverviews(
  overviews: readonly SeriesOverview[],
  sort: SeriesListSort,
  customOrder: readonly string[] | null
): SeriesOverview[] {
  switch (sort) {
    case 'custom':
      return applySeriesCustomOrder(overviews, customOrder);
    case 'recentlyTracked':
      return [...overviews].sort((left, right) =>
        right.list.createdAt.localeCompare(left.list.createdAt)
      );
    case 'progress':
      return sortByProgress(
        overviews,
        (timeline) => timeline.finishedCount / timeline.totalCount,
        -1
      );
    case 'gamesLeft':
      return sortByProgress(
        overviews,
        (timeline) => timeline.totalCount - timeline.finishedCount,
        1
      );
    default:
      return [...overviews];
  }
}

function sortByProgress(
  overviews: readonly SeriesOverview[],
  value: (timeline: NonNullable<SeriesOverview['timeline']>) => number,
  direction: 1 | -1
): SeriesOverview[] {
  const group = (overview: SeriesOverview): number => {
    if (!overview.timeline || overview.timeline.totalCount === 0) {
      return 2;
    }
    return isSeriesCompleted(overview) ? 1 : 0;
  };
  return [...overviews].sort((left, right) => {
    const groupCompare = group(left) - group(right);
    if (groupCompare !== 0 || group(left) !== 0 || !left.timeline || !right.timeline) {
      return groupCompare;
    }
    return (value(left.timeline) - value(right.timeline)) * direction;
  });
}
