import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, NavigationStart, Router, convertToParamMap } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const Dummy = () => null;
  const AlertControllerToken = function AlertController() {
    return undefined;
  };
  const MenuControllerToken = function MenuController() {
    return undefined;
  };
  const ToastControllerToken = function ToastController() {
    return undefined;
  };

  return {
    AlertController: AlertControllerToken,
    MenuController: MenuControllerToken,
    ToastController: ToastControllerToken,
    IonHeader: Dummy,
    IonToolbar: Dummy,
    IonButtons: Dummy,
    IonButton: Dummy,
    IonIcon: Dummy,
    IonTitle: Dummy,
    IonSearchbar: Dummy,
    IonContent: Dummy,
    IonPopover: Dummy,
    IonList: Dummy,
    IonItem: Dummy,
    IonModal: Dummy,
    IonBadge: Dummy,
    IonSpinner: Dummy,
    IonFab: Dummy,
    IonFabButton: Dummy,
    IonFabList: Dummy,
    IonSplitPane: Dummy,
    IonText: Dummy,
  };
});
vi.mock('../features/game-list/game-list.component', () => ({
  GameListComponent: () => null,
}));
vi.mock('../features/game-search/game-search.component', () => ({
  GameSearchComponent: () => null,
}));
vi.mock('../features/game-filters-menu/game-filters-menu.component', () => ({
  GameFiltersMenuComponent: () => null,
}));
vi.mock('../features/game-detail/game-detail-content.component', () => ({
  GameDetailContentComponent: () => null,
}));
vi.mock('../features/game-detail/detail-videos-modal.component', () => ({
  DetailVideosModalComponent: () => null,
}));
vi.mock('../features/game-detail/detail-websites-modal.component', () => ({
  DetailWebsitesModalComponent: () => null,
}));

import { ListPageComponent } from './list-page.component';
import { IgdbProxyService } from '../core/api/igdb-proxy.service';
import { SyncBootstrapProgressService } from '../core/services/sync-bootstrap-progress.service';
import { SyncEventsService } from '../core/services/sync-events.service';
import { DebugLogService } from '../core/services/debug-log.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import { LayoutModeService } from '../core/services/layout-mode.service';
import { AddToLibraryWorkflowService } from '../features/game-search/add-to-library-workflow.service';
import { DEFAULT_GAME_LIST_FILTERS, type GameCatalogResult } from '../core/models/game.models';
import { AlertController, MenuController, ToastController } from '@ionic/angular';
import { serializeListPagePreferences } from './list-page-preferences';
import { ViewsContextService } from '../views/views-context.service';

