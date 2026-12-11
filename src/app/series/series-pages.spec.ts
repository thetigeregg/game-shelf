import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const ActionSheetController = function ActionSheetController() {
    return undefined;
  };
  const AlertController = function AlertController() {
    return undefined;
  };
  const ToastController = function ToastController() {
    return undefined;
  };
  return {
    ActionSheetController,
    AlertController,
    ToastController,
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
    IonRadio: {},
    IonRadioGroup: {},
    IonReorder: {},
    IonReorderGroup: {},
    IonSearchbar: {},
    IonSegment: {},
    IonSegmentButton: {},
    IonSpinner: {},
    IonThumbnail: {},
    IonTitle: {},
    IonToggle: {},
    IonToolbar: {},
  };
});

vi.mock('ionicons', () => ({ addIcons: vi.fn() }));

// Game detail's own component tree (media, Series section) is covered by its specs.
vi.mock('./series-game-detail.component', () => ({ SeriesGameDetailComponent: {} }));
// The library's own detail (and its editors) comes from the list component, covered by its specs.
vi.mock('../features/game-list/game-list.component', () => ({ GameListComponent: {} }));

import { ActionSheetController, AlertController, ToastController } from '@ionic/angular';
import type { SeriesList, SeriesTimeline, SeriesTimelineEntry } from '../core/models/series.models';
import { DebugLogService } from '../core/services/debug-log.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import { PlatformCustomizationService } from '../core/services/platform-customization.service';
import { PlatformOrderService } from '../core/services/platform-order.service';
import { SeriesService } from '../core/services/series.service';
import { PreferenceStorageService } from '../core/storage/preference-storage.service';
import {
  SeriesDataService,
  type SeriesLibrarySnapshot,
  type SeriesOverview,
} from './series-data.service';
import { SeriesDetailPage } from './series-detail.page';
import { SeriesPage } from './series.page';
import { SeriesProgressComponent } from './series-progress.component';
import { SeriesTrackPickerComponent } from './series-track-picker.component';
import { SERIES_LIST_PREFERENCES_STORAGE_KEY } from './series-list-controls';
import {
  SERIES_ADD_GAME_SOURCE_STORAGE_KEY,
  SeriesAddGameComponent,
  buildSeriesGameSnapshot,
} from './series-add-game.component';
import type { GameCatalogResult, GameEntry } from '../core/models/game.models';

const LIST: SeriesList = {
  id: 'igdb:44',
  igdbCollectionId: 44,
  igdbName: 'Metal Gear',
  customName: null,
  showRemakes: false,
  showRemasters: false,
  showMobileGames: false,
  manualOrder: null,
  games: [],
  seenGameIds: null,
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
    gameType: 'main_game',
    edition: false,
    platforms: [],
    mobileOnly: false,
    releaseStatus: null,
    hiddenBy: null,
    visible: true,
    added: false,
    inCatalog: true,
    status: null,
    statusSource: null,
    inCollection: false,
    hasCopy: false,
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
    newGameIds: new Set<string>(),
    ...extra,
  } satisfies SeriesOverview;
}

const EMPTY_LIBRARY: SeriesLibrarySnapshot = {
  index: new Map(),
  targets: new Map(),
  identities: new Map(),
};

