import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { Subject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const ActionSheetController = function ActionSheetController() {
    return undefined;
  };
  const AlertController = function AlertController() {
    return undefined;
  };
  return {
    ActionSheetController,
    AlertController,
    IonBackButton: {},
    IonBadge: {},
    IonButton: {},
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonIcon: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
    IonListHeader: {},
    IonModal: {},
    IonNote: {},
    IonPopover: {},
    IonProgressBar: {},
    IonSearchbar: {},
    IonSpinner: {},
    IonThumbnail: {},
    IonTitle: {},
    IonToggle: {},
    IonToolbar: {},
  };
});

vi.mock('ionicons', () => ({ addIcons: vi.fn() }));

import { ActionSheetController, AlertController } from '@ionic/angular';
import type { SeriesList, SeriesTimeline, SeriesTimelineEntry } from '../core/models/series.models';
import { SeriesService } from '../core/services/series.service';
import {
  SeriesDataService,
  type SeriesLibrarySnapshot,
  type SeriesOverview,
} from './series-data.service';
import { SeriesDetailPage } from './series-detail.page';
import { SeriesPage } from './series.page';
import { SeriesTrackPickerComponent } from './series-track-picker.component';

const LIST: SeriesList = {
  id: 'igdb:44',
  igdbCollectionId: 44,
  igdbName: 'Metal Gear',
  customName: null,
  showRemakes: false,
  showRemasters: false,
  manualOrder: null,
  games: [],
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
};

function entry(overrides: Partial<SeriesTimelineEntry> = {}): SeriesTimelineEntry {
  return {
    igdbGameId: '1',
    title: 'Metal Gear',
    coverUrl: null,
    releaseDate: '1987-07-13T00:00:00.000Z',
    category: 'main',
    visible: true,
    added: false,
    status: null,
    statusSource: null,
    inCollection: false,
    inWishlist: false,
    state: 'notPlayed',
    ...overrides,
  };
}

function overview(timeline: Partial<SeriesTimeline> | null, extra: Partial<SeriesOverview> = {}) {
  return {
    list: LIST,
    name: 'Metal Gear',
    timeline: timeline
      ? { entries: [], totalCount: 0, finishedCount: 0, nextUp: null, ...timeline }
      : null,
    loading: false,
    error: false,
    ...extra,
  } satisfies SeriesOverview;
}

const EMPTY_LIBRARY: SeriesLibrarySnapshot = { index: new Map(), targets: new Map() };