describe('ListPageComponent', () => {
  const gameShelfServiceMock = {
    findGameByIdentity: vi.fn(),
    getView: vi.fn(),
    listViews: vi.fn(),
    watchList: vi.fn(),
  };
  const igdbProxyServiceMock = {
    getGameById: vi.fn(),
  };
  const layoutModeServiceMock = {
    mode$: of<'mobile' | 'desktop'>('mobile'),
  };
  const routerMock = {
    navigate: vi.fn().mockResolvedValue(true),
    navigateByUrl: vi.fn().mockResolvedValue(true),
    events: new Subject<unknown>(),
    url: '/tabs/collection',
  };
  const routeMock = {
    snapshot: { data: { listType: 'collection' } },
    queryParamMap: of(convertToParamMap({})),
  };
  const addToLibraryWorkflowMock = {
    addToLibrary: vi.fn(),
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    gameShelfServiceMock.findGameByIdentity.mockResolvedValue(null);
    gameShelfServiceMock.getView.mockResolvedValue(null);
    gameShelfServiceMock.listViews.mockResolvedValue([]);
    gameShelfServiceMock.watchList.mockReturnValue(of([]));
    igdbProxyServiceMock.getGameById.mockReturnValue(of(null));
    addToLibraryWorkflowMock.addToLibrary.mockResolvedValue({ status: 'added' });

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: GameShelfService, useValue: gameShelfServiceMock },
        { provide: IgdbProxyService, useValue: igdbProxyServiceMock },
        { provide: LayoutModeService, useValue: layoutModeServiceMock },
        { provide: Router, useValue: routerMock },
        { provide: ActivatedRoute, useValue: routeMock },
        { provide: AddToLibraryWorkflowService, useValue: addToLibraryWorkflowMock },
        { provide: AlertController, useValue: { create: vi.fn() } },
        { provide: MenuController, useValue: { open: vi.fn() } },
        { provide: ToastController, useValue: { create: vi.fn() } },
      ],
    });
  });

  function createComponent(): ListPageComponent {
    return TestBed.runInInjectionContext(() => new ListPageComponent());
  }

  function makeResult(overrides: Partial<GameCatalogResult> = {}): GameCatalogResult {
    return {
      igdbGameId: '100',
      title: 'Metroid Prime',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['GameCube'],
      platformOptions: [{ id: 21, name: 'GameCube' }],
      platform: 'GameCube',
      platformIgdbId: 21,
      releaseDate: '2002-11-17T00:00:00.000Z',
      releaseYear: 2002,
      ...overrides,
    };
  }

  async function flushAsync(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('dismisses initial list loading when sync reports library changes', () => {
    const syncEvents = TestBed.inject(SyncEventsService);
    const component = createComponent();

    expect(component.showInitialListLoading).toBe(true);

    syncEvents.emitChanged();

    expect(component.showInitialListLoading).toBe(false);
    expect(component.isInitialListLoading).toBe(false);
  });

  it('dismisses initial list loading when game list reports displayed games', async () => {
    const component = createComponent();

    expect(component.showInitialListLoading).toBe(true);

    component.onDisplayedGamesChange([]);
    await Promise.resolve();

    expect(component.showInitialListLoading).toBe(false);
    expect(component.displayedGames).toEqual([]);
  });

  it('hides initial list loading while bootstrap progress is active', () => {
    const bootstrap = TestBed.inject(SyncBootstrapProgressService);
    bootstrap.start();

    const component = createComponent();

    expect(component.isInitialListLoading).toBe(true);
    expect(component.showInitialListLoading).toBe(false);
  });

  it('dismisses initial list loading when initial load progress finishes', () => {
    const bootstrap = TestBed.inject(SyncBootstrapProgressService);
    const syncEvents = TestBed.inject(SyncEventsService);
    const component = createComponent();

    expect(component.showInitialListLoading).toBe(true);

    bootstrap.start();
    expect(component.showInitialListLoading).toBe(false);

    bootstrap.finish();
    syncEvents.emitChanged();

    expect(component.showInitialListLoading).toBe(false);
    expect(component.isInitialListLoading).toBe(false);
  });

  it('dismisses initial list loading when bootstrap finishes without a sync event (disarm path)', async () => {
    const bootstrap = TestBed.inject(SyncBootstrapProgressService);
    const component = createComponent();

    bootstrap.start();
    await flushAsync();
    expect(component.showInitialListLoading).toBe(false);

    bootstrap.finish();
    await flushAsync();

    expect(component.showInitialListLoading).toBe(false);
    expect(component.isInitialListLoading).toBe(false);
  });

  it('clears loading immediately when detail hydration fails before identity lookup resolves', async () => {
    const component = createComponent();
    const result = makeResult();
    let resolveExistingEntry: (value: { id: number } | null) => void = () => undefined;
    const existingEntryPromise = new Promise<{ id: number } | null>((resolve) => {
      resolveExistingEntry = resolve;
    });

    gameShelfServiceMock.findGameByIdentity.mockReturnValueOnce(existingEntryPromise);
    igdbProxyServiceMock.getGameById.mockReturnValueOnce(throwError(() => new Error('boom')));

    await component.openAddGameDetail(result);

    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.addGameDetailErrorMessage).toBe('boom');
    expect(component.isAddGameDetailInLibrary).toBe(false);

    resolveExistingEntry({ id: 42 });
    await flushAsync();

    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.isAddGameDetailInLibrary).toBe(true);
  });

  it('loads add-game detail data and tracks library state on success', async () => {
    const component = createComponent();
    const result = makeResult();
    const hydratedCatalog = makeResult({
      platform: null,
      platformIgdbId: null,
      platformOptions: [
        { id: 21, name: 'GameCube' },
        { id: 167, name: 'Nintendo Wii U' },
      ],
    });

    gameShelfServiceMock.findGameByIdentity.mockResolvedValueOnce({ id: 7 });
    igdbProxyServiceMock.getGameById.mockReturnValueOnce(of(hydratedCatalog));

    await component.openAddGameDetail(result);

    expect(gameShelfServiceMock.findGameByIdentity).toHaveBeenCalledWith('100', 21);
    expect(igdbProxyServiceMock.getGameById).toHaveBeenCalledWith('100');
    expect(component.isAddGameDetailModalOpen).toBe(true);
    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.addGameDetailErrorMessage).toBe('');
    // Owned on GameCube only: Add stays available for the Wii U.
    expect(gameShelfServiceMock.findGameByIdentity).toHaveBeenCalledWith('100', 167);
    expect(component.isAddGameDetailInLibrary).toBe(false);
    expect(component.selectedAddGameDetail).toEqual({
      ...hydratedCatalog,
      platform: 'GameCube',
      platformIgdbId: 21,
    });
  });

  it('marks add-game detail as in library only when every platform is owned', async () => {
    const component = createComponent();
    const hydratedCatalog = makeResult({
      platformOptions: [
        { id: 21, name: 'GameCube' },
        { id: 167, name: 'Nintendo Wii U' },
      ],
    });

    gameShelfServiceMock.findGameByIdentity.mockResolvedValue({ id: 7 });
    igdbProxyServiceMock.getGameById.mockReturnValueOnce(of(hydratedCatalog));

    await component.openAddGameDetail(makeResult());

    expect(component.isAddGameDetailInLibrary).toBe(true);
  });

  it('keeps add-game detail addable when the hydrate fails and other platforms are unowned', async () => {
    const component = createComponent();
    const result = makeResult({
      platformOptions: [
        { id: 21, name: 'GameCube' },
        { id: 167, name: 'Nintendo Wii U' },
      ],
    });

    gameShelfServiceMock.findGameByIdentity.mockImplementation((_id: string, platformId: number) =>
      Promise.resolve(platformId === 21 ? { id: 7 } : undefined)
    );
    igdbProxyServiceMock.getGameById.mockReturnValueOnce(throwError(() => new Error('boom')));

    await component.openAddGameDetail(result);
    await flushAsync();

    expect(component.addGameDetailErrorMessage).toBe('boom');
    expect(component.isAddGameDetailInLibrary).toBe(false);
  });

  it('reports missing platform selection before requesting hydrated detail data', async () => {
    const component = createComponent();
    const result = makeResult({ platformIgdbId: null, platform: null });

    await component.openAddGameDetail(result);

    expect(gameShelfServiceMock.findGameByIdentity).not.toHaveBeenCalled();
    expect(igdbProxyServiceMock.getGameById).not.toHaveBeenCalled();
    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.addGameDetailErrorMessage).toBe('Platform selection is required.');
    expect(component.isAddGameDetailModalOpen).toBe(true);
  });

  it('ignores stale add-game detail responses after the modal closes', async () => {
    const component = createComponent();
    const result = makeResult();
    let resolveExistingEntry: (value: { id: number } | null) => void = () => undefined;
    let emitHydratedCatalog: ((value: GameCatalogResult | null) => void) | null = null;

    gameShelfServiceMock.findGameByIdentity.mockReturnValueOnce(
      new Promise<{ id: number } | null>((resolve) => {
        resolveExistingEntry = resolve;
      })
    );
    igdbProxyServiceMock.getGameById.mockReturnValueOnce(
      new Observable<GameCatalogResult | null>((subscriber) => {
        emitHydratedCatalog = (value) => {
          subscriber.next(value);
          subscriber.complete();
        };
      })
    );

    const pendingRequest = component.openAddGameDetail(result);
    component.closeAddGameDetailModal();
    resolveExistingEntry({ id: 42 });
    emitHydratedCatalog?.(makeResult({ title: 'Hydrated Title' }));
    await pendingRequest;

    expect(component.isAddGameDetailModalOpen).toBe(false);
    expect(component.selectedAddGameDetail).toBeNull();
    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.isAddGameDetailInLibrary).toBe(false);
  });

  it('adds the selected detail result to the library and closes the detail modal when added', async () => {
    const component = createComponent();
    const selectedDetail = makeResult();
    component.selectedAddGameDetail = selectedDetail;
    component.isAddGameDetailModalOpen = true;

    await component.addSelectedAddGameDetailToLibrary();

    expect(addToLibraryWorkflowMock.addToLibrary).toHaveBeenCalledWith(
      selectedDetail,
      'collection'
    );
    expect(component.isAddGameDetailModalOpen).toBe(false);
    expect(component.selectedAddGameDetail).toBeNull();
    expect(component.isAddGameDetailInLibrary).toBe(false);
    expect(component.isAddGameDetailAddLoading).toBe(false);
  });

  it('keeps the detail modal open when add-to-library resolves as duplicate', async () => {
    const component = createComponent();
    const selectedDetail = makeResult();
    component.selectedAddGameDetail = selectedDetail;
    component.isAddGameDetailModalOpen = true;
    addToLibraryWorkflowMock.addToLibrary.mockResolvedValueOnce({ status: 'duplicate' });

    await component.addSelectedAddGameDetailToLibrary();

    expect(component.isAddGameDetailModalOpen).toBe(true);
    expect(component.selectedAddGameDetail).toBe(selectedDetail);
    expect(component.isAddGameDetailInLibrary).toBe(true);
    expect(component.isAddGameDetailAddLoading).toBe(false);
  });

  it('returns early from add-to-library when there is nothing to add or the entry is already in library', async () => {
    const component = createComponent();

    await component.addSelectedAddGameDetailToLibrary();
    component.selectedAddGameDetail = makeResult();
    component.isAddGameDetailInLibrary = true;
    await component.addSelectedAddGameDetailToLibrary();

    expect(addToLibraryWorkflowMock.addToLibrary).not.toHaveBeenCalled();
  });

  it('opens the expected external shortcut URLs for the selected add-game detail', () => {
    const component = createComponent();
    const openedWindow = { opener: {} } as Window;
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(openedWindow);
    component.selectedAddGameDetail = makeResult({ title: 'Metroid Prime' });

    component.openAddGameDetailShortcutSearch('google');
    component.openAddGameDetailShortcutSearch('youtube');
    component.openAddGameDetailShortcutSearch('wikipedia');
    component.openAddGameDetailShortcutSearch('gamefaqs');

    expect(openSpy).toHaveBeenNthCalledWith(
      1,
      'https://www.google.com/search?q=Metroid%20Prime',
      '_blank',
      'noopener,noreferrer'
    );
    expect(openSpy).toHaveBeenNthCalledWith(
      2,
      'https://www.youtube.com/results?search_query=Metroid%20Prime',
      '_blank',
      'noopener,noreferrer'
    );
    expect(openSpy).toHaveBeenNthCalledWith(
      3,
      'https://en.wikipedia.org/w/index.php?search=Metroid%20Prime',
      '_blank',
      'noopener,noreferrer'
    );
    expect(openSpy).toHaveBeenNthCalledWith(
      4,
      'https://gamefaqs.gamespot.com/search?game=Metroid%20Prime',
      '_blank',
      'noopener,noreferrer'
    );
    expect(openedWindow.opener).toBeNull();
  });

  it('skips external shortcut opening when the selected title is blank', () => {
    const component = createComponent();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    component.selectedAddGameDetail = makeResult({ title: '   ' });

    component.openAddGameDetailShortcutSearch('google');

    expect(openSpy).not.toHaveBeenCalled();
  });

  it('toggles the add-game videos modal only when a valid YouTube video is present', () => {
    const component = createComponent();

    component.selectedAddGameDetail = makeResult({
      videos: [{ name: 'Trailer', videoId: 'dQw4w9WgXcQ' }],
    });

    expect(component.addGameDetailVideos).toEqual([{ name: 'Trailer', videoId: 'dQw4w9WgXcQ' }]);
    expect(component.hasAddGameDetailVideosShortcut).toBe(true);

    component.openAddGameVideosModal();
    expect(component.isAddGameVideosModalOpen).toBe(true);

    component.closeAddGameVideosModal();
    expect(component.isAddGameVideosModalOpen).toBe(false);

    component.selectedAddGameDetail = makeResult({
      videos: [{ name: 'Broken', videoId: 'bad id' }],
    });

    expect(component.hasAddGameDetailVideosShortcut).toBe(false);

    component.openAddGameVideosModal();
    expect(component.isAddGameVideosModalOpen).toBe(false);
  });

  it('closes both add-game modals and resets nested detail state', () => {
    const component = createComponent();
    component.isAddGameModalOpen = true;
    component.isAddGameDetailModalOpen = true;
    component.selectedAddGameDetail = makeResult();
    component.isAddGameDetailLoading = true;
    component.addGameDetailErrorMessage = 'failed';
    component.isAddGameDetailInLibrary = true;
    component.isAddGameDetailAddLoading = true;
    component.isAddGameVideosModalOpen = true;

    component.closeAddGameModal();

    expect(component.isAddGameModalOpen).toBe(false);
    expect(component.isAddGameDetailModalOpen).toBe(false);
    expect(component.selectedAddGameDetail).toBeNull();
    expect(component.isAddGameDetailLoading).toBe(false);
    expect(component.addGameDetailErrorMessage).toBe('');
    expect(component.isAddGameDetailInLibrary).toBe(false);
    expect(component.isAddGameDetailAddLoading).toBe(false);
    expect(component.isAddGameVideosModalOpen).toBe(false);
  });

  it('opens filters only on mobile layouts', async () => {
    const component = createComponent();
    const menuController = (
      component as unknown as {
        menuController: {
          open(menuId: string): Promise<void> | void;
        };
      }
    ).menuController;
    const menuOpenSpy = vi.spyOn(menuController, 'open');

    await component.openFiltersMenu();
    component.isDesktop = true;
    await component.openFiltersMenu();

    expect(menuOpenSpy).toHaveBeenCalledOnce();
    expect(menuOpenSpy).toHaveBeenCalledWith('collection-filters-menu');
  });

  it('applies a stored view from the query param and clears the query state afterwards', async () => {
    const component = createComponent();
    const navigateSpy = vi.spyOn(routerMock, 'navigate');
    const persistedFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['GameCube'],
      statuses: ['playing'],
    };

    component.listSearchQuery = 'active';
    component.listSearchQueryInput = 'active';
    gameShelfServiceMock.getView.mockResolvedValueOnce({
      id: 9,
      listType: 'collection',
      filters: persistedFilters,
      groupBy: 'platform',
    });

    await (
      component as { applyViewFromQueryParam(rawViewId: string | null): Promise<void> }
    ).applyViewFromQueryParam('9');

    expect(component.filters.platform).toEqual(['GameCube']);
    expect(component.filters.statuses).toEqual(['playing']);
    expect(component.groupBy).toBe('platform');
    expect(component.listSearchQuery).toBe('');
    expect(component.listSearchQueryInput).toBe('');
    expect(navigateSpy).toHaveBeenCalledWith([], {
      relativeTo: routeMock,
      queryParams: { applyView: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  });

  it('filters by a metadata link tapped on another tab, then clears the query state', async () => {
    const component = createComponent();
    const navigateSpy = vi.spyOn(routerMock, 'navigate');
    const snapshot = routeMock.snapshot as { queryParamMap?: ReturnType<typeof convertToParamMap> };
    const apply = (kind: string | null, value: string | null): Promise<void> =>
      (
        component as unknown as {
          applyMetadataFilterFromQueryParams(
            kind: string | null,
            value: string | null
          ): Promise<void>;
        }
      ).applyMetadataFilterFromQueryParams(kind, value);
    component.listSearchQuery = 'active';
    component.listSearchQueryInput = 'active';
    snapshot.queryParamMap = convertToParamMap({ filterKind: 'developer', filterValue: 'Konami' });

    try {
      await apply(null, null);
      expect(navigateSpy).not.toHaveBeenCalled();

      // The filter applies at once; the params are cleared once the page has entered.
      const pending = apply('developer', ' Konami ');
      expect(component.filters.developers).toEqual(['Konami']);
      expect(component.listSearchQuery).toBe('');
      await Promise.resolve();
      expect(navigateSpy).not.toHaveBeenCalled();
      component.ionViewDidEnter();
      await pending;
      expect(navigateSpy).toHaveBeenCalledWith([], {
        relativeTo: routeMock,
        queryParams: { filterKind: null, filterValue: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });

      // A bad link still cleans up, without touching the filters.
      await apply('platform', 'Switch');
      expect(component.filters.developers).toEqual(['Konami']);
      expect(navigateSpy).toHaveBeenCalledTimes(2);

      // Params another navigation already replaced are left alone.
      snapshot.queryParamMap = convertToParamMap({});
      await apply('genre', 'RPG');
      expect(navigateSpy).toHaveBeenCalledTimes(2);
    } finally {
      delete snapshot.queryParamMap;
    }
  });

  it('ignores invalid or incompatible stored views', async () => {
    const component = createComponent();
    const navigateSpy = vi.spyOn(routerMock, 'navigate');

    await (
      component as { applyViewFromQueryParam(rawViewId: string | null): Promise<void> }
    ).applyViewFromQueryParam('0');
    expect(gameShelfServiceMock.getView).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();

    gameShelfServiceMock.getView.mockResolvedValueOnce({
      id: 5,
      listType: 'wishlist',
      filters: DEFAULT_GAME_LIST_FILTERS,
      groupBy: 'platform',
    });
    await (
      component as { applyViewFromQueryParam(rawViewId: string | null): Promise<void> }
    ).applyViewFromQueryParam('5');

    expect(navigateSpy).toHaveBeenCalledOnce();
  });

  it('dispatches bulk external metadata refreshes to the correct game-list action', async () => {
    const component = createComponent();
    const gameListComponentMock = {
      refreshMetadataForSelectedGames: vi.fn().mockResolvedValue(undefined),
      updateHltbForSelectedGames: vi.fn().mockResolvedValue(undefined),
      updateReviewForSelectedGames: vi.fn().mockResolvedValue(undefined),
      updatePricingForSelectedGames: vi.fn().mockResolvedValue(undefined),
    };

    (component as { gameListComponent: unknown }).gameListComponent = gameListComponentMock;

    await (
      component as {
        refreshSelectedExternalMetadataProvider(
          provider: 'igdb' | 'hltb' | 'review' | 'pricing'
        ): Promise<void>;
      }
    ).refreshSelectedExternalMetadataProvider('igdb');
    await (
      component as {
        refreshSelectedExternalMetadataProvider(
          provider: 'igdb' | 'hltb' | 'review' | 'pricing'
        ): Promise<void>;
      }
    ).refreshSelectedExternalMetadataProvider('hltb');
    await (
      component as {
        refreshSelectedExternalMetadataProvider(
          provider: 'igdb' | 'hltb' | 'review' | 'pricing'
        ): Promise<void>;
      }
    ).refreshSelectedExternalMetadataProvider('review');
    await (
      component as {
        refreshSelectedExternalMetadataProvider(
          provider: 'igdb' | 'hltb' | 'review' | 'pricing'
        ): Promise<void>;
      }
    ).refreshSelectedExternalMetadataProvider('pricing');

    expect(gameListComponentMock.refreshMetadataForSelectedGames).toHaveBeenCalledOnce();
    expect(gameListComponentMock.updateHltbForSelectedGames).toHaveBeenCalledOnce();
    expect(gameListComponentMock.updateReviewForSelectedGames).toHaveBeenCalledOnce();
    expect(gameListComponentMock.updatePricingForSelectedGames).toHaveBeenCalledOnce();
  });

  it('normalizes allowed bulk metadata providers and rejects unsupported pricing values', () => {
    const component = createComponent();
    const normalizeProvider = (value: unknown, includePricing: boolean) =>
      (
        component as {
          normalizeBulkExternalMetadataProvider(
            candidate: unknown,
            allowPricing: boolean
          ): 'igdb' | 'hltb' | 'review' | 'pricing' | null;
        }
      ).normalizeBulkExternalMetadataProvider(value, includePricing);

    expect(normalizeProvider('igdb', false)).toBe('igdb');
    expect(normalizeProvider('hltb', false)).toBe('hltb');
    expect(normalizeProvider('review', false)).toBe('review');
    expect(normalizeProvider('pricing', true)).toBe('pricing');
    expect(normalizeProvider('pricing', false)).toBeNull();
    expect(normalizeProvider('other', true)).toBeNull();
  });

  it('normalizes incoming filters and persists the cleaned preferences', () => {
    const component = createComponent();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');

    component.onFiltersChange({
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['  GameCube  ', '', 'GameCube'],
      collections: [' Prime ', ''],
      developers: [' Retro Studios ', ''],
      franchises: [' Metroid ', ''],
      publishers: [' Nintendo ', ''],
      gameTypes: ['main_game', 'invalid' as never],
      genres: [' Action ', ''],
      statuses: ['playing', 'none'],
      tags: ['favorite', component.noneTagFilterValue],
      excludedPlatform: [' Wii ', ''],
      excludedGenres: [' Shooter ', ''],
      excludedStatuses: ['completed', 'none'],
      excludedTags: ['backlog', component.noneTagFilterValue],
      excludedGameTypes: ['dlc_addon', 'invalid' as never],
      ratings: [4, 9 as never],
      hltbMainHoursMin: 20,
      hltbMainHoursMax: 5,
      sortField: 'not-real' as never,
      sortDirection: 'sideways' as never,
    });

    expect(component.filters).toMatchObject({
      platform: ['GameCube'],
      collections: ['Prime'],
      developers: ['Retro Studios'],
      franchises: ['Metroid'],
      publishers: ['Nintendo'],
      gameTypes: ['main_game'],
      genres: ['Action'],
      statuses: ['playing', 'none'],
      tags: [component.noneTagFilterValue, 'favorite'],
      excludedPlatform: ['Wii'],
      excludedGenres: ['Shooter'],
      excludedStatuses: ['completed'],
      excludedTags: ['backlog'],
      excludedGameTypes: ['dlc_addon'],
      ratings: [4],
      hltbMainHoursMin: 5,
      hltbMainHoursMax: 20,
      sortField: DEFAULT_GAME_LIST_FILTERS.sortField,
      sortDirection: 'asc',
    });
    expect(setItemSpy).toHaveBeenCalledOnce();
  });

  it('accepts supported sort fields including wishlist price sorting', () => {
    routeMock.snapshot.data.listType = 'wishlist';
    const component = createComponent();

    component.onFiltersChange({
      ...DEFAULT_GAME_LIST_FILTERS,
      sortField: 'price',
      sortDirection: 'desc',
    });

    expect(component.filters.sortField).toBe('price');
    expect(component.filters.sortDirection).toBe('desc');
    routeMock.snapshot.data.listType = 'collection';
  });

  it('accepts releasing soon sorting only on the wishlist', () => {
    routeMock.snapshot.data.listType = 'wishlist';
    const wishlistComponent = createComponent();

    wishlistComponent.onFiltersChange({
      ...DEFAULT_GAME_LIST_FILTERS,
      sortField: 'releasingSoon',
    });

    expect(wishlistComponent.filters.sortField).toBe('releasingSoon');

    routeMock.snapshot.data.listType = 'collection';
    const collectionComponent = createComponent();

    collectionComponent.onFiltersChange({
      ...DEFAULT_GAME_LIST_FILTERS,
      sortField: 'releasingSoon',
    });

    expect(collectionComponent.filters.sortField).toBe(DEFAULT_GAME_LIST_FILTERS.sortField);
  });

  it('trims invalid option selections when platform, genre, and collection options change', () => {
    const component = createComponent();
    component.filters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['GameCube', 'Wii'],
      excludedPlatform: ['Switch'],
      genres: ['Action', 'Puzzle'],
      excludedGenres: ['Shooter'],
      collections: ['Prime', 'Fusion'],
    };

    component.onPlatformOptionsChange(['GameCube']);
    component.onGenreOptionsChange(['Action']);
    component.onCollectionOptionsChange(['Prime']);

    expect(component.filters.platform).toEqual(['GameCube']);
    expect(component.filters.excludedPlatform).toEqual([]);
    expect(component.filters.genres).toEqual(['Action']);
    expect(component.filters.excludedGenres).toEqual([]);
    expect(component.filters.collections).toEqual(['Prime']);
  });

  it('trims copy location selections no game has a copy at', () => {
    const component = createComponent();
    component.filters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      copyLocations: ['ps-vita', 'auto:nas'],
    };

    component.onCopyLocationOptionsChange(['auto:nas', 'psp']);

    expect(component.copyLocationValues).toEqual(['auto:nas', 'psp']);
    expect(component.filters.copyLocations).toEqual(['auto:nas']);

    const unchanged = component.filters;
    component.onCopyLocationOptionsChange(['auto:nas']);
    expect(component.filters).toBe(unchanged);
  });

  it('closes popovers synchronously', () => {
    const component = createComponent();

    component.bulkActionsPopoverEvent = new Event('click');
    component.isBulkActionsPopoverOpen = true;
    component.headerActionsPopoverEvent = new Event('click');
    component.isHeaderActionsPopoverOpen = true;

    component.closeBulkActionsPopover();
    component.closeHeaderActionsPopover();

    expect(component.isBulkActionsPopoverOpen).toBe(false);
    expect(component.bulkActionsPopoverEvent).toBeUndefined();
    expect(component.isHeaderActionsPopoverOpen).toBe(false);
    expect(component.headerActionsPopoverEvent).toBeUndefined();
  });

  it('openViewsFromPopover sets context, awaits dismiss, then navigates to /views', async () => {
    const component = createComponent();
    const viewsContextService = TestBed.inject(ViewsContextService);
    const setContextSpy = vi.spyOn(viewsContextService, 'set');
    const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
    const dismissMock = vi.fn().mockResolvedValue(true);
    (component as unknown as Record<string, unknown>)['headerActionsPopover'] = {
      dismiss: dismissMock,
    };

    await component.openViewsFromPopover();

    expect(setContextSpy).toHaveBeenCalledOnce();
    expect(setContextSpy).toHaveBeenCalledWith(expect.objectContaining({ listType: 'collection' }));
    expect(gameShelfServiceMock.listViews).toHaveBeenCalledWith('collection');
    expect(gameShelfServiceMock.listViews).toHaveBeenCalledWith('wishlist');
    expect(dismissMock).toHaveBeenCalledOnce();
    expect(navigateByUrlSpy).toHaveBeenCalledWith('/views');
  });

  it('openViewsFromPopover still navigates when the view-count diagnostic throws', async () => {
    const component = createComponent();
    const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
    const dismissMock = vi.fn().mockResolvedValue(true);
    (component as unknown as Record<string, unknown>)['headerActionsPopover'] = {
      dismiss: dismissMock,
    };
    const debugLogService = TestBed.inject(DebugLogService);
    const errorSpy = vi.spyOn(debugLogService, 'error');
    gameShelfServiceMock.listViews.mockRejectedValue(new Error('boom'));

    await component.openViewsFromPopover();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toBe('header_actions.views_count_failed');
    expect(errorSpy.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ name: 'Error', message: 'boom' })
    );
    expect(dismissMock).toHaveBeenCalledOnce();
    expect(navigateByUrlSpy).toHaveBeenCalledWith('/views');
  });

  it('openViewsFromPopover still navigates when the view-count diagnostic times out', async () => {
    vi.useFakeTimers();

    try {
      const component = createComponent();
      const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
      const dismissMock = vi.fn().mockResolvedValue(true);
      (component as unknown as Record<string, unknown>)['headerActionsPopover'] = {
        dismiss: dismissMock,
      };
      const debugLogService = TestBed.inject(DebugLogService);
      const errorSpy = vi.spyOn(debugLogService, 'error');
      gameShelfServiceMock.listViews.mockReturnValue(new Promise<never>(() => undefined));

      const timeoutMs = ListPageComponent.VIEWS_COUNT_DIAGNOSTIC_TIMEOUT_MS;

      const opened = component.openViewsFromPopover();
      await vi.advanceTimersByTimeAsync(timeoutMs);
      await opened;

      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0]?.[0]).toBe('header_actions.views_count_failed');
      expect(errorSpy.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ name: 'Error', message: 'views_count_timeout' })
      );
      expect(dismissMock).toHaveBeenCalledOnce();
      expect(navigateByUrlSpy).toHaveBeenCalledWith('/views');
    } finally {
      vi.useRealTimers();
    }
  });

  it('openTagsFromPopover awaits dismiss then navigates to /tags', async () => {
    const component = createComponent();
    const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
    const dismissMock = vi.fn().mockResolvedValue(true);
    (component as unknown as Record<string, unknown>)['headerActionsPopover'] = {
      dismiss: dismissMock,
    };

    await component.openTagsFromPopover();

    expect(dismissMock).toHaveBeenCalledOnce();
    expect(navigateByUrlSpy).toHaveBeenCalledWith('/tags');
  });

  it('openSettingsFromPopover awaits dismiss then navigates to /settings', async () => {
    const component = createComponent();
    const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
    const dismissMock = vi.fn().mockResolvedValue(true);
    (component as unknown as Record<string, unknown>)['headerActionsPopover'] = {
      dismiss: dismissMock,
    };

    await component.openSettingsFromPopover();

    expect(dismissMock).toHaveBeenCalledOnce();
    expect(navigateByUrlSpy).toHaveBeenCalledWith('/settings');
  });

  it('onHeaderActionsPopoverDidDismiss closes popover', () => {
    const component = createComponent();
    const navigateSpy = vi.spyOn(routerMock, 'navigate');
    const navigateByUrlSpy = vi.spyOn(routerMock, 'navigateByUrl');
    component.isHeaderActionsPopoverOpen = true;

    component.onHeaderActionsPopoverDidDismiss();

    expect(component.isHeaderActionsPopoverOpen).toBe(false);
    expect(navigateSpy).not.toHaveBeenCalled();
    expect(navigateByUrlSpy).not.toHaveBeenCalled();
  });

  it('exportSelectedGamesFromPopover closes bulk menu and exports selected games', async () => {
    const component = createComponent();
    const exportSelectedGamesToCsv = vi.fn().mockResolvedValue(undefined);

    component.selectedGamesCount = 2;
    component.isBulkActionsPopoverOpen = true;
    component.bulkActionsPopoverEvent = new Event('click');
    component.gameListComponent = {
      exportSelectedGamesToCsv,
    } as never;

    await component.exportSelectedGamesFromPopover();

    expect(component.isBulkActionsPopoverOpen).toBe(false);
    expect(component.bulkActionsPopoverEvent).toBeUndefined();
    expect(exportSelectedGamesToCsv).toHaveBeenCalledOnce();
  });

  it('exportSelectedGamesFromPopover does nothing when no games are selected', async () => {
    const component = createComponent();
    const exportSelectedGamesToCsv = vi.fn().mockResolvedValue(undefined);

    component.selectedGamesCount = 0;
    component.gameListComponent = {
      exportSelectedGamesToCsv,
    } as never;

    await component.exportSelectedGamesFromPopover();

    expect(exportSelectedGamesToCsv).not.toHaveBeenCalled();
  });

  it('opens popovers and normalizes group-by selections before persisting', () => {
    const component = createComponent();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const bulkEvent = new Event('click');
    const headerEvent = new Event('contextmenu');

    component.openBulkActionsPopover(bulkEvent);
    component.openHeaderActionsPopover(headerEvent);
    component.onGroupByChange('platform');
    component.onGroupByChange('not-real' as never);

    expect(component.bulkActionsPopoverEvent).toBe(bulkEvent);
    expect(component.isBulkActionsPopoverOpen).toBe(true);
    expect(component.headerActionsPopoverEvent).toBe(headerEvent);
    expect(component.isHeaderActionsPopoverOpen).toBe(true);
    expect(component.groupBy).toBe('none');
    expect(setItemSpy).toHaveBeenCalledTimes(2);
  });

  it('restores persisted preferences and ignores storage failures', () => {
    const storedValue = serializeListPagePreferences({
      filters: {
        ...DEFAULT_GAME_LIST_FILTERS,
        platform: ['GameCube'],
        sortField: 'platform',
      },
      groupBy: 'platform',
    });

    localStorage.setItem('game-shelf:preferences:collection', storedValue);
    const restoredComponent = createComponent();

    expect(restoredComponent.filters.platform).toEqual(['GameCube']);
    expect(restoredComponent.groupBy).toBe('platform');

    vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('storage unavailable');
    });
    const fallbackComponent = createComponent();

    expect(fallbackComponent.filters).toEqual(DEFAULT_GAME_LIST_FILTERS);
    expect(fallbackComponent.groupBy).toBe('none');
    localStorage.removeItem('game-shelf:preferences:collection');
  });

  it('returns display labels and tracks requested add-game detail identities', () => {
    const component = createComponent();
    component.displayedGames = [{ id: 1 } as never];

    expect(component.getDisplayedGamesLabel()).toBe('1 game');
    expect(component.getListCountSummary()).toBe('1 game');

    component.displayedGames = [{ id: 1 } as never, { id: 2 } as never];

    expect(component.getDisplayedGamesLabel()).toBe('2 games');
    expect(component.getListCountSummary()).toBe('2 games');
    expect(
      (
        component as {
          buildCatalogIdentityKey(
            result: Pick<GameCatalogResult, 'igdbGameId' | 'platformIgdbId'>
          ): string;
        }
      ).buildCatalogIdentityKey(makeResult({ platformIgdbId: null }))
    ).toBe('100::none');

    component.selectedAddGameDetail = makeResult({ igdbGameId: '100', platformIgdbId: 21 });
    expect(
      (
        component as {
          hasRequestedAddGameDetail(identityKey: string): boolean;
        }
      ).hasRequestedAddGameDetail('100::21')
    ).toBe(true);
    expect(
      (
        component as {
          hasRequestedAddGameDetail(identityKey: string): boolean;
        }
      ).hasRequestedAddGameDetail('100::999')
    ).toBe(false);

    component.selectedAddGameDetail = null;
    expect(
      (
        component as {
          hasRequestedAddGameDetail(identityKey: string): boolean;
        }
      ).hasRequestedAddGameDetail('100::21')
    ).toBe(false);
  });

  it('creates toasts and swallows storage write failures', async () => {
    const component = createComponent();
    const toastController = (
      component as unknown as {
        toastController: { create: ReturnType<typeof vi.fn> };
      }
    ).toastController;
    const toast = { present: vi.fn().mockResolvedValue(undefined) };
    toastController.create = vi.fn().mockResolvedValue(toast);

    await (
      component as {
        presentToast(message: string, color?: 'primary' | 'warning'): Promise<void>;
      }
    ).presentToast('Saved filters', 'warning');

    expect(toastController.create).toHaveBeenCalledWith({
      message: 'Saved filters',
      duration: 1500,
      position: 'bottom',
      color: 'warning',
    });
    expect(toast.present).toHaveBeenCalledOnce();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new Error('quota exceeded');
    });

    expect(() => {
      component.onGroupByChange('platform');
    }).not.toThrow();
  });

  it('counts active filters and formats selection/header labels', () => {
    routeMock.snapshot.data.listType = 'wishlist';
    const component = createComponent();
    component.selectedGamesCount = 2;
    component.filters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      platform: ['GameCube'],
      genres: ['Action'],
      collections: ['Prime'],
      developers: ['Retro Studios'],
      franchises: ['Metroid'],
      publishers: ['Nintendo'],
      gameTypes: ['main_game'],
      tags: ['favorite'],
      statuses: ['playing'],
      excludedPlatform: ['Wii'],
      excludedTags: ['backlog'],
      excludedGenres: ['Shooter'],
      excludedStatuses: ['completed'],
      excludedGameTypes: ['dlc_addon'],
      ratings: [4],
      hltbMainHoursMin: 1,
      hltbMainHoursMax: null,
      releaseDateFrom: '2002-11-17',
      releaseDateTo: null,
    };

    expect(component.getActiveFilterCount()).toBe(17);

    component.filters = { ...component.filters, priorities: ['high'] };
    expect(component.getActiveFilterCount()).toBe(18);
    component.filters = { ...component.filters, priorities: [] };

    component.filters = { ...component.filters, releaseStatus: 'released' };
    expect(component.getActiveFilterCount()).toBe(18);

    component.filters = { ...DEFAULT_GAME_LIST_FILTERS, releaseStatus: 'unreleased' };
    expect(component.getActiveFilterCount()).toBe(1);

    component.filters = { ...DEFAULT_GAME_LIST_FILTERS, copyStatus: 'noCopy' };
    expect(component.getActiveFilterCount()).toBe(1);

    component.filters = { ...DEFAULT_GAME_LIST_FILTERS, copyLocations: ['psp'] };
    expect(component.getActiveFilterCount()).toBe(1);

    expect(component.getSelectionHeaderLabel()).toBe('2 selected');
    expect(component.getMoveTargetLabel()).toBe('Collection');
    expect(component.getHeaderActionsAriaLabel()).toBe('Open wishlist actions');
    routeMock.snapshot.data.listType = 'collection';
  });

  it('closes header actions before picking a random game and warns when none are displayed', async () => {
    const component = createComponent();
    const toastController = (
      component as unknown as {
        toastController: { create: ReturnType<typeof vi.fn> };
      }
    ).toastController;
    const toast = { present: vi.fn().mockResolvedValue(undefined) };
    const gameListComponentMock = { openGameDetail: vi.fn() };
    toastController.create = vi.fn().mockResolvedValue(toast);
    (component as { gameListComponent: unknown }).gameListComponent = gameListComponentMock;

    component.headerActionsPopoverEvent = new Event('click');
    component.isHeaderActionsPopoverOpen = true;
    await component.pickRandomGameFromPopover();

    expect(toastController.create).toHaveBeenCalledWith({
      message: 'No games available in current results.',
      duration: 1500,
      position: 'bottom',
      color: 'warning',
    });
    expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
    expect(component.isHeaderActionsPopoverOpen).toBe(false);

    component.displayedGames = [{ id: 1, title: 'Metroid Prime' } as never];
    vi.spyOn(Math, 'random').mockReturnValueOnce(0);
    await component.pickRandomGameFromPopover();

    expect(gameListComponentMock.openGameDetail).toHaveBeenCalledWith(component.displayedGames[0]);
  });

  describe('opening a game from query params', () => {
    type OpenGameFromQueryParams = {
      openGameFromQueryParams(
        rawGameId: string | null,
        rawPlatformId: string | null
      ): Promise<void>;
    };
    const target = { igdbGameId: '123', platformIgdbId: 167, title: 'Hollow Knight: Silksong' };
    const otherPlatform = { igdbGameId: '123', platformIgdbId: 130, title: 'Silksong (Switch)' };

    function setUp(): {
      component: ListPageComponent;
      gameListComponentMock: {
        openGameDetail: ReturnType<typeof vi.fn>;
        isSelectedGameBusy: ReturnType<typeof vi.fn>;
        hasSelectedGameModalOpen: boolean;
      };
    } {
      const component = createComponent();
      const gameListComponentMock = {
        openGameDetail: vi.fn(),
        isSelectedGameBusy: vi.fn().mockResolvedValue(false),
        closeBulkTagModalOnLeave: vi.fn(),
        hasSelectedGameModalOpen: false,
      };
      (component as { gameListComponent: unknown }).gameListComponent = gameListComponentMock;
      return { component, gameListComponentMock };
    }

    it('opens the matching entry from the full list once the page has entered', async () => {
      const { component, gameListComponentMock } = setUp();
      gameShelfServiceMock.watchList.mockReturnValue(of([otherPlatform, target]));

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();

      component.ionViewDidEnter();
      await pending;

      expect(gameShelfServiceMock.watchList).toHaveBeenCalledWith('collection');
      expect(gameListComponentMock.openGameDetail).toHaveBeenCalledWith(target);
      expect(routerMock.navigate).toHaveBeenCalledWith([], {
        relativeTo: routeMock,
        queryParams: { openGame: null, openGamePlatform: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    });

    it('stays on the list and still clears the params when the game is not in it', async () => {
      const { component, gameListComponentMock } = setUp();
      gameShelfServiceMock.watchList.mockReturnValue(of([otherPlatform]));
      component.ionViewDidEnter();

      await (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams('123', '167');

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledOnce();
    });

    it("leaves another game's open editor or picker alone and still clears the params", async () => {
      const { component, gameListComponentMock } = setUp();
      gameListComponentMock.isSelectedGameBusy.mockResolvedValue(true);
      gameShelfServiceMock.watchList.mockReturnValue(of([target]));
      component.ionViewDidEnter();

      await (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams('123', '167');

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledOnce();
    });

    it('leaves an editor alone that finished opening during the busy check', async () => {
      const { component, gameListComponentMock } = setUp();
      let resolveBusy!: (value: boolean) => void;
      gameListComponentMock.isSelectedGameBusy.mockReturnValue(
        new Promise<boolean>((resolve) => {
          resolveBusy = resolve;
        })
      );
      gameShelfServiceMock.watchList.mockReturnValue(of([target]));
      component.ionViewDidEnter();

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await vi.waitFor(() => {
        expect(gameListComponentMock.isSelectedGameBusy).toHaveBeenCalledOnce();
      });
      // The flags read false when the check started; the editor opened mid-await.
      gameListComponentMock.hasSelectedGameModalOpen = true;
      resolveBusy(false);
      await pending;

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledOnce();
    });

    it('neither opens nor navigates back when the page is left during the busy check', async () => {
      const { component, gameListComponentMock } = setUp();
      let resolveBusy!: (value: boolean) => void;
      gameListComponentMock.isSelectedGameBusy.mockReturnValue(
        new Promise<boolean>((resolve) => {
          resolveBusy = resolve;
        })
      );
      gameShelfServiceMock.watchList.mockReturnValue(of([target]));
      component.ionViewDidEnter();

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await vi.waitFor(() => {
        expect(gameListComponentMock.isSelectedGameBusy).toHaveBeenCalledOnce();
      });
      component.ionViewWillLeave();
      resolveBusy(false);
      await pending;

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('ignores absent or invalid params without looking up or navigating', async () => {
      const { component, gameListComponentMock } = setUp();
      component.ionViewDidEnter();
      const open = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams.bind(
        component
      );

      await open(null, null);
      await open('  ', '167');
      await open('123', null);
      await open('123', 'abc');
      await open('123', '0');
      await open('123', '167junk');
      await open('123', '167.5');

      expect(gameShelfServiceMock.watchList).not.toHaveBeenCalled();
      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('neither opens nor navigates back when the page is left while the lookup is pending', async () => {
      const { component, gameListComponentMock } = setUp();
      const list$ = new Subject<(typeof target)[]>();
      gameShelfServiceMock.watchList.mockReturnValue(list$);
      component.ionViewDidEnter();

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await Promise.resolve();
      component.ionViewWillLeave();
      list$.next([target]);
      await pending;

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('neither opens nor navigates back when navigating away starts while the lookup is pending', async () => {
      const { component, gameListComponentMock } = setUp();
      const list$ = new Subject<(typeof target)[]>();
      gameShelfServiceMock.watchList.mockReturnValue(list$);
      component.ionViewDidEnter();

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await Promise.resolve();
      // A lazy route (e.g. /settings) is still loading: ionViewWillLeave hasn't fired.
      routerMock.events.next(new NavigationStart(2, '/settings'));
      expect(gameListComponentMock.closeBulkTagModalOnLeave).toHaveBeenCalledOnce();
      list$.next([target]);
      await pending;

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('keeps the pending request through a navigation to this same list', async () => {
      const { component, gameListComponentMock } = setUp();
      const list$ = new Subject<(typeof target)[]>();
      gameShelfServiceMock.watchList.mockReturnValue(list$);
      component.ionViewDidEnter();

      const pending = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams(
        '123',
        '167'
      );
      await Promise.resolve();
      routerMock.events.next(new NavigationStart(2, '/tabs/collection?applyView=7'));
      expect(gameListComponentMock.closeBulkTagModalOnLeave).not.toHaveBeenCalled();
      list$.next([target]);
      await pending;

      expect(gameListComponentMock.openGameDetail).toHaveBeenCalledWith(target);
      expect(routerMock.navigate).toHaveBeenCalledOnce();
    });

    it('neither opens nor navigates back when the params are removed while the lookup is pending', async () => {
      const { component, gameListComponentMock } = setUp();
      const list$ = new Subject<(typeof target)[]>();
      gameShelfServiceMock.watchList.mockReturnValue(list$);
      component.ionViewDidEnter();
      const open = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams.bind(
        component
      );

      const pending = open('123', '167');
      await Promise.resolve();
      await open(null, null);
      list$.next([target]);
      await pending;

      expect(gameListComponentMock.openGameDetail).not.toHaveBeenCalled();
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('lets only the latest request open the detail and clear the params', async () => {
      const { component, gameListComponentMock } = setUp();
      const firstList$ = new Subject<(typeof target)[]>();
      gameShelfServiceMock.watchList
        .mockReturnValueOnce(firstList$)
        .mockReturnValueOnce(of([otherPlatform, target]));
      component.ionViewDidEnter();
      const open = (component as unknown as OpenGameFromQueryParams).openGameFromQueryParams.bind(
        component
      );

      const first = open('123', '130');
      await Promise.resolve();
      const second = open('123', '167');
      await second;
      firstList$.next([otherPlatform, target]);
      await first;

      expect(gameListComponentMock.openGameDetail).toHaveBeenCalledOnce();
      expect(gameListComponentMock.openGameDetail).toHaveBeenCalledWith(target);
      expect(routerMock.navigate).toHaveBeenCalledOnce();
    });
  });
});
