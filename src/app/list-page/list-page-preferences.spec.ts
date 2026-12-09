import { afterEach } from 'vitest';
import { DEFAULT_GAME_LIST_FILTERS } from '../core/models/game.models';
import {
  normalizeListPageGroupBy,
  normalizeListPageStoredFilters,
  parseListPagePreferences,
  serializeListPagePreferences,
} from './list-page-preferences';

describe('list-page-preferences', () => {
  afterEach(() => {
    delete window.__GAME_SHELF_RUNTIME_CONFIG__;
  });

  it('returns null when no stored preferences exist', () => {
    expect(parseListPagePreferences(null, '__none__')).toBeNull();
    expect(parseListPagePreferences('', '__none__')).toBeNull();
    expect(parseListPagePreferences('  ', '__none__')).toBeNull();
  });

  it('returns null when stored preferences are invalid JSON or non-object JSON', () => {
    expect(parseListPagePreferences('{bad-json', '__none__')).toBeNull();
    expect(parseListPagePreferences('123', '__none__')).toBeNull();
  });

  it('parses legacy sort/group preference shape', () => {
    const parsed = parseListPagePreferences(
      JSON.stringify({
        sortField: 'platform',
        sortDirection: 'desc',
        groupBy: 'platform',
      }),
      '__none__'
    );

    expect(parsed).toEqual({
      filters: {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'platform',
        sortDirection: 'desc',
      },
      groupBy: 'platform',
    });
  });

  it('normalizes full stored filters and invalid values', () => {
    const normalized = normalizeListPageStoredFilters(
      {
        sortField: 'createdAt',
        sortDirection: 'desc',
        platform: [' Switch ', 'Switch', '', 2],
        collections: [' Backlog ', 'Backlog'],
        developers: ['Nintendo'],
        franchises: ['Zelda'],
        publishers: ['Nintendo', ''],
        gameTypes: ['main_game', 'bad'],
        genres: ['RPG', 'RPG', ''],
        statuses: ['playing', 'invalid'],
        tags: ['Action', '__none__', 'Action', 'RPG'],
        excludedStatuses: ['none', 'playing'],
        excludedTags: ['__none__', 'Spoilers'],
        excludedCompatibility: ['incomplete', 'incomplete', 'invalid'],
        ratings: [1, 4.5, 5, 'none', 8],
        priorities: ['high', 'none', 'high', 'max'],
        compatibility: ['perfect', 'playable', 'perfect', 'guaranteed', 'invalid'],
        hltbMainHoursMin: 25,
        hltbMainHoursMax: 10,
        releaseDateFrom: '2025-02-01T00:00:00.000Z',
        releaseDateTo: 'invalid',
      },
      '__none__'
    );

    expect(normalized).toEqual({
      sortField: 'createdAt',
      sortDirection: 'desc',
      platform: ['Switch'],
      collections: ['Backlog'],
      developers: ['Nintendo'],
      franchises: ['Zelda'],
      publishers: ['Nintendo'],
      gameTypes: ['main_game'],
      genres: ['RPG'],
      statuses: ['playing'],
      tags: ['__none__', 'Action', 'RPG'],
      excludedPlatform: [],
      excludedGenres: [],
      excludedStatuses: ['playing'],
      excludedTags: ['Spoilers'],
      excludedGameTypes: [],
      excludedCompatibility: ['incomplete'],
      ratings: [1, 4.5, 5, 'none'],
      priorities: ['high', 'none'],
      compatibility: ['perfect', 'playable', 'guaranteed'],
      hltbMainHoursMin: 10,
      hltbMainHoursMax: 25,
      releaseDateFrom: '2025-02-01',
      releaseDateTo: null,
      discounted: false,
      releaseStatus: 'all',
      copyStatus: 'all',
      copyLocations: [],
    });
  });

  it('falls back to defaults when stored filters are not an object', () => {
    const normalized = normalizeListPageStoredFilters(null, '__none__');
    expect(normalized).toEqual(DEFAULT_GAME_LIST_FILTERS);
  });

  it('serializes and restores preferences without dropping filters', () => {
    const original = {
      filters: {
        ...DEFAULT_GAME_LIST_FILTERS,
        sortField: 'releaseDate' as const,
        sortDirection: 'desc' as const,
        platform: ['Nintendo Switch'],
        tags: ['__none__'],
      },
      groupBy: 'genre' as const,
    };

    const restored = parseListPagePreferences(serializeListPagePreferences(original), '__none__');
    expect(restored).toEqual(original);
  });

  it('accepts hltb as a valid sort field from stored preferences', () => {
    const normalized = normalizeListPageStoredFilters(
      {
        sortField: 'hltb',
        sortDirection: 'asc',
      },
      '__none__'
    );

    expect(normalized.sortField).toBe('hltb');
    expect(normalized.sortDirection).toBe('asc');
  });

  it('falls back from tas sort field when tas feature is disabled', () => {
    const normalized = normalizeListPageStoredFilters(
      {
        sortField: 'tas',
        sortDirection: 'desc',
      },
      '__none__'
    );

    expect(normalized.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
    expect(normalized.sortDirection).toBe('desc');
  });

  it('accepts tas as a valid sort field from stored preferences when tas feature is enabled', () => {
    window.__GAME_SHELF_RUNTIME_CONFIG__ = { featureFlags: { tasEnabled: true } };
    const normalized = normalizeListPageStoredFilters(
      {
        sortField: 'tas',
        sortDirection: 'desc',
      },
      '__none__'
    );

    expect(normalized.sortField).toBe('tas');
    expect(normalized.sortDirection).toBe('desc');
  });

  it('accepts ptas only for wishlist stored preferences when tas feature is enabled', () => {
    window.__GAME_SHELF_RUNTIME_CONFIG__ = { featureFlags: { tasEnabled: true } };

    const wishlistNormalized = normalizeListPageStoredFilters(
      {
        sortField: 'ptas',
        sortDirection: 'desc',
      },
      '__none__',
      { listType: 'wishlist' }
    );

    const collectionNormalized = normalizeListPageStoredFilters(
      {
        sortField: 'ptas',
        sortDirection: 'desc',
      },
      '__none__',
      { listType: 'collection' }
    );

    expect(wishlistNormalized.sortField).toBe('ptas');
    expect(collectionNormalized.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('accepts releasing soon only for wishlist stored preferences', () => {
    const wishlistNormalized = normalizeListPageStoredFilters(
      { sortField: 'releasingSoon' },
      '__none__',
      { listType: 'wishlist' }
    );

    const collectionNormalized = normalizeListPageStoredFilters(
      { sortField: 'releasingSoon' },
      '__none__',
      { listType: 'collection' }
    );

    expect(wishlistNormalized.sortField).toBe('releasingSoon');
    expect(collectionNormalized.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('accepts discounted only for wishlist stored preferences', () => {
    const wishlistNormalized = normalizeListPageStoredFilters({ discounted: true }, '__none__', {
      listType: 'wishlist',
    });

    const collectionNormalized = normalizeListPageStoredFilters({ discounted: true }, '__none__', {
      listType: 'collection',
    });

    expect(wishlistNormalized.discounted).toBe(true);
    expect(collectionNormalized.discounted).toBe(false);
  });

  it('accepts the copies filter only for collection stored preferences', () => {
    const stored = { copyStatus: 'noCopy' };
    expect(
      normalizeListPageStoredFilters(stored, '__none__', { listType: 'collection' }).copyStatus
    ).toBe('noCopy');
    expect(
      normalizeListPageStoredFilters(stored, '__none__', { listType: 'wishlist' }).copyStatus
    ).toBe('all');
    expect(
      normalizeListPageStoredFilters({ copyStatus: 'maybe' }, '__none__', {
        listType: 'collection',
      }).copyStatus
    ).toBe('all');

    const locations = { copyLocations: ['ps-vita', ' ps-vita ', 'auto:nas', 3] };
    expect(
      normalizeListPageStoredFilters(locations, '__none__', { listType: 'collection' })
        .copyLocations
    ).toEqual(['ps-vita', 'auto:nas']);
    expect(
      normalizeListPageStoredFilters(locations, '__none__', { listType: 'wishlist' }).copyLocations
    ).toEqual([]);
  });

  it('accepts release status only for wishlist stored preferences', () => {
    const stored = { releaseStatus: 'unreleased' };
    const wishlistNormalized = normalizeListPageStoredFilters(stored, '__none__', {
      listType: 'wishlist',
    });
    const collectionNormalized = normalizeListPageStoredFilters(stored, '__none__', {
      listType: 'collection',
    });
    const invalidNormalized = normalizeListPageStoredFilters(
      { releaseStatus: 'soon' },
      '__none__',
      { listType: 'wishlist' }
    );

    expect(wishlistNormalized.releaseStatus).toBe('unreleased');
    expect(collectionNormalized.releaseStatus).toBe('all');
    expect(invalidNormalized.releaseStatus).toBe('all');
  });

  it('migrates metacritic sort field from stored preferences to review', () => {
    const normalized = normalizeListPageStoredFilters(
      {
        sortField: 'metacritic',
        sortDirection: 'desc',
      },
      '__none__'
    );

    expect(normalized.sortField).toBe('review');
    expect(normalized.sortDirection).toBe('desc');
  });

  it('normalizes unknown group values to none', () => {
    expect(normalizeListPageGroupBy('genre')).toBe('genre');
    expect(normalizeListPageGroupBy('not-a-group')).toBe('none');
    expect(normalizeListPageGroupBy(null)).toBe('none');
  });

  it('keeps priority sort and grouping on both lists', () => {
    for (const listType of ['collection', 'wishlist'] as const) {
      const filters = normalizeListPageStoredFilters({ sortField: 'priority' }, '__none__', {
        listType,
      });
      expect(filters.sortField).toBe('priority');
    }

    expect(normalizeListPageGroupBy('priority')).toBe('priority');
  });
});
