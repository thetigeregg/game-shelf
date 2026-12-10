import { describe, expect, it } from 'vitest';
import type { SeriesList } from '../core/models/series.models';
import type { SeriesOverview } from './series-data.service';
import {
  DEFAULT_SERIES_LIST_PREFERENCES,
  applySeriesCustomOrder,
  filterSeriesOverviews,
  isSeriesCompleted,
  parseSeriesListPreferences,
  serializeSeriesListPreferences,
  sortSeriesOverviews,
} from './series-list-controls';

function overview(
  id: string,
  name: string,
  counts: { total: number; finished: number } | null,
  createdAt = '2026-12-01T00:00:00.000Z'
): SeriesOverview {
  const list: SeriesList = {
    id,
    igdbCollectionId: null,
    igdbName: '',
    customName: name,
    showRemakes: false,
    showRemasters: false,
    showMobileGames: false,
    manualOrder: null,
    games: [],
    seenGameIds: null,
    createdAt,
    updatedAt: createdAt,
  };
  return {
    list,
    name,
    timeline: counts
      ? { entries: [], totalCount: counts.total, finishedCount: counts.finished, nextUp: null }
      : null,
    loading: counts === null,
    error: false,
    newGameIds: new Set(),
  };
}

const ids = (overviews: readonly SeriesOverview[]): string[] =>
  overviews.map((item) => item.list.id);

describe('series list controls', () => {
  it('reads saved preferences, falling back to the defaults for anything unknown', () => {
    const saved = serializeSeriesListPreferences({ sort: 'gamesLeft', hideCompleted: true });

    expect(parseSeriesListPreferences(saved)).toEqual({ sort: 'gamesLeft', hideCompleted: true });
    expect(parseSeriesListPreferences(null)).toEqual(DEFAULT_SERIES_LIST_PREFERENCES);
    expect(parseSeriesListPreferences('{bad')).toEqual(DEFAULT_SERIES_LIST_PREFERENCES);
    expect(parseSeriesListPreferences('7')).toEqual(DEFAULT_SERIES_LIST_PREFERENCES);
    expect(parseSeriesListPreferences('{"sort":"rating","hideCompleted":"yes"}')).toEqual(
      DEFAULT_SERIES_LIST_PREFERENCES
    );
  });

  it('counts a series as completed only when every released game is finished', () => {
    expect(isSeriesCompleted(overview('a', 'A', { total: 3, finished: 3 }))).toBe(true);
    expect(isSeriesCompleted(overview('a', 'A', { total: 3, finished: 2 }))).toBe(false);
    expect(isSeriesCompleted(overview('a', 'A', { total: 0, finished: 0 }))).toBe(false);
    expect(isSeriesCompleted(overview('a', 'A', null))).toBe(false);
  });

  it('searches names ignoring case and accents, and hides completed series', () => {
    const list = [
      overview('pokemon', 'Pokémon', { total: 4, finished: 4 }),
      overview('zelda', 'The Legend of Zelda', { total: 4, finished: 1 }),
    ];

    expect(ids(filterSeriesOverviews(list, '  POKEMON ', false))).toEqual(['pokemon']);
    expect(ids(filterSeriesOverviews(list, 'legend', false))).toEqual(['zelda']);
    expect(ids(filterSeriesOverviews(list, '', true))).toEqual(['zelda']);
    expect(ids(filterSeriesOverviews(list, 'pokemon', true))).toEqual([]);
  });

  it('applies the custom order, with lists missing from it at the end in name order', () => {
    const list = [
      overview('a', 'A', null),
      overview('b', 'B', null),
      overview('c', 'C', null),
      overview('d', 'D', null),
    ];

    expect(ids(applySeriesCustomOrder(list, ['c', 'gone', 'a']))).toEqual(['c', 'a', 'b', 'd']);
    expect(ids(applySeriesCustomOrder(list, null))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(sortSeriesOverviews(list, 'custom', ['d']))).toEqual(['d', 'a', 'b', 'c']);
  });

  it('sorts by progress and games left, finished then unloaded series last', () => {
    const list = [
      overview('loading', 'A', null),
      overview('done', 'B', { total: 2, finished: 2 }),
      overview('half', 'C', { total: 10, finished: 5 }),
      overview('unreleased', 'D', { total: 0, finished: 0 }),
      overview('most', 'E', { total: 4, finished: 3 }),
      overview('fresh', 'F', { total: 2, finished: 0 }),
    ];

    expect(ids(sortSeriesOverviews(list, 'progress', null))).toEqual([
      'most',
      'half',
      'fresh',
      'done',
      'loading',
      'unreleased',
    ]);
    expect(ids(sortSeriesOverviews(list, 'gamesLeft', null))).toEqual([
      'most',
      'fresh',
      'half',
      'done',
      'loading',
      'unreleased',
    ]);
  });

  it('sorts recently tracked first, and keeps name order for Name', () => {
    const list = [
      overview('old', 'A', null, '2026-01-01T00:00:00.000Z'),
      overview('new', 'B', null, '2026-12-01T00:00:00.000Z'),
      overview('mid', 'C', null, '2026-06-01T00:00:00.000Z'),
    ];

    expect(ids(sortSeriesOverviews(list, 'recentlyTracked', null))).toEqual(['new', 'mid', 'old']);
    expect(ids(sortSeriesOverviews(list, 'name', ['mid']))).toEqual(['old', 'new', 'mid']);
  });
});
