import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_GAME_LIST_FILTERS, type GameEntry, type Tag } from '../core/models/game.models';
import {
  buildGamesExportCsv,
  escapeCsvValue,
  normalizeColor,
  normalizeCoverSource,
  normalizeGroupBy,
  normalizeListType,
  normalizeRating,
  normalizeStatus,
  parseFilters,
  parseGameIdArray,
  parseOptionalCustomCoverUrl,
  parseOptionalDataImage,
  parseOptionalDecimal,
  parseOptionalGameType,
  parseOptionalNumber,
  parseOptionalText,
  parsePositiveInteger,
  parsePositiveIntegerArray,
  parseStringArray,
  REQUIRED_CSV_HEADERS,
} from './settings-import-export.utils';

describe('settings-import-export.utils', () => {
  afterEach(() => {
    delete window.__GAME_SHELF_RUNTIME_CONFIG__;
  });

  it('parses string and game id arrays safely', () => {
    expect(parseStringArray('   ')).toEqual([]);
    expect(parseStringArray('{"items":[]}')).toEqual([]);
    expect(parseStringArray('[" Action ", "", "Action", 1]')).toEqual(['Action']);
    expect(parseStringArray('not-json')).toEqual([]);

    expect(parseGameIdArray('   ')).toEqual([]);
    expect(parseGameIdArray('[1,"2"," x ",2]')).toEqual(['1', '2']);
    expect(parseGameIdArray('{"a":1}')).toEqual([]);
    expect(parseGameIdArray('not-json')).toEqual([]);
  });

  it('parses optional field primitives', () => {
    expect(parseOptionalText('  test  ')).toBe('test');
    expect(parseOptionalText('  ')).toBeNull();

    expect(parseOptionalDataImage('   ')).toBeNull();
    expect(parseOptionalDataImage('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
    expect(parseOptionalDataImage('https://x')).toBeNull();
    expect(parseOptionalCustomCoverUrl('   ')).toBeNull();
    expect(parseOptionalCustomCoverUrl('data:image/png;base64,abc')).toBe(
      'data:image/png;base64,abc'
    );
    expect(parseOptionalCustomCoverUrl(' https://x ')).toBe('https://x/');
    expect(parseOptionalCustomCoverUrl(' //images.example.com/custom-cover.jpg ')).toBe(
      'https://images.example.com/custom-cover.jpg'
    );
    expect(parseOptionalCustomCoverUrl('https://user:pass@x')).toBeNull();
    expect(parseOptionalCustomCoverUrl('ftp://x')).toBeNull();

    expect(parseOptionalGameType('   ')).toBeNull();
    expect(parseOptionalGameType(' remake ')).toBe('remake');
    expect(parseOptionalGameType('invalid')).toBeNull();

    expect(parseOptionalNumber(' 42 ')).toBe(42);
    expect(parseOptionalNumber('')).toBeNull();
    expect(parseOptionalNumber('4.7')).toBe(4);
    expect(parseOptionalDecimal('8.6')).toBe(8.6);
    expect(parseOptionalDecimal('0')).toBeNull();
    expect(parseOptionalDecimal('')).toBeNull();

    expect(parsePositiveInteger('7')).toBe(7);
    expect(parsePositiveInteger('-1')).toBeNull();
    expect(parsePositiveInteger('')).toBeNull();
    expect(parsePositiveIntegerArray('   ')).toEqual([]);
    expect(parsePositiveIntegerArray('{"items":[]}')).toEqual([]);
    expect(parsePositiveIntegerArray('not-json')).toEqual([]);
    expect(parsePositiveIntegerArray('[1,2,2,0,-1,\"3\"]')).toEqual([1, 2, 3]);
  });

  it('normalizes list/group/status/rating/cover/color fields', () => {
    expect(normalizeListType('collection')).toBe('collection');
    expect(normalizeListType('x')).toBeNull();

    expect(normalizeGroupBy('platform')).toBe('platform');
    expect(normalizeGroupBy('x')).toBeNull();

    expect(normalizeStatus('replay')).toBe('replay');
    expect(normalizeStatus('x')).toBeNull();

    expect(normalizeRating('')).toBeNull();
    expect(normalizeRating('5')).toBe(5);
    expect(normalizeRating('4.5')).toBe(4.5);
    expect(normalizeRating('4.7')).toBeNull();
    expect(normalizeRating('9')).toBeNull();

    expect(normalizeCoverSource('igdb')).toBe('igdb');
    expect(normalizeCoverSource('x')).toBe('none');

    expect(normalizeColor('#aBc123')).toBe('#aBc123');
    expect(normalizeColor('bad')).toBe('#3880ff');
  });

  it('escapes CSV fields when needed', () => {
    expect(escapeCsvValue('plain')).toBe('plain');
    expect(escapeCsvValue('has,comma')).toBe('"has,comma"');
    expect(escapeCsvValue('has "quote"')).toBe('"has ""quote"""');
  });

  it('parses filters with normalization and backward-compatible metacritic sort', () => {
    const parsed = parseFilters(
      JSON.stringify({
        platform: ['SNES', 123],
        gameTypes: ['main_game', 'bad'],
        statuses: ['none', 'playing', 'replay', 'bad'],
        excludedStatuses: ['replay', 'bad'],
        ratings: ['none', 1, 4.5, 5, 7],
        excludedTags: ['tag-a', '__none__'],
        sortField: 'metacritic',
        sortDirection: 'desc',
        hltbMainHoursMin: 20.2,
        hltbMainHoursMax: 10.1,
      }),
      DEFAULT_GAME_LIST_FILTERS
    );

    expect(parsed).not.toBeNull();
    expect(parsed?.platform).toEqual(['SNES']);
    expect(parsed?.gameTypes).toEqual(['main_game']);
    expect(parsed?.statuses).toEqual(['none', 'playing', 'replay']);
    expect(parsed?.excludedStatuses).toEqual(['replay']);
    expect(parsed?.ratings).toEqual(['none', 1, 4.5, 5]);
    expect(parsed?.excludedTags).toEqual(['tag-a']);
    expect(parsed?.sortField).toBe('review');
    expect(parsed?.sortDirection).toBe('desc');
    expect(parsed?.hltbMainHoursMin).toBe(10.1);
    expect(parsed?.hltbMainHoursMax).toBe(20.2);
  });

  it('returns defaults for empty filters and null for invalid json', () => {
    expect(parseFilters('', DEFAULT_GAME_LIST_FILTERS)).toEqual({ ...DEFAULT_GAME_LIST_FILTERS });
    expect(parseFilters('not-json', DEFAULT_GAME_LIST_FILTERS)).toBeNull();
  });

  it('falls back from tas sort field in parsed filters when tas feature is disabled', () => {
    const parsed = parseFilters(
      JSON.stringify({
        sortField: 'tas',
        sortDirection: 'asc',
      }),
      DEFAULT_GAME_LIST_FILTERS
    );

    expect(parsed?.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
    expect(parsed?.sortDirection).toBe('asc');
  });

  it('accepts tas sort field in parsed filters when tas feature is enabled', () => {
    window.__GAME_SHELF_RUNTIME_CONFIG__ = { featureFlags: { tasEnabled: true } };
    const parsed = parseFilters(
      JSON.stringify({
        sortField: 'tas',
        sortDirection: 'asc',
      }),
      DEFAULT_GAME_LIST_FILTERS
    );

    expect(parsed?.sortField).toBe('tas');
    expect(parsed?.sortDirection).toBe('asc');
  });

  it('accepts ptas sort field only for wishlist views when tas feature is enabled', () => {
    window.__GAME_SHELF_RUNTIME_CONFIG__ = { featureFlags: { tasEnabled: true } };

    const wishlistParsed = parseFilters(
      JSON.stringify({
        sortField: 'ptas',
        sortDirection: 'desc',
      }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'wishlist' }
    );

    const collectionParsed = parseFilters(
      JSON.stringify({
        sortField: 'ptas',
        sortDirection: 'desc',
      }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'collection' }
    );

    expect(wishlistParsed?.sortField).toBe('ptas');
    expect(collectionParsed?.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('accepts discounted only for wishlist views during import parsing', () => {
    const wishlistParsed = parseFilters(
      JSON.stringify({ discounted: true }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'wishlist' }
    );

    const collectionParsed = parseFilters(
      JSON.stringify({ discounted: true }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'collection' }
    );

    expect(wishlistParsed?.discounted).toBe(true);
    expect(collectionParsed?.discounted).toBe(false);
  });

  it('accepts the copies filter only for collection views during import parsing', () => {
    const parse = (value: unknown, listType: 'collection' | 'wishlist') =>
      parseFilters(JSON.stringify({ copyStatus: value }), DEFAULT_GAME_LIST_FILTERS, { listType });
    expect(parse('hasCopy', 'collection')?.copyStatus).toBe('hasCopy');
    expect(parse('hasCopy', 'wishlist')?.copyStatus).toBe('all');
    expect(parse('maybe', 'collection')?.copyStatus).toBe('all');

    const parseLocations = (listType: 'collection' | 'wishlist') =>
      parseFilters(
        JSON.stringify({ copyLocations: ['psp', 'psp', 'auto:pc'] }),
        DEFAULT_GAME_LIST_FILTERS,
        { listType }
      )?.copyLocations;
    expect(parseLocations('collection')).toEqual(['psp', 'auto:pc']);
    expect(parseLocations('wishlist')).toEqual([]);
  });

  it('accepts release status only for wishlist views during import parsing', () => {
    const wishlistParsed = parseFilters(
      JSON.stringify({ releaseStatus: 'released' }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'wishlist' }
    );

    const collectionParsed = parseFilters(
      JSON.stringify({ releaseStatus: 'released' }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'collection' }
    );

    const invalidParsed = parseFilters(
      JSON.stringify({ releaseStatus: 'soon' }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'wishlist' }
    );

    expect(wishlistParsed?.releaseStatus).toBe('released');
    expect(collectionParsed?.releaseStatus).toBe('all');
    expect(invalidParsed?.releaseStatus).toBe('all');
  });

  it('falls back from price sort field for collection views during import parsing', () => {
    const parsed = parseFilters(
      JSON.stringify({
        sortField: 'price',
        sortDirection: 'desc',
      }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'collection' }
    );

    expect(parsed?.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
    expect(parsed?.sortDirection).toBe('desc');
  });

  it('accepts price sort field for wishlist views during import parsing', () => {
    const parsed = parseFilters(
      JSON.stringify({
        sortField: 'price',
        sortDirection: 'desc',
      }),
      DEFAULT_GAME_LIST_FILTERS,
      { listType: 'wishlist' }
    );

    expect(parsed?.sortField).toBe('price');
    expect(parsed?.sortDirection).toBe('desc');
  });

  it('accepts releasing soon sort field only for wishlist views during import parsing', () => {
    const raw = JSON.stringify({ sortField: 'releasingSoon', sortDirection: 'asc' });

    const wishlistParsed = parseFilters(raw, DEFAULT_GAME_LIST_FILTERS, { listType: 'wishlist' });
    const collectionParsed = parseFilters(raw, DEFAULT_GAME_LIST_FILTERS, {
      listType: 'collection',
    });

    expect(wishlistParsed?.sortField).toBe('releasingSoon');
    expect(collectionParsed?.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('parses optional filter arrays and drops invalid excluded game types', () => {
    const parsed = parseFilters(
      JSON.stringify({
        collections: ['Collection A', 1],
        developers: ['Nintendo', 2],
        franchises: ['Mario', null],
        publishers: ['Nintendo', false],
        genres: ['Action', 1],
        tags: ['tag-a', 2],
        excludedPlatform: ['SNES', false],
        excludedGenres: ['Puzzle', null],
        excludedGameTypes: ['expansion', 'invalid'],
        excludedCompatibility: ['incomplete', 'invalid'],
      }),
      DEFAULT_GAME_LIST_FILTERS
    );

    expect(parsed?.genres).toEqual(['Action']);
    expect(parsed?.tags).toEqual(['tag-a']);
    expect(parsed?.collections).toEqual(['Collection A']);
    expect(parsed?.developers).toEqual(['Nintendo']);
    expect(parsed?.franchises).toEqual(['Mario']);
    expect(parsed?.publishers).toEqual(['Nintendo']);
    expect(parsed?.excludedPlatform).toEqual(['SNES']);
    expect(parsed?.excludedGenres).toEqual(['Puzzle']);
    expect(parsed?.excludedGameTypes).toEqual(['expansion']);
    expect(parsed?.excludedCompatibility).toEqual(['incomplete']);
  });

  it('buildGamesExportCsv emits game rows with tag names and review columns', () => {
    const tags: Tag[] = [
      {
        id: 1,
        name: 'Favorites',
        color: '#3880ff',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    ];
    const games: GameEntry[] = [
      {
        igdbGameId: '1234',
        platformIgdbId: 19,
        title: 'Chrono Trigger',
        coverUrl: null,
        coverSource: 'igdb',
        platform: 'Super Nintendo Entertainment System',
        releaseDate: '1995-03-11',
        releaseYear: 1995,
        listType: 'collection',
        tagIds: [1],
        enteredCollectionAt: '2025-08-05T00:00:00.000Z',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        reviewScore: 86,
        reviewUrl: 'https://www.mobygames.com/game/4501/chrono-trigger/',
        reviewSource: 'mobygames',
        mobyScore: 8.6,
        mobygamesGameId: 4501,
        priority: 'high',
        copies: [{ locationId: 'psp', addedAt: '2025-01-02T00:00:00.000Z' }],
        metacriticScore: null,
        metacriticUrl: null,
      },
    ];

    const csv = buildGamesExportCsv(games, tags);
    const [headerLine, gameLine] = csv.split('\n');

    expect(headerLine).toContain('reviewSource');
    expect(headerLine).toContain('mobyScore');
    expect(headerLine).toContain('mobygamesGameId');
    expect(headerLine).toContain('enteredCollectionAt');
    expect(gameLine).toContain(',mobygames,8.6,4501,');
    expect(gameLine.split(',')).toContain('high');
    expect(REQUIRED_CSV_HEADERS).not.toContain('priority');
    expect(headerLine).toContain('copies');
    expect(REQUIRED_CSV_HEADERS).not.toContain('copies');
    expect(gameLine).toContain(
      '"[{""locationId"":""psp"",""addedAt"":""2025-01-02T00:00:00.000Z""}]"'
    );
    expect(gameLine).toContain('2025-08-05T00:00:00.000Z');
    expect(gameLine).toContain('Favorites');
    expect(gameLine).toContain('[1]');
  });

  it('parses priority filters, sort and group', () => {
    const parsed = parseFilters(
      JSON.stringify({ sortField: 'priority', priorities: ['high', 'none', 'max'] }),
      DEFAULT_GAME_LIST_FILTERS
    );

    expect(parsed?.sortField).toBe('priority');
    expect(parsed?.priorities).toEqual(['high', 'none']);
    expect(normalizeGroupBy('priority')).toBe('priority');
  });
});
