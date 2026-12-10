import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import {
  SERIES_LIST_ORDER_STORAGE_KEY,
  SERIES_LISTS_STORAGE_KEY,
  SERIES_TIMELINE_STATUSES_STORAGE_KEY,
  SeriesService,
  buildIgdbSeriesListId,
  getSeriesListDisplayName,
  seriesListHasGame,
} from './series.service';
import { SyncEventsService } from './sync-events.service';
import { SYNC_OUTBOX_WRITER } from '../data/sync-outbox-writer';
import type { SeriesGameSnapshot, SeriesList, SeriesPlatform } from '../models/series.models';

describe('SeriesService', () => {
  let changed$: Subject<void>;
  const outboxWriterMock = {
    enqueueOperation: vi.fn().mockResolvedValue(undefined),
  };

  function configure(includeOutboxWriter = true): SeriesService {
    changed$ = new Subject<void>();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        SeriesService,
        { provide: SyncEventsService, useValue: { changed$: changed$.asObservable() } },
        ...(includeOutboxWriter
          ? [{ provide: SYNC_OUTBOX_WRITER, useValue: outboxWriterMock }]
          : []),
      ],
    });
    return TestBed.inject(SeriesService);
  }

  function storedLists(): Array<Record<string, unknown>> {
    const raw = localStorage.getItem(SERIES_LISTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as { lists: Array<Record<string, unknown>> }).lists : [];
  }

  beforeEach(() => {
    localStorage.removeItem(SERIES_LISTS_STORAGE_KEY);
    localStorage.removeItem(SERIES_TIMELINE_STATUSES_STORAGE_KEY);
    localStorage.removeItem(SERIES_LIST_ORDER_STORAGE_KEY);
    vi.clearAllMocks();
  });

  it('saves and syncs the custom list order, dropping unknown and duplicate ids', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 1, name: 'Zelda' });
    service.trackIgdbSeries({ igdbCollectionId: 2, name: 'Metroid' });
    vi.clearAllMocks();
    const emitted: Array<readonly string[] | null> = [];
    service.listOrder$.subscribe((order) => emitted.push(order));

    service.setListOrder(['igdb:2', 'igdb:404', ' igdb:1 ', 'igdb:2', '']);

    expect(emitted).toEqual([null, ['igdb:2', 'igdb:1']]);
    const stored = localStorage.getItem(SERIES_LIST_ORDER_STORAGE_KEY);
    expect(JSON.parse(stored ?? 'null')).toEqual({ version: 1, ids: ['igdb:2', 'igdb:1'] });
    expect(service.getSerializedListOrderValue()).toBe(stored);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledWith({
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: SERIES_LIST_ORDER_STORAGE_KEY, value: stored },
    });

    // No known list left in the order: the setting is removed everywhere.
    service.setListOrder(['igdb:404']);
    expect(emitted.at(-1)).toBeNull();
    expect(localStorage.getItem(SERIES_LIST_ORDER_STORAGE_KEY)).toBeNull();
    expect(service.getSerializedListOrderValue()).toBeNull();
    expect(outboxWriterMock.enqueueOperation).toHaveBeenLastCalledWith({
      entityType: 'setting',
      operation: 'delete',
      payload: { key: SERIES_LIST_ORDER_STORAGE_KEY },
    });
  });

  it('drops a deleted list from the custom order', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 1, name: 'Zelda' });
    service.trackIgdbSeries({ igdbCollectionId: 2, name: 'Metroid' });
    service.setListOrder(['igdb:1', 'igdb:2']);
    const emitted: Array<readonly string[] | null> = [];
    service.listOrder$.subscribe((order) => emitted.push(order));

    service.deleteList('igdb:1');
    // A list missing from the order leaves it as it is.
    service.deleteList('igdb:404');

    expect(emitted).toEqual([['igdb:1', 'igdb:2'], ['igdb:2']]);
    // Tracked again, the series goes at the end rather than back to the top.
    service.trackIgdbSeries({ igdbCollectionId: 1, name: 'Zelda' });
    expect(service.getSerializedListOrderValue()).toBe(
      JSON.stringify({ version: 1, ids: ['igdb:2'] })
    );
  });

  it('keeps a stored list without a tracked date in a stable place', () => {
    localStorage.setItem(
      SERIES_LISTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        lists: [
          {
            id: 'igdb:1',
            igdbCollectionId: 1,
            igdbName: 'Zelda',
            updatedAt: '2026-05-01T00:00:00.000Z',
          },
          { id: 'igdb:2', igdbCollectionId: 2, igdbName: 'Metroid' },
        ],
      })
    );
    const service = configure();

    expect(service.getList('igdb:1')?.createdAt).toBe('2026-05-01T00:00:00.000Z');
    expect(service.getList('igdb:2')?.createdAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('reloads the custom list order on sync and ignores malformed values', () => {
    const service = configure();
    const emitted: Array<readonly string[] | null> = [];
    service.listOrder$.subscribe((order) => emitted.push(order));

    localStorage.setItem(
      SERIES_LIST_ORDER_STORAGE_KEY,
      JSON.stringify({ version: 1, ids: ['custom:a', 7, 'igdb:3'] })
    );
    changed$.next();
    localStorage.setItem(SERIES_LIST_ORDER_STORAGE_KEY, JSON.stringify({ version: 1, ids: 'x' }));
    changed$.next();

    // Stored ids are kept as-is: lists can arrive from sync after their order does.
    expect(emitted).toEqual([null, ['custom:a', 'igdb:3'], null]);
  });

  it('tracks an IGDB series once, with remakes and remasters hidden, and syncs it', () => {
    const service = configure();

    const first = service.trackIgdbSeries({ igdbCollectionId: 12, name: ' Metal Gear ' });
    const second = service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Other name' });

    expect(first).toMatchObject({
      id: 'igdb:12',
      igdbCollectionId: 12,
      igdbName: 'Metal Gear',
      customName: null,
      showRemakes: false,
      showRemasters: false,
      showMobileGames: false,
      manualOrder: null,
      games: [],
    });
    expect(second?.id).toBe('igdb:12');
    expect(service.listLists()).toHaveLength(1);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(1);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledWith({
      entityType: 'setting',
      operation: 'upsert',
      payload: {
        key: SERIES_LISTS_STORAGE_KEY,
        value: localStorage.getItem(SERIES_LISTS_STORAGE_KEY),
      },
    });
  });

  it('rejects invalid series ids and blank custom names', () => {
    const service = configure();

    expect(service.trackIgdbSeries({ igdbCollectionId: 0, name: 'Zero' })).toBeNull();
    expect(service.createCustomList('   ')).toBeNull();
    expect(service.listLists()).toEqual([]);
    expect(outboxWriterMock.enqueueOperation).not.toHaveBeenCalled();
  });

  it('creates custom lists and sorts lists by display name', () => {
    const service = configure();

    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });
    const custom = service.createCustomList('Assassin’s Creed favorites');

    expect(custom?.id).toMatch(/^custom:/);
    expect(service.listLists().map((list) => getSeriesListDisplayName(list))).toEqual([
      'Assassin’s Creed favorites',
      'Metal Gear',
    ]);
  });

  it('renames lists, and a blank name restores the IGDB name but not a custom list name', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });
    const custom = service.createCustomList('Mine');

    const displayName = (): string | null => {
      const list = service.getList('igdb:12');
      return list ? getSeriesListDisplayName(list) : null;
    };

    service.renameList('igdb:12', ' MGS ');
    expect(displayName()).toBe('MGS');

    service.renameList('igdb:12', '');
    expect(displayName()).toBe('Metal Gear');

    const customId = custom?.id ?? '';
    service.renameList(customId, ' ');
    expect(service.getList(customId)?.customName).toBe('Mine');
  });

  it('updates list settings and manual order, and resets to release order', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });

    service.updateListSettings('igdb:12', { showRemakes: true });
    service.updateListSettings('igdb:12', { showMobileGames: true });
    service.setManualOrder('igdb:12', ['385', '375', '385', 'x']);
    expect(service.getList('igdb:12')).toMatchObject({
      showRemakes: true,
      showRemasters: false,
      showMobileGames: true,
      manualOrder: ['385', '375'],
    });

    service.setManualOrder('igdb:12', null);
    expect(service.getList('igdb:12')?.manualOrder).toBeNull();
  });

  it('keeps one override per game and drops it once nothing is left in it', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });

    service.setGameVisibility('igdb:12', '9001', 'show');
    service.addGame('igdb:12', '9001', {
      title: 'Twin Snakes',
      coverUrl: null,
      releaseDate: '2004-03-09T00:00:00.000Z',
      gameType: 'remake',
      platforms: [{ igdbId: 21, name: 'GameCube' }],
    });
    expect(service.getList('igdb:12')?.games).toEqual([
      {
        igdbGameId: '9001',
        visibility: 'show',
        added: {
          title: 'Twin Snakes',
          coverUrl: null,
          releaseDate: '2004-03-09T00:00:00.000Z',
          gameType: 'remake',
          platforms: [{ igdbId: 21, name: 'GameCube' }],
        },
      },
    ]);

    service.removeAddedGame('igdb:12', '9001');
    service.setGameVisibility('igdb:12', '9001', null);
    expect(service.getList('igdb:12')?.games).toEqual([]);
  });

  it('removes an added game with its visibility and place in the manual order', () => {
    const service = configure();
    service.createCustomList('Mine');
    const id = service.listLists()[0]?.id ?? '';
    const snapshot = {
      title: 'X',
      coverUrl: null,
      releaseDate: null,
      gameType: null,
      platforms: [],
    };
    service.addGame(id, '1', snapshot);
    service.addGame(id, '2', snapshot);
    service.setGameVisibility(id, '2', 'hide');
    service.setManualOrder(id, ['2', '1']);

    service.removeAddedGame(id, '2');
    expect(service.getList(id)?.games.map((override) => override.igdbGameId)).toEqual(['1']);
    expect(service.getList(id)?.manualOrder).toEqual(['1']);

    // Nothing to remove: no write.
    vi.clearAllMocks();
    service.removeAddedGame(id, '2');
    service.removeAddedGame(id, 'abc');
    expect(outboxWriterMock.enqueueOperation).not.toHaveBeenCalled();
  });

  it('normalizes added game platforms and reads snapshots saved without them', () => {
    const service = configure();
    service.createCustomList('Mine');
    const id = service.listLists()[0]?.id ?? '';

    service.addGame(id, '1', {
      title: 'Platforms',
      coverUrl: null,
      releaseDate: null,
      gameType: null,
      platforms: [
        { igdbId: 6, name: ' PC ' },
        { igdbId: 6, name: 'PC' },
        { igdbId: -1, name: 'Arcade' },
        { igdbId: 7, name: '  ' },
        'junk',
      ] as unknown as SeriesPlatform[],
    });
    service.addGame(id, '2', {
      title: 'Old snapshot',
      coverUrl: null,
      releaseDate: null,
      gameType: null,
    } as unknown as SeriesGameSnapshot);

    const platforms = service.getList(id)?.games.map((override) => override.added?.platforms);
    expect(platforms).toEqual([
      [
        { igdbId: 6, name: 'PC' },
        { igdbId: null, name: 'Arcade' },
      ],
      [],
    ]);
  });

  it('stores an added game release date as ISO', () => {
    const service = configure();
    service.createCustomList('Mine');
    const id = service.listLists()[0]?.id ?? '';

    service.addGame(id, '1', {
      title: 'Text date',
      coverUrl: null,
      releaseDate: 'May 1, 2005 UTC',
      gameType: null,
      platforms: [],
    });
    service.addGame(id, '2', {
      title: 'Bad date',
      coverUrl: null,
      releaseDate: 'soon',
      gameType: null,
      platforms: [],
    });

    const added = service.getList(id)?.games.map((override) => override.added?.releaseDate);
    expect(added).toEqual(['2005-05-01T00:00:00.000Z', null]);
  });

  it('ignores game changes with an invalid id, a blank title, or an unknown list', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });
    vi.clearAllMocks();

    service.setGameVisibility('igdb:12', 'abc', 'hide');
    service.addGame('igdb:12', '1', {
      title: ' ',
      coverUrl: null,
      releaseDate: null,
      gameType: null,
      platforms: [],
    });
    service.setGameVisibility('igdb:404', '1', 'hide');

    expect(service.getList('igdb:12')?.games).toEqual([]);
    expect(outboxWriterMock.enqueueOperation).not.toHaveBeenCalled();
  });

  it('deletes the setting everywhere when the last list is deleted', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });

    service.deleteList('igdb:12');
    service.deleteList('igdb:12');

    expect(localStorage.getItem(SERIES_LISTS_STORAGE_KEY)).toBeNull();
    expect(outboxWriterMock.enqueueOperation).toHaveBeenLastCalledWith({
      entityType: 'setting',
      operation: 'delete',
      payload: { key: SERIES_LISTS_STORAGE_KEY },
    });
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(2);
  });

  it('sets and clears timeline statuses, syncing only real changes', () => {
    const service = configure();

    service.setTimelineStatus('375', 'completed');
    service.setTimelineStatus('375', 'completed');
    service.setTimelineStatus('380', 'dropped');
    expect(service.getTimelineStatuses().get('375')?.status).toBe('completed');
    expect(JSON.parse(localStorage.getItem(SERIES_TIMELINE_STATUSES_STORAGE_KEY) ?? '{}')).toEqual({
      version: 1,
      statuses: {
        '375': { status: 'completed', updatedAt: expect.any(String) as string },
        '380': { status: 'dropped', updatedAt: expect.any(String) as string },
      },
    });
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(2);

    service.setTimelineStatus('380', null);
    service.setTimelineStatus('380', null);
    service.setTimelineStatus('375', null);
    expect(localStorage.getItem(SERIES_TIMELINE_STATUSES_STORAGE_KEY)).toBeNull();
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(4);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenLastCalledWith({
      entityType: 'setting',
      operation: 'delete',
      payload: { key: SERIES_TIMELINE_STATUSES_STORAGE_KEY },
    });
  });

  it('reloads both settings when a sync pull changes them', () => {
    const service = configure();
    const emitted: number[] = [];
    service.lists$.subscribe((lists) => emitted.push(lists.length));

    localStorage.setItem(
      SERIES_LISTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        lists: [{ id: 'igdb:7', igdbCollectionId: 7, igdbName: 'Zelda' }],
      })
    );
    localStorage.setItem(
      SERIES_TIMELINE_STATUSES_STORAGE_KEY,
      JSON.stringify({ version: 1, statuses: { '1': { status: 'completed', updatedAt: 'x' } } })
    );
    changed$.next();

    expect(emitted).toEqual([0, 1]);
    expect(service.getList('igdb:7')?.igdbName).toBe('Zelda');
    expect(service.getTimelineStatuses().get('1')?.status).toBe('completed');
  });

  it('drops malformed stored values instead of failing', () => {
    localStorage.setItem(
      SERIES_LISTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        lists: [
          null,
          { id: 'igdb:5', igdbCollectionId: 6, igdbName: 'Id mismatch' },
          { id: 'custom:x', igdbCollectionId: null, customName: '' },
          { id: 'custom:y', igdbCollectionId: null, customName: 'Kept', games: 'nope' },
        ],
      })
    );
    localStorage.setItem(
      SERIES_TIMELINE_STATUSES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        statuses: {
          abc: { status: 'completed' },
          '2': { status: 'beaten' },
          '3': 'completed',
          '4': { status: 'toString' },
        },
      })
    );
    const service = configure();

    expect(service.listLists()).toEqual([
      expect.objectContaining({ id: 'custom:y', customName: 'Kept', games: [] }),
    ]);
    expect(service.getTimelineStatuses().size).toBe(0);
  });

  it('ignores stored values from another payload version or with bad JSON', () => {
    localStorage.setItem(SERIES_LISTS_STORAGE_KEY, JSON.stringify({ version: 2, lists: [] }));
    localStorage.setItem(SERIES_TIMELINE_STATUSES_STORAGE_KEY, '{not json');
    const service = configure();

    expect(service.listLists()).toEqual([]);
    expect(service.getTimelineStatuses().size).toBe(0);
    expect(service.getSerializedListsValue()).toBeNull();
    expect(service.getSerializedStatusesValue()).toBeNull();
  });

  it('remembers the games seen in an IGDB list, saving only a changed set', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });
    const custom = service.createCustomList('Favorites');
    vi.clearAllMocks();

    expect(service.getList('igdb:12')?.seenGameIds).toBeNull();
    service.markGamesSeen('igdb:12', ['2', ' 1 ', '2', 'abc']);
    expect(service.getList('igdb:12')?.seenGameIds).toEqual(['2', '1']);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(1);

    service.markGamesSeen('igdb:12', ['1', '2']);
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(1);

    service.markGamesSeen('igdb:12', []);
    expect(service.getList('igdb:12')?.seenGameIds).toEqual([]);

    service.markGamesSeen(custom?.id ?? '', ['1']);
    expect(service.getList(custom?.id ?? '')?.seenGameIds).toBeNull();
    expect(outboxWriterMock.enqueueOperation).toHaveBeenCalledTimes(2);
  });

  it('reads seen games from storage, ignoring them on custom lists', () => {
    localStorage.setItem(
      SERIES_LISTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        lists: [
          { id: 'igdb:7', igdbCollectionId: 7, igdbName: 'Zelda', seenGameIds: ['1', 'x', '1'] },
          { id: 'igdb:8', igdbCollectionId: 8, igdbName: 'Mario', seenGameIds: 'nope' },
          { id: 'custom:a', igdbCollectionId: null, customName: 'Mine', seenGameIds: ['1'] },
        ],
      })
    );
    const service = configure();

    expect(service.getList('igdb:7')?.seenGameIds).toEqual(['1']);
    expect(service.getList('igdb:8')?.seenGameIds).toBeNull();
    expect(service.getList('custom:a')?.seenGameIds).toBeNull();
  });

  it('finds games in tracked lists by series, override, manual order or seen games', () => {
    const service = configure();
    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });
    const custom = service.createCustomList('Favorites');
    service.setManualOrder('igdb:12', ['30']);
    service.setGameVisibility('igdb:12', '20', 'hide');
    service.markGamesSeen('igdb:12', ['40']);
    service.addGame(custom?.id ?? '', '50', {
      title: 'Added',
      coverUrl: null,
      releaseDate: null,
      gameType: null,
      platforms: [],
    });

    expect(service.isGameInTrackedList('10', [12])).toBe(true);
    expect(service.isGameInTrackedList('20')).toBe(true);
    expect(service.isGameInTrackedList('30')).toBe(true);
    expect(service.isGameInTrackedList('40')).toBe(true);
    expect(service.isGameInTrackedList('50')).toBe(true);
    expect(service.isGameInTrackedList('60', [99])).toBe(false);
    expect(service.isGameInTrackedList('60')).toBe(false);
  });

  it('matches a list without overrides or seen games only by its series', () => {
    const list = {
      id: 'custom:a',
      igdbCollectionId: null,
      games: [],
      manualOrder: null,
      seenGameIds: null,
    } as unknown as SeriesList;

    expect(seriesListHasGame(list, '1', [5])).toBe(false);
    expect(seriesListHasGame({ ...list, igdbCollectionId: 5 }, '1', [5])).toBe(true);
  });

  it('still saves locally without an outbox writer', () => {
    const service = configure(false);

    service.trackIgdbSeries({ igdbCollectionId: 12, name: 'Metal Gear' });

    expect(storedLists().map((list) => list['id'])).toEqual([buildIgdbSeriesListId(12)]);
    expect(outboxWriterMock.enqueueOperation).not.toHaveBeenCalled();
  });
});