describe('Series pages', () => {
  const routerMock = { navigate: vi.fn().mockResolvedValue(true) };
  const toastControllerMock = {
    create: vi.fn(() => Promise.resolve({ present: vi.fn().mockResolvedValue(undefined) })),
  };
  const listOrder$ = new BehaviorSubject<readonly string[] | null>(null);
  const seriesServiceMock = {
    listOrder$,
    setListOrder: vi.fn((ids: readonly string[]) => {
      listOrder$.next(ids);
    }),
    setTimelineStatus: vi.fn(),
    deleteList: vi.fn(),
    trackIgdbSeries: vi.fn(),
    createCustomList: vi.fn(),
    getList: vi.fn().mockReturnValue(null),
    updateListSettings: vi.fn(),
    setGameVisibility: vi.fn(),
    removeAddedGame: vi.fn(),
    addGame: vi.fn(),
    setManualOrder: vi.fn(),
    renameList: vi.fn(),
    markGamesSeen: vi.fn(),
  };
  const gameShelfMock = {
    setGameStatusForGames: vi.fn().mockResolvedValue(undefined),
    watchList: vi.fn(),
  };
  const debugLogMock = { error: vi.fn(), warn: vi.fn(), trace: vi.fn() };
  const changeDetectorMock = { markForCheck: vi.fn(), detectChanges: vi.fn() };
  let queryParams: Record<string, string> = {};
  const dataMock = {
    watchOverviews: vi.fn().mockReturnValue(of([])),
    watchList: vi.fn().mockReturnValue(of(null)),
    library$: of(EMPTY_LIBRARY),
    libraryGames$: of<GameEntry[]>([]),
    reloadCatalog: vi.fn(),
    getLibraryTarget: (library: SeriesLibrarySnapshot, id: string) =>
      library.targets.get(id) ?? null,
    loadSuggestions: vi.fn(),
    searchSeries: vi.fn(),
    searchGames: vi.fn(),
  };
  let sheetOptions: { buttons: Array<{ text: string; role?: string; handler?: () => void }> };
  let alertOptions: {
    header?: string;
    message?: string;
    inputs?: Array<{ name: string; value?: string; placeholder?: string }>;
    buttons: Array<{
      text: string;
      role?: string;
      handler?: (data?: { name?: string }) => unknown;
    }>;
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: routerMock },
        { provide: SeriesService, useValue: seriesServiceMock },
        { provide: SeriesDataService, useValue: dataMock },
        { provide: GameShelfService, useValue: gameShelfMock },
        { provide: DebugLogService, useValue: debugLogMock },
        {
          provide: PlatformCustomizationService,
          useValue: {
            getDisplayNameWithAliasSource: (name: string) => (name.trim() ? `aliased:${name}` : ''),
          },
        },
        {
          provide: PlatformOrderService,
          useValue: {
            comparePlatformNamesByCustomOrder: (left: string, right: string) => {
              const order = ['PC', 'PlayStation 2', 'PlayStation'];
              const rank = (name: string) => {
                const index = order.indexOf(name);
                return index === -1 ? order.length : index;
              };
              return rank(left) - rank(right);
            },
          },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({ id: 'igdb:44' })),
            get snapshot() {
              return { queryParamMap: convertToParamMap(queryParams) };
            },
          },
        },
        { provide: ChangeDetectorRef, useValue: changeDetectorMock },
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
        { provide: ToastController, useValue: toastControllerMock },
      ],
    });
  });

  afterEach(() => {
    changeDetectorMock.detectChanges.mockReset();
    listOrder$.next(null);
    localStorage.removeItem(SERIES_LIST_PREFERENCES_STORAGE_KEY);
    queryParams = {};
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
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/next.jpg',
        state: 'nextUp',
      });
      const ready = overview({
        entries: [
          entry({ coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/first.jpg' }),
          next,
        ],
        totalCount: 4,
        finishedCount: 1,
        nextUp: next,
      });

      expect(page.getNextUpLabel(ready)).toBe('Next up: Metal Gear 2');
      expect(page.getCoverUrl(ready, EMPTY_LIBRARY)).toContain('next.jpg');
      // Without a next-up cover, the first visible game's cover stands in.
      expect(
        page.getCoverUrl(overview({ entries: ready.timeline?.entries ?? [] }), EMPTY_LIBRARY)
      ).toContain('first.jpg');
    });

    it('counts the new games a series shows', () => {
      const page = create();
      const withNew = overview(
        { entries: [entry({ igdbGameId: '1' }), entry({ igdbGameId: '2', visible: false })] },
        { newGameIds: new Set(['1', '2']) }
      );

      expect(page.getNewCount(withNew)).toBe(1);
      expect(page.getNewCount(overview({ entries: [entry()] }))).toBe(0);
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
      expect(page.getNextUpLabel(overview({}))).toBe('No games yet');
      expect(page.getNextUpLabel(overview({ entries: [entry({ state: 'upcoming' })] }))).toBe(
        'No released games yet'
      );
      expect(page.getCoverUrl(overview(null), EMPTY_LIBRARY)).toBeNull();
      expect(
        page.getCoverUrl(
          overview({ entries: [entry({ visible: false, coverUrl: 'https://x.test/a.jpg' })] }),
          EMPTY_LIBRARY
        )
      ).toBeNull();
    });

    describe('search, sort and filter', () => {
      function named(id: string, name: string, total: number, finished: number) {
        return overview(
          { totalCount: total, finishedCount: finished },
          { list: { ...LIST, id, customName: name }, name }
        );
      }
      const zelda = named('igdb:1', 'Zelda', 4, 1);
      const metroid = named('igdb:2', 'Metroid', 2, 2);
      const persona = named('igdb:3', 'Persona', 4, 3);

      async function latestVm(page: SeriesPage) {
        return firstValueFrom(page.vm$);
      }

      beforeEach(() => {
        // The service gives lists in name order.
        dataMock.watchOverviews.mockReturnValue(of([metroid, persona, zelda]));
      });

      it('searches by name and hides completed series, saving the choice per device', async () => {
        const page = create();
        page.onSearchChange('ZEL');
        expect(page.searchQuery).toBe('ZEL');
        expect((await latestVm(page)).shown.map((item) => item.name)).toEqual(['Zelda']);

        page.onSearchChange(null);
        page.onHideCompletedChange(true);
        expect((await latestVm(page)).shown.map((item) => item.name)).toEqual(['Persona', 'Zelda']);
        expect(JSON.parse(localStorage.getItem(SERIES_LIST_PREFERENCES_STORAGE_KEY) ?? '')).toEqual(
          { sort: 'name', hideCompleted: true }
        );

        // A new visit reads the saved choice.
        expect((await latestVm(create())).preferences.hideCompleted).toBe(true);
      });

      it('sorts by the chosen option and ignores unknown ones', async () => {
        const page = create();
        page.onSortChange('progress');
        expect((await latestVm(page)).shown.map((item) => item.name)).toEqual([
          'Persona',
          'Zelda',
          'Metroid',
        ]);

        page.onSortChange('rating');
        expect((await latestVm(page)).preferences.sort).toBe('progress');
      });

      it('opens the sort and filter popover, and closes it on dismiss or edit', () => {
        const page = create();
        const event = new Event('click');
        page.openControls(event);
        expect(page.isControlsPopoverOpen).toBe(true);
        expect(page.controlsPopoverEvent).toBe(event);

        page.closeControls();
        expect(page.isControlsPopoverOpen).toBe(false);

        page.openControls(event);
        page.setEditing(true);
        expect(page.isControlsPopoverOpen).toBe(false);
      });

      it('saves reordered lists and switches to the custom order on the first drag', async () => {
        listOrder$.next(['igdb:3']);
        const page = create();
        page.onSearchChange('zelda');
        page.onHideCompletedChange(true);
        page.onSortChange('progress');

        page.setEditing(true);
        expect(page.editing).toBe(true);
        let vm = await latestVm(page);
        // Opening Edit alone keeps the chosen sort.
        expect(vm.preferences.sort).toBe('progress');
        // Edit mode lists every series, ignoring search and Hide completed.
        expect(vm.editOrder.map((item) => item.name)).toEqual(['Persona', 'Metroid', 'Zelda']);

        const complete = vi.fn();
        page.onReorder(
          vm.editOrder,
          new CustomEvent('ionItemReorder', {
            detail: { from: 2, to: 0, complete },
          })
        );
        expect(seriesServiceMock.setListOrder).toHaveBeenCalledWith(['igdb:1', 'igdb:3', 'igdb:2']);
        expect(complete).toHaveBeenCalledTimes(1);
        expect((await latestVm(page)).preferences.sort).toBe('custom');

        // A drop in place, or past the end, saves nothing.
        vm = await latestVm(page);
        page.onReorder(
          vm.editOrder,
          new CustomEvent('ionItemReorder', {
            detail: { from: 1, to: 1, complete },
          })
        );
        page.onReorder(
          vm.editOrder,
          new CustomEvent('ionItemReorder', {
            detail: { from: 0, to: 5, complete },
          })
        );
        expect(seriesServiceMock.setListOrder).toHaveBeenCalledTimes(1);
        expect(complete).toHaveBeenCalledTimes(3);

        page.setEditing(false);
        vm = await latestVm(page);
        expect(page.editing).toBe(false);
        expect(vm.shown.map((item) => item.name)).toEqual(['Zelda']);
      });

      it('keeps the sort when Edit closes without a drag', async () => {
        const page = create();
        page.onSortChange('gamesLeft');
        page.setEditing(true);
        page.setEditing(false);

        expect((await latestVm(page)).preferences.sort).toBe('gamesLeft');
      });

      it('leaves edit mode once the last series is gone', () => {
        const overviews$ = new BehaviorSubject<SeriesOverview[]>([zelda]);
        dataMock.watchOverviews.mockReturnValue(overviews$);
        const page = create();
        const subscription = page.vm$.subscribe();
        page.setEditing(true);

        overviews$.next([]);

        expect(page.editing).toBe(false);
        expect(changeDetectorMock.markForCheck).toHaveBeenCalled();
        subscription.unsubscribe();
      });

      it('keeps the default choice when storage fails', async () => {
        const storage = TestBed.inject(PreferenceStorageService);
        vi.spyOn(storage, 'getItem').mockImplementation(() => {
          throw new Error('blocked');
        });
        vi.spyOn(storage, 'setItem').mockImplementation(() => {
          throw new Error('blocked');
        });

        const page = create();
        expect((await latestVm(page)).preferences).toEqual({ sort: 'name', hideCompleted: false });
        page.onSortChange('gamesLeft');
        expect((await latestVm(page)).preferences.sort).toBe('gamesLeft');
      });
    });

    it('opens a tracked series only after the picker has closed', () => {
      const page = create();
      page.openPicker();
      expect(page.isPickerOpen).toBe(true);

      page.onTracked('igdb:44');
      expect(page.isPickerOpen).toBe(false);
      expect(routerMock.navigate).not.toHaveBeenCalled();

      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs/series', 'igdb:44'], {});

      page.openPicker();
      page.closePicker();
      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenCalledTimes(1);
    });

    it('opens a new custom list in edit mode once the picker has closed', () => {
      const page = create();
      page.openPicker();
      page.onCreated('custom:abc');
      expect(page.isPickerOpen).toBe(false);

      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs/series', 'custom:abc'], {
        queryParams: { edit: '1' },
      });

      // A later tracked series opens normally.
      page.openPicker();
      page.onTracked('igdb:44');
      page.onPickerDidDismiss();
      expect(routerMock.navigate).toHaveBeenLastCalledWith(['/tabs/series', 'igdb:44'], {});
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

    it('keeps the new games of this visit and marks every IGDB game seen, once', async () => {
      const loaded = overview(
        {
          entries: [
            entry({ igdbGameId: '1' }),
            entry({ igdbGameId: '2' }),
            entry({ igdbGameId: '3', added: true, inCatalog: false }),
          ],
        },
        { newGameIds: new Set(['2']) }
      );
      const list$ = new Subject<SeriesOverview | null>();
      dataMock.watchList.mockReturnValue(list$);
      const page = create();

      list$.next(overview(null, { loading: true }));
      list$.next(loaded);
      list$.next(overview({ entries: [] }, { newGameIds: new Set() }));
      expect(seriesServiceMock.markGamesSeen).not.toHaveBeenCalled();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(seriesServiceMock.markGamesSeen).toHaveBeenCalledTimes(1);
      expect(seriesServiceMock.markGamesSeen).toHaveBeenCalledWith('igdb:44', ['1', '2']);
      expect(page.isNew(entry({ igdbGameId: '2' }))).toBe(true);
      expect(page.isNew(entry({ igdbGameId: '1' }))).toBe(false);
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
      expect(page.getEntryClasses(hidden)).toEqual({
        'entry-next-up': false,
        'entry-dropped': true,
        'entry-upcoming': false,
        'entry-hidden': true,
      });
      expect(page.getVisibleEntries(overview(null))).toEqual([]);
      expect(page.getHiddenCount(overview(null))).toBe(0);
    });

    it('labels years, library lists and statuses', () => {
      const page = create();
      expect(page.getYearLabel(entry())).toBe('1987');
      expect(page.getYearLabel(entry({ releaseDate: null }))).toBe('TBA');
      expect(page.getYearLabel(entry({ releaseDate: 'not a date' }))).toBe('TBA');
      expect(
        page.getLibraryLabel(entry({ inCollection: true, hasCopy: true, inWishlist: true }))
      ).toBe('Owned');
      expect(page.getLibraryLabel(entry({ inCollection: true, inWishlist: true }))).toBe(
        'No known copy'
      );
      expect(page.getLibraryLabel(entry({ inWishlist: true }))).toBe('In wishlist');
      expect(page.getLibraryLabel(entry())).toBe('Not in library');
      expect(
        page.getLibraryPillClass(entry({ inCollection: true, hasCopy: true, inWishlist: true }))
      ).toBe('entry-pill-owned');
      expect(page.getLibraryPillClass(entry({ inCollection: true }))).toBe('entry-pill-no-copy');
      expect(page.getLibraryPillClass(entry({ inWishlist: true }))).toBe('entry-pill-wishlist');
      expect(page.getLibraryPillClass(entry())).toBe('entry-pill-missing');
      expect(page.getStatusIcon('paused')).toBe('pause');
      expect(page.getStatusColor('completed')).toBe('#d4af37');
      expect(page.getStatusLabel('wantToPlay')).toBe('Want to Play');
    });

    it('shows library platforms for owned games and every IGDB platform otherwise', () => {
      const page = create();
      const library: SeriesLibrarySnapshot = {
        index: new Map(),
        targets: new Map([
          [
            '1',
            {
              listType: 'collection',
              platformIgdbId: 7,
              coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mine.jpg',
              platforms: [
                { igdbId: 7, name: 'PlayStation' },
                { igdbId: 8, name: 'PlayStation 2' },
              ],
            },
          ],
        ]),
      };
      const igdbPlatforms = [
        { igdbId: 7, name: 'PlayStation' },
        { igdbId: 6, name: 'PC' },
        { igdbId: 6, name: 'PC' },
        { igdbId: null, name: ' ' },
      ];

      // The user's platform order puts PC first, then PlayStation 2, then PlayStation.
      expect(page.getPlatformLabel(entry({ platforms: igdbPlatforms }), library)).toBe(
        'aliased:PlayStation 2 / aliased:PlayStation'
      );
      expect(
        page.getPlatformLabel(entry({ igdbGameId: '2', platforms: igdbPlatforms }), library)
      ).toBe('aliased:PC / aliased:PlayStation');
      expect(page.getPlatformLabel(entry({ igdbGameId: '2' }), library)).toBe('');
      expect(page.getCoverUrl(entry(), library)).toContain('mine.jpg');
      expect(page.getCoverUrl(entry({ igdbGameId: '2' }), library)).toBe(
        'assets/icon/placeholder.png'
      );
    });

    it('tints finished rows with their status color and names the hidden reason', () => {
      const page = create();

      expect(page.getRowBackground(entry({ state: 'completed', status: 'completed' }))).toBe(
        'rgba(212, 175, 55, 0.14)'
      );
      expect(page.getRowBackground(entry({ state: 'completed', status: 'replay' }))).toBe(
        'rgba(126, 87, 194, 0.14)'
      );
      expect(page.getRowBackground(entry({ state: 'dropped', status: 'dropped' }))).toBe(
        'rgba(127, 140, 141, 0.14)'
      );
      expect(page.getRowBackground(entry({ state: 'playing', status: 'playing' }))).toBeNull();
      expect(page.getHiddenReason(entry())).toBeNull();
      expect(page.getHiddenReason(entry({ hiddenBy: 'user' }))).toBe('By you');
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', edition: true }))).toBe('Edition');
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', mobileOnly: true }))).toBe(
        'Mobile & browser'
      );
      // A mobile remake keeps its type label: the remakes setting hides it too.
      expect(
        page.getHiddenReason(
          entry({ hiddenBy: 'rules', mobileOnly: true, category: 'remake', gameType: 'remake' })
        )
      ).toBe('Remake');
      expect(
        page.getHiddenReason(
          entry({
            hiddenBy: 'rules',
            category: 'cancelled',
            releaseStatus: 'cancelled',
            edition: true,
          })
        )
      ).toBe('Cancelled');
      expect(
        page.getHiddenReason(
          entry({ hiddenBy: 'rules', category: 'cancelled', releaseStatus: 'rumored' })
        )
      ).toBe('Rumored');
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', gameType: 'remaster' }))).toBe(
        'Remaster'
      );
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', gameType: 'expanded_game' }))).toBe(
        'Expanded'
      );
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', gameType: 'dlc' }))).toBe('DLC');
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', gameType: 'standalone_thing' }))).toBe(
        'Standalone thing'
      );
      expect(page.getHiddenReason(entry({ hiddenBy: 'rules', gameType: null }))).toBe('Other');
    });

    describe('library detail', () => {
      const game = { igdbGameId: '1', platformIgdbId: 18, title: 'Metal Gear' };
      const lists = {
        collection: { openGameDetail: vi.fn() },
        wishlist: { openGameDetail: vi.fn() },
      };

      function libraryWith(listType: 'collection' | 'wishlist'): SeriesLibrarySnapshot {
        return {
          index: new Map(),
          targets: new Map([
            ['1', { listType, platformIgdbId: 18, coverUrl: null, platforms: [] }],
          ]),
          identities: new Map(),
        };
      }

      function createWithLists(): SeriesDetailPage {
        const page = create();
        // Stands in for the detail-only lists the template renders on demand.
        changeDetectorMock.detectChanges.mockImplementation(() => {
          Object.assign(page, {
            collectionDetail: page.libraryDetailListTypes.has('collection')
              ? lists.collection
              : undefined,
            wishlistDetail: page.libraryDetailListTypes.has('wishlist')
              ? lists.wishlist
              : undefined,
          });
        });
        return page;
      }

      beforeEach(() => {
        gameShelfMock.watchList.mockReturnValue(of([{ ...game, platformIgdbId: 6 }, game]));
      });

      it("opens a library game here, in its own list's detail", async () => {
        const page = createWithLists();

        await page.onEntryClick(entry({ inCollection: true }), libraryWith('collection'));

        expect(gameShelfMock.watchList).toHaveBeenCalledWith('collection');
        expect([...page.libraryDetailListTypes]).toEqual(['collection']);
        expect(lists.collection.openGameDetail).toHaveBeenCalledWith(game);
        expect(routerMock.navigate).not.toHaveBeenCalled();
        expect(page.detailEntry).toBeNull();
      });

      it('renders each list once, and opens wishlist games in the wishlist', async () => {
        const page = createWithLists();

        await page.onEntryClick(entry({ inWishlist: true }), libraryWith('wishlist'));
        await page.onEntryClick(entry({ inWishlist: true }), libraryWith('wishlist'));

        expect(changeDetectorMock.detectChanges).toHaveBeenCalledTimes(1);
        expect(lists.wishlist.openGameDetail).toHaveBeenCalledTimes(2);
        expect(lists.collection.openGameDetail).not.toHaveBeenCalled();
      });

      it("opens a metadata link from a library game's detail in its list, filtered", () => {
        const page = create();

        page.openFilteredList('wishlist', { kind: 'genre', value: 'Tactical' });

        expect(changeDetectorMock.detectChanges).toHaveBeenCalled();
        expect(routerMock.navigate).toHaveBeenCalledWith(['/tabs', 'wishlist'], {
          queryParams: { filterKind: 'genre', filterValue: 'Tactical' },
        });
      });

      it('makes a quick second tap wait for a new list too', async () => {
        const page = createWithLists();
        const library = libraryWith('collection');

        const first = page.onEntryClick(entry({ inCollection: true }), library);
        const second = page.onEntryClick(entry({ inCollection: true }), library);
        await Promise.resolve();
        await Promise.resolve();
        expect(lists.collection.openGameDetail).not.toHaveBeenCalled();

        await Promise.all([first, second]);
        expect(changeDetectorMock.detectChanges).toHaveBeenCalledTimes(1);
        expect(lists.collection.openGameDetail).toHaveBeenCalledTimes(2);
      });

      it('logs a library that fails to load and opens nothing', async () => {
        gameShelfMock.watchList.mockReturnValue(throwError(() => new Error('db')));
        const page = createWithLists();

        await page.onEntryClick(entry({ inCollection: true }), libraryWith('collection'));

        expect(lists.collection.openGameDetail).not.toHaveBeenCalled();
        expect(debugLogMock.error).toHaveBeenCalledWith(
          'series.library_detail.load_failed',
          expect.objectContaining({ listType: 'collection', igdbGameId: '1' })
        );
      });

      it('opens nothing for a library entry that is gone', async () => {
        gameShelfMock.watchList.mockReturnValue(of([]));
        const page = createWithLists();

        await page.onEntryClick(entry({ inCollection: true }), libraryWith('collection'));

        expect(page.libraryDetailListTypes.size).toBe(0);
        expect(lists.collection.openGameDetail).not.toHaveBeenCalled();
        expect(debugLogMock.trace).toHaveBeenCalledWith('series.library_detail.not_found', {
          listType: 'collection',
          igdbGameId: '1',
          platformIgdbId: 18,
        });
      });
    });

    it("opens IGDB's details for a game outside the library", async () => {
      const page = create();
      const game = entry({ igdbGameId: '7', title: 'Metal Gear 2' });

      await page.onEntryClick(game, EMPTY_LIBRARY);
      expect(routerMock.navigate).not.toHaveBeenCalled();
      expect(page.detailEntry).toBe(game);

      page.closeGameDetail();
      expect(page.detailEntry).toBeNull();
    });

    it('sets the library status on every entry of a library game', async () => {
      const page = create();
      const identities = [
        { igdbGameId: '1', platformIgdbId: 18 },
        { igdbGameId: '1', platformIgdbId: 6 },
      ];
      const library: SeriesLibrarySnapshot = {
        ...EMPTY_LIBRARY,
        identities: new Map([['1', identities]]),
      };

      await page.openStatusPicker(entry({ status: 'playing', statusSource: 'library' }), library);
      expect(sheetOptions.buttons[0]?.text).toBe('Playing ✓');
      sheetOptions.buttons[2]?.handler?.();
      expect(gameShelfMock.setGameStatusForGames).toHaveBeenCalledWith(identities, 'completed');
      sheetOptions.buttons.find((button) => button.text === 'Clear Status')?.handler?.();
      expect(gameShelfMock.setGameStatusForGames).toHaveBeenLastCalledWith(identities, null);
      // A status the timeline still kept for the game goes, or it would show again.
      await Promise.resolve();
      expect(seriesServiceMock.setTimelineStatus).toHaveBeenCalledWith('1', null);
      expect(seriesServiceMock.setTimelineStatus).not.toHaveBeenCalledWith('1', 'completed');
    });

    it('logs a library status that fails to save', async () => {
      const page = create();
      gameShelfMock.setGameStatusForGames.mockRejectedValueOnce(new Error('gone'));
      const library: SeriesLibrarySnapshot = {
        ...EMPTY_LIBRARY,
        identities: new Map([['1', [{ igdbGameId: '1', platformIgdbId: 18 }]]]),
      };

      await page.openStatusPicker(entry(), library);
      sheetOptions.buttons[0]?.handler?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(debugLogMock.error).toHaveBeenCalledWith('series.status.set_failed', {
        igdbGameId: '1',
        error: expect.any(Error) as unknown,
      });
      expect(toastControllerMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Unable to update game status.', color: 'danger' })
      );
      expect(seriesServiceMock.setTimelineStatus).not.toHaveBeenCalled();
    });

    it('sets and clears the timeline status of a game outside the library', async () => {
      const page = create();

      await page.openStatusPicker(entry(), EMPTY_LIBRARY);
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

      await page.openStatusPicker(
        entry({ status: 'completed', statusSource: 'timeline' }),
        EMPTY_LIBRARY
      );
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

    it('opens in edit mode from the query param, and toggles edit mode', () => {
      expect(create().editing).toBe(false);
      queryParams = { edit: '1' };
      const page = create();
      expect(page.editing).toBe(true);

      page.openActions(new Event('click'));
      page.setEditing(false);
      expect(page.editing).toBe(false);
      expect(page.isActionsPopoverOpen).toBe(false);
      // Done drops ?edit=1 so a reload shows the timeline.
      expect(routerMock.navigate.mock.calls[0]?.[0]).toEqual([]);
      expect(routerMock.navigate.mock.calls[0]?.[1]).toMatchObject({
        queryParams: { edit: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });

      queryParams = {};
      page.setEditing(true);
      page.setEditing(false);
      expect(routerMock.navigate).toHaveBeenCalledTimes(1);

      page.openAddGame();
      expect(page.isAddGameOpen).toBe(true);
      page.closeAddGame();
      expect(page.isAddGameOpen).toBe(false);
    });

    it('keeps a per-game override only where it differs from the list rules', () => {
      const page = create();
      const ready = overview({});

      // A shown main game is hidden by an override; showing it again drops the override.
      page.toggleVisibility(ready, entry());
      expect(seriesServiceMock.setGameVisibility).toHaveBeenLastCalledWith('igdb:44', '1', 'hide');
      page.toggleVisibility(ready, entry({ visible: false, hiddenBy: 'user' }));
      expect(seriesServiceMock.setGameVisibility).toHaveBeenLastCalledWith('igdb:44', '1', null);

      // A remake the rules hide needs an override to show, and loses it when hidden again.
      const remake = entry({ igdbGameId: '2', category: 'remake', gameType: 'remake' });
      page.toggleVisibility(ready, { ...remake, visible: false, hiddenBy: 'rules' });
      expect(seriesServiceMock.setGameVisibility).toHaveBeenLastCalledWith('igdb:44', '2', 'show');
      page.toggleVisibility(ready, remake);
      expect(seriesServiceMock.setGameVisibility).toHaveBeenLastCalledWith('igdb:44', '2', null);

      page.removeAddedGame(ready, entry({ added: true }));
      expect(seriesServiceMock.removeAddedGame).toHaveBeenCalledWith('igdb:44', '1');

      page.onShowRemakesChange(ready, true);
      page.onShowRemastersChange(ready, false);
      page.onShowMobileGamesChange(ready, true);
      expect(seriesServiceMock.updateListSettings).toHaveBeenCalledWith('igdb:44', {
        showMobileGames: true,
      });
      expect(seriesServiceMock.updateListSettings).toHaveBeenCalledWith('igdb:44', {
        showRemakes: true,
      });
      expect(seriesServiceMock.updateListSettings).toHaveBeenCalledWith('igdb:44', {
        showRemasters: false,
      });
      const withRemake = overview({ entries: [entry(), remake] });
      expect(page.getEntryIds(withRemake)).toEqual(new Set(['1', '2']));
      // The same timeline gives the same set, so the modal's input is stable.
      expect(page.getEntryIds(withRemake)).toBe(page.getEntryIds(withRemake));
      expect(page.getEntryIds(overview(null))).toEqual(new Set());
    });

    it('saves the whole timeline order on reorder, and resets to release order', () => {
      const page = create();
      const ready = overview({
        entries: [entry(), entry({ igdbGameId: '2', visible: false }), entry({ igdbGameId: '3' })],
      });
      const complete = vi.fn();

      page.onReorder(
        ready,
        new CustomEvent('ionItemReorder', { detail: { from: 2, to: 0, complete } })
      );
      expect(seriesServiceMock.setManualOrder).toHaveBeenCalledWith('igdb:44', ['3', '1', '2']);
      expect(complete).toHaveBeenCalledTimes(1);

      page.onReorder(
        ready,
        new CustomEvent('ionItemReorder', { detail: { from: 1, to: 1, complete } })
      );
      page.onReorder(
        ready,
        new CustomEvent('ionItemReorder', { detail: { from: 0, to: 9, complete } })
      );
      expect(seriesServiceMock.setManualOrder).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(3);

      page.resetOrder(ready);
      expect(seriesServiceMock.setManualOrder).toHaveBeenLastCalledWith('igdb:44', null);
    });

    it('filters edit mode to library games, and reorders them within the whole timeline', () => {
      const page = create();
      const owned = { inCollection: true };
      const ready = overview({
        entries: [
          entry({ igdbGameId: '1', ...owned }),
          entry({ igdbGameId: '2' }),
          entry({ igdbGameId: '3', inWishlist: true }),
          entry({ igdbGameId: '4' }),
          entry({ igdbGameId: '5', ...owned }),
        ],
      });
      const complete = vi.fn();
      const reorder = (from: number, to: number): void => {
        page.onReorder(
          ready,
          new CustomEvent('ionItemReorder', { detail: { from, to, complete } })
        );
      };

      expect(page.getEditEntries(ready)).toHaveLength(5);
      page.onEditFilterChange('library');
      expect(page.getEditEntries(ready).map((shown) => shown.igdbGameId)).toEqual(['1', '3', '5']);

      // Down: 1 goes right after 3, the shown game now above it; unowned 2 and 4 stay put.
      reorder(0, 1);
      expect(seriesServiceMock.setManualOrder).toHaveBeenLastCalledWith('igdb:44', [
        '2',
        '3',
        '1',
        '4',
        '5',
      ]);
      // To the top: 5 goes right before 1, the first shown game.
      reorder(2, 0);
      expect(seriesServiceMock.setManualOrder).toHaveBeenLastCalledWith('igdb:44', [
        '5',
        '1',
        '2',
        '3',
        '4',
      ]);
      // Up but not to the top: 5 goes right after 1.
      reorder(2, 1);
      expect(seriesServiceMock.setManualOrder).toHaveBeenLastCalledWith('igdb:44', [
        '1',
        '5',
        '2',
        '3',
        '4',
      ]);
      // Indexes past the shown games are ignored.
      reorder(0, 3);
      expect(seriesServiceMock.setManualOrder).toHaveBeenCalledTimes(3);
      expect(complete).toHaveBeenCalledTimes(4);

      // Leaving edit mode drops the filter.
      page.setEditing(false);
      expect(page.editLibraryOnly).toBe(false);
      page.onEditFilterChange('library');
      page.onEditFilterChange('all');
      expect(page.getEditEntries(overview(null))).toEqual([]);
      expect(page.getEditEntries(ready)).toHaveLength(5);
    });

    it('renames an IGDB series, or goes back to the IGDB name', async () => {
      const page = create();
      page.openActions(new Event('click'));
      await page.openRename(overview({}, { list: { ...LIST, customName: 'MG' }, name: 'MG' }));
      expect(page.isActionsPopoverOpen).toBe(false);
      expect(alertOptions.header).toBe('Rename Series');
      expect(alertOptions.message).toBe('IGDB name: Metal Gear');
      expect(alertOptions.inputs?.[0]).toMatchObject({ value: 'MG', placeholder: 'Metal Gear' });
      expect(alertOptions.buttons.map((button) => button.text)).toEqual([
        'Cancel',
        'Use IGDB Name',
        'Save',
      ]);

      alertOptions.buttons[1]?.handler?.();
      expect(seriesServiceMock.renameList).toHaveBeenLastCalledWith('igdb:44', null);
      alertOptions.buttons[2]?.handler?.({ name: 'Metal Gear Saga' });
      expect(seriesServiceMock.renameList).toHaveBeenLastCalledWith('igdb:44', 'Metal Gear Saga');
      alertOptions.buttons[2]?.handler?.(undefined);
      expect(seriesServiceMock.renameList).toHaveBeenLastCalledWith('igdb:44', null);

      // Without a custom name there is nothing to go back from.
      await page.openRename(overview({}));
      expect(alertOptions.buttons.map((button) => button.text)).toEqual(['Cancel', 'Save']);
    });

    it('renames and deletes custom lists in their own words', async () => {
      const page = create();
      const custom = overview(
        {},
        {
          list: {
            ...LIST,
            id: 'custom:x',
            igdbCollectionId: null,
            igdbName: '',
            customName: 'Mine',
          },
          name: 'Mine',
        }
      );
      expect(page.isCustomList(custom)).toBe(true);
      expect(page.isCustomList(overview({}))).toBe(false);

      await page.openRename(custom);
      expect(alertOptions.header).toBe('Rename List');
      expect(alertOptions.message).toBeUndefined();
      expect(alertOptions.buttons.map((button) => button.text)).toEqual(['Cancel', 'Save']);

      await page.confirmStopTracking(custom);
      expect(alertOptions.header).toBe('Delete list?');
      const destructive = alertOptions.buttons.find((button) => button.role === 'destructive');
      expect(destructive?.text).toBe('Delete List');
      destructive?.handler?.();
      expect(seriesServiceMock.deleteList).toHaveBeenCalledWith('custom:x');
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

    it('debounces searches, shows loading once a search starts, and ignores short queries', () => {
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
      expect(picker.search).toEqual({ kind: 'idle' });
      vi.advanceTimersByTime(300);
      expect(picker.search).toEqual({ kind: 'loading' });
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

    it('keeps the results when the same search is retyped', () => {
      vi.useFakeTimers();
      dataMock.loadSuggestions.mockResolvedValue([]);
      dataMock.searchSeries.mockReturnValue(
        of([{ igdbCollectionId: 7, name: 'Zelda', gameCount: 40 }])
      );
      const picker = create();
      picker.ngOnInit();

      picker.onQueryChange('zelda');
      vi.advanceTimersByTime(300);
      picker.onQueryChange('zeld');
      picker.onQueryChange('zelda ');
      vi.advanceTimersByTime(300);

      expect(dataMock.searchSeries).toHaveBeenCalledTimes(1);
      expect(picker.search).toEqual({
        kind: 'results',
        items: [{ igdbCollectionId: 7, name: 'Zelda', gameCount: 40 }],
      });
    });

    it('creates a custom list from a name, and keeps asking while it is blank', async () => {
      const picker = create();
      const created = vi.fn();
      picker.created.subscribe(created);

      await picker.createCustomList();
      expect(alertOptions.header).toBe('Create Custom List');
      const create_ = alertOptions.buttons.find((button) => button.text === 'Create');

      seriesServiceMock.createCustomList.mockReturnValueOnce(null);
      expect(create_?.handler?.({ name: '  ' })).toBe(false);
      expect(created).not.toHaveBeenCalled();

      seriesServiceMock.createCustomList.mockReturnValueOnce({ id: 'custom:new' });
      expect(create_?.handler?.({ name: 'Favorites' })).toBe(true);
      expect(seriesServiceMock.createCustomList).toHaveBeenLastCalledWith('Favorites');
      expect(created).toHaveBeenCalledWith('custom:new');

      seriesServiceMock.createCustomList.mockReturnValueOnce(null);
      create_?.handler?.(undefined);
      expect(seriesServiceMock.createCustomList).toHaveBeenLastCalledWith('');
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

      // The same query can be retried after an error.
      dataMock.searchSeries.mockReturnValue(of([]));
      picker.onQueryChange('zelda ');
      vi.advanceTimersByTime(300);
      expect(dataMock.searchSeries).toHaveBeenCalledTimes(2);
      expect(picker.search).toEqual({ kind: 'results', items: [] });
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

  describe('SeriesAddGameComponent', () => {
    function create(): SeriesAddGameComponent {
      const component = TestBed.runInInjectionContext(() => new SeriesAddGameComponent());
      component.listId = 'custom:x';
      return component;
    }

    afterEach(() => {
      localStorage.removeItem(SERIES_ADD_GAME_SOURCE_STORAGE_KEY);
    });

    function libraryGame(overrides: Partial<GameEntry> = {}): GameEntry {
      return {
        igdbGameId: '500',
        title: 'Metal Gear Solid 3',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mgs3.jpg',
        coverSource: 'igdb',
        gameType: 'main_game',
        platform: 'PlayStation 2',
        platformIgdbId: 8,
        releaseDate: '2004-11-17T00:00:00.000Z',
        releaseYear: 2004,
        listType: 'collection',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        ...overrides,
      };
    }

    function game(overrides: Partial<GameCatalogResult> = {}): GameCatalogResult {
      return {
        igdbGameId: '500',
        title: 'Metal Gear Solid 3',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mgs3.jpg',
        coverSource: 'igdb',
        platforms: ['PlayStation 2'],
        platformOptions: [{ id: 8, name: 'PlayStation 2' }],
        platform: null,
        releaseDate: '2004-11-17T00:00:00.000Z',
        releaseYear: 2004,
        gameType: 'main_game',
        ...overrides,
      };
    }

    it('debounces game searches and shows results, errors and idle', () => {
      vi.useFakeTimers();
      const results = new Subject<GameCatalogResult[]>();
      dataMock.searchGames.mockReturnValueOnce(results);
      dataMock.searchGames.mockReturnValueOnce(throwError(() => new Error('down')));
      const component = create();
      component.ngOnInit();

      component.onQueryChange('mgs');
      vi.advanceTimersByTime(300);
      expect(component.search).toEqual({ kind: 'loading' });
      results.next([game()]);
      expect(component.search).toEqual({ kind: 'results', items: [game()], hiddenCount: 0 });

      component.onQueryChange('mgs4');
      vi.advanceTimersByTime(300);
      expect(component.search).toEqual({ kind: 'error' });

      // Retrying the same query after an error searches again.
      dataMock.searchGames.mockReturnValueOnce(of([]));
      component.onQueryChange('mgs4 ');
      vi.advanceTimersByTime(300);
      expect(component.search).toEqual({ kind: 'results', items: [], hiddenCount: 0 });

      component.onQueryChange(null);
      vi.advanceTimersByTime(300);
      expect(component.search).toEqual({ kind: 'idle' });
      expect(dataMock.searchGames).toHaveBeenCalledTimes(3);
    });

    it('adds games not already in the list, with their platforms', () => {
      const component = create();
      component.existingGameIds = new Set(['1']);

      expect(component.isInList(game({ igdbGameId: '1' }))).toBe(true);
      component.add(game({ igdbGameId: '1' }));
      expect(seriesServiceMock.addGame).not.toHaveBeenCalled();

      component.add(game());
      expect(seriesServiceMock.addGame).toHaveBeenCalledWith('custom:x', '500', {
        title: 'Metal Gear Solid 3',
        coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mgs3.jpg',
        releaseDate: '2004-11-17T00:00:00.000Z',
        gameType: 'main_game',
        platforms: [{ igdbId: 8, name: 'PlayStation 2' }],
      });
    });

    it('labels results and falls back for missing covers, years and platform ids', () => {
      const component = create();
      expect(component.getDetailLabel(game())).toBe('2004');
      expect(component.getDetailLabel(game({ releaseYear: null, gameType: 'remaster' }))).toBe(
        'TBA · Remaster'
      );
      expect(component.getCoverUrl(game())).toContain('mgs3.jpg');
      expect(component.getCoverUrl(game({ coverUrl: null }))).toBe('assets/icon/placeholder.png');
      expect(
        buildSeriesGameSnapshot(game({ platformOptions: undefined, gameType: undefined }))
      ).toMatchObject({ gameType: null, platforms: [{ igdbId: null, name: 'PlayStation 2' }] });
    });

    it('searches the library instead of IGDB, and remembers the choice', () => {
      vi.useFakeTimers();
      const library = new Subject<GameEntry[]>();
      dataMock.libraryGames$ = library;
      const component = create();
      component.existingGameIds = new Set(['600']);
      component.ngOnInit();
      expect(component.source).toBe('igdb');

      component.onQueryChange('gear');
      component.onSourceChange('library');
      expect(localStorage.getItem(SERIES_ADD_GAME_SOURCE_STORAGE_KEY)).toBe('library');
      library.next([
        libraryGame(),
        libraryGame({ platform: 'PlayStation 3', platformIgdbId: 9, listType: 'wishlist' }),
        libraryGame({ igdbGameId: '600', title: 'Metal Gear Solid 4' }),
        libraryGame({ igdbGameId: '700', title: 'Snake Eater', customTitle: 'Gear Solid' }),
        libraryGame({ igdbGameId: '800', title: 'Zone of the Enders' }),
      ]);

      // No debounce, one row per game with every owned platform, games in the list left out.
      expect(component.search).toMatchObject({ kind: 'results', hiddenCount: 0 });
      const items = component.search.kind === 'results' ? component.search.items : [];
      expect(items.map((item) => item.igdbGameId)).toEqual(['500', '700']);
      expect(items[0].platformOptions).toEqual([
        { id: 8, name: 'PlayStation 2' },
        { id: 9, name: 'PlayStation 3' },
      ]);
      expect(dataMock.searchGames).not.toHaveBeenCalled();

      // A game added meanwhile stays, marked "In list", through later searches.
      component.existingGameIds = new Set(['600', '500']);
      component.onQueryChange('gea');
      expect(component.search.kind === 'results' && component.search.items[0]).toMatchObject({
        igdbGameId: '500',
      });
      expect(component.isInList(game())).toBe(true);

      // An empty query lists the whole library.
      component.onQueryChange('');
      expect(component.search.kind === 'results' && component.search.items).toHaveLength(3);
      expect(component.getEmptyResultsLabel()).toBe('No collection or wishlist games left to add.');
      component.onQueryChange('zzz');
      expect(component.getEmptyResultsLabel()).toBe(
        'No collection or wishlist games match that search.'
      );

      // A new modal opens on the source picked last; switching back searches IGDB again.
      const reopened = create();
      expect(reopened.source).toBe('library');
      dataMock.searchGames.mockReturnValueOnce(of([game()]));
      component.onSourceChange('library');
      component.onSourceChange('nope');
      component.onSourceChange('igdb');
      expect(component.search).toEqual({ kind: 'idle' });
      vi.advanceTimersByTime(300);
      expect(dataMock.searchGames).toHaveBeenCalledWith('zzz');
      expect(component.search).toEqual({ kind: 'results', items: [game()], hiddenCount: 0 });
      expect(component.getEmptyResultsLabel()).toBe('No games match that search.');
      dataMock.libraryGames$ = of([]);
    });

    it('marks games in the collection or wishlist, and only those', () => {
      const component = create();
      component.library = {
        index: new Map([
          ['500', { statuses: [], inCollection: true, hasCopy: true, inWishlist: true }],
          ['501', { statuses: [], inCollection: false, hasCopy: false, inWishlist: true }],
          ['503', { statuses: [], inCollection: true, hasCopy: false, inWishlist: false }],
        ]),
        targets: new Map(),
        identities: new Map(),
      };

      expect(component.getDetailLabel(game())).toBe('2004 · Owned');
      expect(component.getDetailLabel(game({ igdbGameId: '503' }))).toBe('2004 · No known copy');
      expect(component.getDetailLabel(game({ igdbGameId: '501', gameType: 'remake' }))).toBe(
        '2004 · Remake · In wishlist'
      );
      expect(component.getDetailLabel(game({ igdbGameId: '502' }))).toBe('2004');
    });

    it('shows the library cover for games the user owns, through the image proxy', () => {
      const component = create();
      const libraryCover = 'https://cdn.thegamesdb.net/images/original/boxart/front/500-1.jpg';
      component.library = {
        index: new Map(),
        identities: new Map(),
        targets: new Map([
          [
            '500',
            {
              listType: 'wishlist',
              platformIgdbId: 8,
              coverUrl: libraryCover,
              platforms: [{ igdbId: 8, name: 'PlayStation 2' }],
            },
          ],
        ]),
      };

      const coverUrl = component.getCoverUrl(game());
      expect(coverUrl).toContain('/v1/images/proxy?url=');
      expect(decodeURIComponent(coverUrl)).toContain('/images/small/boxart/front/500-1.jpg');
      expect(component.getCoverUrl(game({ igdbGameId: '501' }))).toContain('mgs3.jpg');
      // The list keeps IGDB's cover; the timeline resolves the library cover when it shows it.
      component.add(game());
      expect(seriesServiceMock.addGame).toHaveBeenCalledWith(
        'custom:x',
        '500',
        expect.objectContaining({
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/mgs3.jpg',
        })
      );
    });
  });

  describe('SeriesProgressComponent', () => {
    it('rounds the percentage and guards empty or overfull series', () => {
      const progress = new SeriesProgressComponent();
      progress.finished = 1;
      progress.total = 3;
      expect(progress.percent).toBe(33);

      progress.total = 0;
      expect(progress.value).toBe(0);
      expect(progress.percent).toBe(0);

      progress.finished = 5;
      progress.total = 4;
      expect(progress.percent).toBe(100);
    });
  });
});