describe('Series pages', () => {
  const routerMock = { navigate: vi.fn().mockResolvedValue(true) };
  const seriesServiceMock = {
    setTimelineStatus: vi.fn(),
    deleteList: vi.fn(),
    trackIgdbSeries: vi.fn(),
    getList: vi.fn().mockReturnValue(null),
  };
  const dataMock = {
    watchOverviews: vi.fn().mockReturnValue(of([])),
    watchList: vi.fn(),
    library$: of(EMPTY_LIBRARY),
    reloadCatalog: vi.fn(),
    getLibraryTarget: (library: SeriesLibrarySnapshot, id: string) =>
      library.targets.get(id) ?? null,
    loadSuggestions: vi.fn(),
    searchSeries: vi.fn(),
  };
  let sheetOptions: { buttons: Array<{ text: string; role?: string; handler?: () => void }> };
  let alertOptions: { buttons: Array<{ text: string; role?: string; handler?: () => void }> };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: routerMock },
        { provide: SeriesService, useValue: seriesServiceMock },
        { provide: SeriesDataService, useValue: dataMock },
        {
          provide: ActivatedRoute,
          useValue: { paramMap: of(convertToParamMap({ id: 'igdb:44' })) },
        },
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
        {
          provide: ActionSheetController,
          useValue: {
            create: vi.fn((options: typeof sheetOptions) => {
              sheetOptions = options;
              return Promise.resolve({ present: vi.fn() });
            }),
          },
        },
        {
          provide: AlertController,
          useValue: {
            create: vi.fn((options: typeof alertOptions) => {
              alertOptions = options;
              return Promise.resolve({ present: vi.fn() });
            }),
          },
        },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  describe('SeriesPage', () => {
    function create(): SeriesPage {
      return TestBed.runInInjectionContext(() => new SeriesPage());
    }

    it('describes progress and what is next', () => {
      const page = create();
      const next = entry({
        igdbGameId: '2',
        title: 'Metal Gear 2',
        coverUrl: 'next.jpg',
        state: 'nextUp',
      });
      const ready = overview({
        entries: [entry({ coverUrl: 'first.jpg' }), next],
        totalCount: 4,
        finishedCount: 1,
        nextUp: next,
      });

      expect(page.getNextUpLabel(ready)).toBe('Next up: Metal Gear 2');
      expect(page.getProgressLabel(ready)).toBe('1 of 4 finished');
      expect(page.getProgressValue(ready)).toBe(0.25);
      expect(page.getCoverUrl(ready)).toBe('next.jpg');
    });

    it('covers loading, failed, playing, caught-up and unreleased series', () => {
      const page = create();
      const playing = entry({ title: 'MGS', state: 'playing' });

      expect(page.getNextUpLabel(overview(null, { loading: true }))).toBe('Loading games...');
      expect(page.getNextUpLabel(overview(null, { error: true }))).toBe('Unable to load games');
      expect(page.getNextUpLabel(overview({ entries: [playing], totalCount: 1 }))).toBe(
        'Playing: MGS'
      );
      expect(page.getNextUpLabel(overview({ totalCount: 2, finishedCount: 2 }))).toBe(
        'All caught up'
      );
      expect(page.getNextUpLabel(overview({}))).toBe('No released games yet');
      expect(page.getProgressLabel(overview(null))).toBe('');
      expect(page.getProgressValue(overview({}))).toBe(0);
      expect(page.getCoverUrl(overview(null))).toBeNull();
      expect(
        page.getCoverUrl(overview({ entries: [entry({ visible: false, coverUrl: 'x' })] }))
      ).toBeNull();
    });

    it('opens a tracked series only after the picker has closed', () => {
      const page = create();
      page.openPicker();
      expect(page.isPickerOpen).toBe(true);

      page.onTracked('igdb:44');
      expect(page.isPickerOpen).toBe(false);
      expect(routerMock.navigate).not.toHaveBeenCalled();

      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs/series', 'igdb:44']);

      page.openPicker();
      page.closePicker();
      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenCalledTimes(1);
    });
  });

  describe('SeriesDetailPage', () => {
    function create(): SeriesDetailPage {
      return TestBed.runInInjectionContext(() => new SeriesDetailPage());
    }

    it('watches the list from the route', async () => {
      const ready = overview({});
      dataMock.watchList.mockReturnValue(of(ready));
      const page = create();

      await expect(firstValueFrom(page.vm$)).resolves.toEqual({
        overview: ready,
        library: EMPTY_LIBRARY,
      });
      expect(dataMock.watchList).toHaveBeenCalledWith('igdb:44');
    });

    it('filters hidden games unless shown, and styles each state', () => {
      const page = create();
      const hidden = entry({ igdbGameId: '2', visible: false, state: 'dropped' });
      const ready = overview({
        entries: [entry({ state: 'nextUp' }), hidden],
        totalCount: 2,
        finishedCount: 1,
      });

      expect(page.getVisibleEntries(ready)).toHaveLength(1);
      expect(page.getHiddenCount(ready)).toBe(1);
      page.onShowHiddenChange(true);
      expect(page.getVisibleEntries(ready)).toHaveLength(2);
      expect(page.getProgressValue(ready)).toBe(0.5);
      expect(page.getEntryClasses(hidden)).toEqual({
        'entry-next-up': false,
        'entry-dropped': true,
        'entry-upcoming': false,
        'entry-hidden': true,
      });
      expect(page.getVisibleEntries(overview(null))).toEqual([]);
      expect(page.getHiddenCount(overview(null))).toBe(0);
      expect(page.getProgressValue(overview(null))).toBe(0);
    });

    it('labels years, library lists and statuses', () => {
      const page = create();
      expect(page.getYearLabel(entry())).toBe('1987');
      expect(page.getYearLabel(entry({ releaseDate: null }))).toBe('TBA');
      expect(page.getYearLabel(entry({ releaseDate: 'not a date' }))).toBe('TBA');
      expect(page.getLibraryLabel(entry({ inCollection: true, inWishlist: true }))).toBe(
        'Collection'
      );
      expect(page.getLibraryLabel(entry({ inWishlist: true }))).toBe('Wishlist');
      expect(page.getLibraryLabel(entry())).toBe('Not in library');
      expect(page.getStatusIcon('paused')).toBe('pause');
      expect(page.getStatusColor('completed')).toBe('#d4af37');
      expect(page.getStatusLabel('wantToPlay')).toBe('Want to Play');
    });

    it('opens a library game in its list', async () => {
      const page = create();
      const library: SeriesLibrarySnapshot = {
        index: new Map(),
        targets: new Map([['1', { listType: 'collection', platformIgdbId: 18 }]]),
      };

      await page.onEntryClick(entry({ inCollection: true }), library);

      expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs', 'collection'], {
        queryParams: { openGame: '1', openGamePlatform: 18 },
      });
    });

    it('sets and clears the timeline status of a game outside the library', async () => {
      const page = create();

      await page.onEntryClick(entry(), EMPTY_LIBRARY);
      expect(sheetOptions.buttons.map((button) => button.text)).toEqual([
        'Playing',
        'Want to Play',
        'Completed',
        'Paused',
        'Dropped',
        'Replay',
        'Cancel',
      ]);
      sheetOptions.buttons[2]?.handler?.();
      expect(seriesServiceMock.setTimelineStatus).toHaveBeenCalledWith('1', 'completed');

      await page.openStatusPicker(entry({ status: 'completed', statusSource: 'timeline' }));
      expect(sheetOptions.buttons[2]?.text).toBe('Completed ✓');
      const clear = sheetOptions.buttons.find((button) => button.text === 'Clear Status');
      clear?.handler?.();
      expect(seriesServiceMock.setTimelineStatus).toHaveBeenLastCalledWith('1', null);
    });

    it('stops tracking after confirmation and returns to the Series tab', async () => {
      const page = create();
      page.openActions(new Event('click'));
      expect(page.isActionsPopoverOpen).toBe(true);

      await page.confirmStopTracking(overview({}));
      expect(page.isActionsPopoverOpen).toBe(false);
      expect(seriesServiceMock.deleteList).not.toHaveBeenCalled();

      alertOptions.buttons.find((button) => button.role === 'destructive')?.handler?.();
      expect(seriesServiceMock.deleteList).toHaveBeenCalledWith('igdb:44');
      expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs/series'], { replaceUrl: true });
    });

    it('retries IGDB series only', () => {
      const page = create();
      page.closeActions();
      page.retry(overview(null, { error: true }));
      page.retry(overview(null, { list: { ...LIST, id: 'custom:x', igdbCollectionId: null } }));

      expect(dataMock.reloadCatalog).toHaveBeenCalledTimes(1);
      expect(dataMock.reloadCatalog).toHaveBeenCalledWith(44);
    });
  });

  describe('SeriesTrackPickerComponent', () => {
    function create(): SeriesTrackPickerComponent {
      return TestBed.runInInjectionContext(() => new SeriesTrackPickerComponent());
    }

    it('loads suggestions, and offers a retry when they fail', async () => {
      dataMock.loadSuggestions.mockRejectedValueOnce(new Error('boom'));
      const picker = create();

      await picker.loadSuggestions();
      expect(picker.suggestionsState).toBe('error');

      dataMock.loadSuggestions.mockResolvedValueOnce([
        { igdbCollectionId: 7, name: 'Zelda', gameCount: 40, libraryGameCount: 2 },
      ]);
      await picker.loadSuggestions();
      expect(picker.suggestionsState).toBe('ready');
      expect(picker.suggestions).toHaveLength(1);
    });

    it('debounces searches and ignores short queries', () => {
      vi.useFakeTimers();
      dataMock.loadSuggestions.mockResolvedValue([]);
      const results = new Subject<
        Array<{ igdbCollectionId: number; name: string; gameCount: number }>
      >();
      dataMock.searchSeries.mockReturnValue(results);
      const picker = create();
      picker.ngOnInit();

      picker.onQueryChange('ze');
      picker.onQueryChange('zelda');
      expect(picker.search).toEqual({ kind: 'loading' });
      vi.advanceTimersByTime(300);
      expect(dataMock.searchSeries).toHaveBeenCalledTimes(1);
      expect(dataMock.searchSeries).toHaveBeenCalledWith('zelda');
      results.next([{ igdbCollectionId: 7, name: 'Zelda', gameCount: 40 }]);
      expect(picker.search).toEqual({
        kind: 'results',
        items: [{ igdbCollectionId: 7, name: 'Zelda', gameCount: 40 }],
      });

      picker.onQueryChange(undefined);
      vi.advanceTimersByTime(300);
      expect(picker.search).toEqual({ kind: 'idle' });
    });

    it('shows a search error', () => {
      vi.useFakeTimers();
      dataMock.loadSuggestions.mockResolvedValue([]);
      dataMock.searchSeries.mockReturnValue(throwError(() => new Error('down')));
      const picker = create();
      picker.ngOnInit();

      picker.onQueryChange('zelda');
      vi.advanceTimersByTime(300);
      expect(picker.search).toEqual({ kind: 'error' });
    });

    it('tracks a series and reports its list id', () => {
      const picker = create();
      const emitted: string[] = [];
      picker.tracked.subscribe((id) => emitted.push(id));
      seriesServiceMock.trackIgdbSeries.mockReturnValueOnce(LIST).mockReturnValueOnce(null);

      picker.track({ igdbCollectionId: 44, name: 'Metal Gear', gameCount: 16 });
      picker.track({ igdbCollectionId: 0, name: 'Bad', gameCount: 0 });

      expect(seriesServiceMock.trackIgdbSeries).toHaveBeenCalledWith({
        igdbCollectionId: 44,
        name: 'Metal Gear',
      });
      expect(emitted).toEqual(['igdb:44']);
      expect(picker.isTracked(44)).toBe(false);
      expect(seriesServiceMock.getList).toHaveBeenCalledWith('igdb:44');
      expect(picker.getGameCountLabel(1)).toBe('1 game');
      expect(picker.getGameCountLabel(3)).toBe('3 games');
    });
  });
});
