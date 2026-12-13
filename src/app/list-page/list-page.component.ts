import { Component, ViewChild, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import {
  AlertController,
  MenuController,
  ToastController,
  IonHeader,
  IonToolbar,
  IonButtons,
  IonButton,
  IonIcon,
  IonTitle,
  IonSearchbar,
  IonContent,
  IonPopover,
  IonList,
  IonItem,
  IonModal,
  IonBadge,
  IonSpinner,
  IonFab,
  IonFabButton,
  IonFabList,
  IonSplitPane,
  IonText,
} from '@ionic/angular';
import { ActivatedRoute, NavigationStart, Router } from '@angular/router';
import {
  DEFAULT_GAME_LIST_FILTERS,
  GameCatalogResult,
  GameEntry,
  GameGroupByField,
  GameListFilters,
  GameListView,
  GameType,
  GameVideo,
  GameWebsite,
  ListType,
} from '../core/models/game.models';
import {
  GameListComponent,
  GameListSelectionState,
} from '../features/game-list/game-list.component';
import {
  METADATA_FILTER_KIND_QUERY_PARAM,
  METADATA_FILTER_VALUE_QUERY_PARAM,
  MetadataFilterSelection,
  parseMetadataFilterSelection,
  applyMetadataSelectionToFilters,
} from '../features/game-list/metadata-filter.utils';
import { GameSearchComponent } from '../features/game-search/game-search.component';
import { AddToLibraryWorkflowService } from '../features/game-search/add-to-library-workflow.service';
import { GameFiltersMenuComponent } from '../features/game-filters-menu/game-filters-menu.component';
import { GameDetailContentComponent } from '../features/game-detail/game-detail-content.component';
import { DetailVideosModalComponent } from '../features/game-detail/detail-videos-modal.component';
import { DetailWebsitesModalComponent } from '../features/game-detail/detail-websites-modal.component';
import {
  DetailWebsiteModalItem,
  DetailWebsiteSearchProvider,
  buildDetailWebsiteSearchUrl,
  buildDetailWebsiteModalItems,
} from '../features/game-detail/detail-websites-modal.utils';
import { IgdbProxyService } from '../core/api/igdb-proxy.service';
import { PreferenceStorageService } from '../core/storage/preference-storage.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import { DebugLogService } from '../core/services/debug-log.service';
import { ViewsContextService } from '../views/views-context.service';
import { SyncBootstrapProgressService } from '../core/services/sync-bootstrap-progress.service';
import { SyncEventsService } from '../core/services/sync-events.service';
import { LayoutModeService } from '../core/services/layout-mode.service';
import {
  normalizeGameRatingFilterList,
  normalizeGameStatusFilterList,
  normalizeGameTypeList,
  normalizeNonNegativeNumber,
  normalizeStringList,
  normalizeTagFilterList,
} from '../core/utils/game-filter-utils';
import { normalizeGamePriorityFilterList } from '../core/utils/game-priority.util';
import {
  normalizeListPageGroupBy,
  normalizeListPageStoredFilters,
  parseListPagePreferences,
  serializeListPagePreferences,
} from './list-page-preferences';
import { DESKTOP_LAYOUT_MEDIA_QUERY } from '../core/layout/layout-mode';
import { isTasFeatureEnabled } from '../core/config/runtime-config';
import { applyGameCatalogPlatformContext } from '../core/utils/game-catalog-platform-context';
import { openExternalUrl } from '../core/utils/open-external-url';
import {
  OPEN_GAME_PLATFORM_QUERY_PARAM,
  OPEN_GAME_QUERY_PARAM,
  parseOpenGamePlatformId,
} from '../core/utils/open-game-query-params';
import { isValidYouTubeVideoId } from '../core/utils/youtube-video.util';
import { addIcons } from 'ionicons';
import {
  close,
  filter,
  ellipsisHorizontal,
  checkbox,
  squareOutline,
  add,
  search,
  chevronUp,
  arrowUp,
  globe,
  link,
  film,
} from 'ionicons/icons';

type ListPageConfig = {
  contentId: string;
  listType: ListType;
  menuId: string;
  pageTitle: 'Collection' | 'Wishlist';
  preferenceStorageKey: string;
  searchPlaceholder: string;
};

type BulkExternalMetadataProvider = 'igdb' | 'hltb' | 'review' | 'pricing';

function stripQuery(url: string): string {
  return url.replace(/[?#].*$/, '');
}

function buildConfig(listType: ListType): ListPageConfig {
  if (listType === 'wishlist') {
    return {
      contentId: 'wishlist-content',
      listType,
      menuId: 'wishlist-filters-menu',
      pageTitle: 'Wishlist',
      preferenceStorageKey: 'game-shelf:preferences:wishlist',
      searchPlaceholder: 'Search wishlist',
    };
  }

  return {
    contentId: 'collection-content',
    listType: 'collection',
    menuId: 'collection-filters-menu',
    pageTitle: 'Collection',
    preferenceStorageKey: 'game-shelf:preferences:collection',
    searchPlaceholder: 'Search collection',
  };
}

import { CopySettingsService } from '../core/services/copy-settings.service';
@Component({
  selector: 'app-list-page',
  templateUrl: './list-page.component.html',
  styleUrls: ['./list-page.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    CommonModule,
    FormsModule,
    GameListComponent,
    GameSearchComponent,
    GameDetailContentComponent,
    DetailVideosModalComponent,
    DetailWebsitesModalComponent,
    GameFiltersMenuComponent,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonButton,
    IonIcon,
    IonTitle,
    IonSearchbar,
    IonContent,
    IonPopover,
    IonList,
    IonItem,
    IonBadge,
    IonModal,
    IonSpinner,
    IonFab,
    IonFabButton,
    IonFabList,
    IonSplitPane,
    IonText,
  ],
})
export class ListPageComponent {
  private static readonly SEARCH_DEBOUNCE_MS = 180;
  static readonly VIEWS_COUNT_DIAGNOSTIC_TIMEOUT_MS = 2000;
  readonly noneTagFilterValue = '__none__';
  readonly groupByOptions: { value: GameGroupByField; label: string }[] = [
    { value: 'none', label: 'None' },
    { value: 'platform', label: 'Platform' },
    { value: 'developer', label: 'Developer' },
    { value: 'franchise', label: 'Franchise' },
    { value: 'collection', label: 'Series' },
    { value: 'tag', label: 'Tag' },
    { value: 'genre', label: 'Genre' },
    { value: 'publisher', label: 'Publisher' },
    { value: 'releaseYear', label: 'Release Year' },
    { value: 'priority', label: 'Priority' },
  ];
  readonly listType: ListType;
  readonly preferenceStorageKey: string;
  readonly menuId: string;
  readonly contentId: string;
  readonly pageTitle: 'Collection' | 'Wishlist';
  readonly searchPlaceholder: string;
  readonly desktopMediaQuery = DESKTOP_LAYOUT_MEDIA_QUERY;

  filters: GameListFilters = { ...DEFAULT_GAME_LIST_FILTERS };
  platformOptions: string[] = [];
  collectionOptions: string[] = [];
  gameTypeOptions: GameType[] = [];
  genreOptions: string[] = [];
  tagOptions: string[] = [];
  copyLocationValues: string[] = [];
  displayedGames: GameEntry[] = [];
  listSearchQuery = '';
  listSearchQueryInput = '';
  groupBy: GameGroupByField = 'none';
  isAddGameModalOpen = false;
  isAddGameDetailModalOpen = false;
  selectedAddGameDetail: GameCatalogResult | null = null;
  isAddGameDetailLoading = false;
  addGameDetailErrorMessage = '';
  isAddGameDetailInLibrary = false;
  isAddGameDetailAddLoading = false;
  isAddGameVideosModalOpen = false;
  isAddGameWebsitesModalOpen = false;
  isSelectionMode = false;
  private readonly _isInitialListLoading = signal(true);
  selectedGamesCount = 0;
  allDisplayedSelected = false;
  isBulkActionsPopoverOpen = false;
  bulkActionsPopoverEvent: Event | undefined = undefined;
  isHeaderActionsPopoverOpen = false;
  headerActionsPopoverEvent: Event | undefined = undefined;
  isDesktop = false;
  @ViewChild(GameListComponent) private gameListComponent?: GameListComponent;
  @ViewChild('quickActionsFab') private quickActionsFab?: IonFab;
  @ViewChild('pageContent') private pageContent?: IonContent;
  @ViewChild('headerSearchbar') private headerSearchbar?: IonSearchbar;
  @ViewChild('headerActionsPopover') private headerActionsPopover?: IonPopover;
  private readonly menuController = inject(MenuController);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly debugLogService = inject(DebugLogService);
  private readonly viewsContextService = inject(ViewsContextService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly gameShelfService = inject(GameShelfService);
  readonly copyLocations$ = inject(CopySettingsService).locations$;
  readonly syncBootstrapProgress = inject(SyncBootstrapProgressService);
  private readonly igdbProxyService = inject(IgdbProxyService);
  private readonly addToLibraryWorkflow = inject(AddToLibraryWorkflowService);
  private readonly layoutModeService = inject(LayoutModeService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private receivedInitialListSnapshot = false;
  private initialLoadProgressWasActive = false;
  private searchbarFocusRetryHandle: ReturnType<typeof setTimeout> | null = null;
  private searchDebounceHandle: ReturnType<typeof setTimeout> | null = null;
  // queryParamMap emits in the constructor, before @ViewChild(GameListComponent)
  // is set — open-game requests wait on this before opening the detail. It resolves
  // on the first ionViewDidEnter, not ngAfterViewInit: a page created by the
  // navigation itself (e.g. Series opening a Wishlist game) is still transitioning
  // then, and Ionic ignores a detail modal opened that early.
  private markViewReady!: () => void;
  private readonly viewReady = new Promise<void>((resolve) => {
    this.markViewReady = resolve;
  });
  // Bumped per open-game request and on leaving the page (Ionic caches tab
  // pages, so they aren't destroyed): a superseded request must neither open its
  // detail nor clean up params by navigating back to this page. Leaving bumps it
  // at NavigationStart, since `ionViewWillLeave` fires only after a lazy target
  // route has loaded.
  private openGameRequestId = 0;

  constructor() {
    const rawListType = this.route.snapshot.data['listType'] as unknown;
    const config = buildConfig(rawListType === 'wishlist' ? 'wishlist' : 'collection');
    this.listType = config.listType;
    this.preferenceStorageKey = config.preferenceStorageKey;
    this.menuId = config.menuId;
    this.contentId = config.contentId;
    this.pageTitle = config.pageTitle;
    this.searchPlaceholder = config.searchPlaceholder;

    this.restorePreferences();
    this.layoutModeService.mode$.pipe(takeUntilDestroyed()).subscribe((mode) => {
      this.isDesktop = mode === 'desktop';
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      void this.applyViewFromQueryParam(params.get('applyView'));
      void this.applyMetadataFilterFromQueryParams(
        params.get(METADATA_FILTER_KIND_QUERY_PARAM),
        params.get(METADATA_FILTER_VALUE_QUERY_PARAM)
      );
      void this.openGameFromQueryParams(
        params.get(OPEN_GAME_QUERY_PARAM),
        params.get(OPEN_GAME_PLATFORM_QUERY_PARAM)
      );
    });
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      // Same-path navigations (an incoming push for this list, or the params
      // cleanup) are handled by the queryParamMap subscription above.
      if (
        event instanceof NavigationStart &&
        stripQuery(event.url) !== stripQuery(this.router.url)
      ) {
        this.openGameRequestId += 1;
        // Ionic caches the page with its modals: the picker would stay up over the next page.
        this.gameListComponent?.closeBulkTagModalOnLeave();
      }
    });
    toObservable(this.syncBootstrapProgress.progress)
      .pipe(takeUntilDestroyed())
      .subscribe((progress) => {
        if (progress.active) {
          this.initialLoadProgressWasActive = true;
          return;
        }

        if (this.initialLoadProgressWasActive) {
          this.finishInitialListLoading();
        }
      });
    inject(SyncEventsService)
      .changed$.pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.finishInitialListLoading();
      });
    addIcons({
      close,
      filter,
      ellipsisHorizontal,
      checkbox,
      squareOutline,
      add,
      search,
      chevronUp,
      arrowUp,
      globe,
      link,
      film,
    });
  }

  ionViewDidEnter(): void {
    this.markViewReady();
  }

  ionViewWillLeave(): void {
    this.openGameRequestId += 1;
  }

  onFiltersChange(filters: GameListFilters): void {
    const normalizedPlatforms = normalizeStringList(filters.platform);
    const normalizedGenres = normalizeStringList(filters.genres);
    const normalizedCollections = normalizeStringList(filters.collections);
    const normalizedDevelopers = normalizeStringList(filters.developers);
    const normalizedFranchises = normalizeStringList(filters.franchises);
    const normalizedPublishers = normalizeStringList(filters.publishers);
    const normalizedGameTypes = normalizeGameTypeList(filters.gameTypes);
    const normalizedStatuses = normalizeGameStatusFilterList(filters.statuses);
    const normalizedTags = normalizeTagFilterList(filters.tags, this.noneTagFilterValue);
    const normalizedExcludedPlatforms = normalizeStringList(filters.excludedPlatform);
    const normalizedExcludedGenres = normalizeStringList(filters.excludedGenres);
    const normalizedExcludedStatuses = normalizeGameStatusFilterList(
      filters.excludedStatuses
    ).filter((status) => status !== 'none');
    const normalizedExcludedTags = normalizeStringList(filters.excludedTags).filter(
      (tag) => tag !== this.noneTagFilterValue
    );
    const normalizedExcludedGameTypes = normalizeGameTypeList(filters.excludedGameTypes);
    const normalizedRatings = normalizeGameRatingFilterList(filters.ratings);
    const hltbMainHoursMin = normalizeNonNegativeNumber(filters.hltbMainHoursMin);
    const hltbMainHoursMax = normalizeNonNegativeNumber(filters.hltbMainHoursMax);

    this.filters = {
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
      sortField: this.isValidSortField(filters.sortField)
        ? filters.sortField
        : DEFAULT_GAME_LIST_FILTERS.sortField,
      sortDirection: filters.sortDirection === 'desc' ? 'desc' : 'asc',
    };
    this.persistPreferences();
  }

  onPlatformOptionsChange(platformOptions: string[]): void {
    this.platformOptions = platformOptions;
    const normalizedSelection = this.filters.platform.filter((platform) =>
      platformOptions.includes(platform)
    );
    const normalizedExcludedSelection = this.filters.excludedPlatform.filter((platform) =>
      platformOptions.includes(platform)
    );

    if (
      normalizedSelection.length !== this.filters.platform.length ||
      normalizedExcludedSelection.length !== this.filters.excludedPlatform.length
    ) {
      this.filters = {
        ...this.filters,
        platform: normalizedSelection,
        excludedPlatform: normalizedExcludedSelection,
      };
    }
  }

  onGenreOptionsChange(genreOptions: string[]): void {
    this.genreOptions = genreOptions;
    const normalizedSelection = this.filters.genres.filter((genre) => genreOptions.includes(genre));
    const normalizedExcludedSelection = this.filters.excludedGenres.filter((genre) =>
      genreOptions.includes(genre)
    );

    if (
      normalizedSelection.length !== this.filters.genres.length ||
      normalizedExcludedSelection.length !== this.filters.excludedGenres.length
    ) {
      this.filters = {
        ...this.filters,
        genres: normalizedSelection,
        excludedGenres: normalizedExcludedSelection,
      };
    }
  }

  onCollectionOptionsChange(collectionOptions: string[]): void {
    this.collectionOptions = collectionOptions;
    const normalizedSelection = this.filters.collections.filter((collection) =>
      collectionOptions.includes(collection)
    );

    if (normalizedSelection.length !== this.filters.collections.length) {
      this.filters = {
        ...this.filters,
        collections: normalizedSelection,
      };
    }
  }

  onGameTypeOptionsChange(gameTypeOptions: GameType[]): void {
    this.gameTypeOptions = gameTypeOptions;
    const normalizedSelection = this.filters.gameTypes.filter((gameType) =>
      gameTypeOptions.includes(gameType)
    );
    const normalizedExcludedSelection = this.filters.excludedGameTypes.filter((gameType) =>
      gameTypeOptions.includes(gameType)
    );

    if (
      normalizedSelection.length !== this.filters.gameTypes.length ||
      normalizedExcludedSelection.length !== this.filters.excludedGameTypes.length
    ) {
      this.filters = {
        ...this.filters,
        gameTypes: normalizedSelection,
        excludedGameTypes: normalizedExcludedSelection,
      };
    }
  }

  onCopyLocationOptionsChange(copyLocationValues: string[]): void {
    this.copyLocationValues = copyLocationValues;
    const normalizedSelection = this.filters.copyLocations.filter((value) =>
      copyLocationValues.includes(value)
    );

    if (normalizedSelection.length !== this.filters.copyLocations.length) {
      this.filters = {
        ...this.filters,
        copyLocations: normalizedSelection,
      };
    }
  }

  onTagOptionsChange(tagOptions: string[]): void {
    this.tagOptions = tagOptions;
    const normalizedSelection = this.filters.tags.filter(
      (tag) => tag === this.noneTagFilterValue || tagOptions.includes(tag)
    );
    const normalizedExcludedSelection = this.filters.excludedTags.filter(
      (tag) => tag === this.noneTagFilterValue || tagOptions.includes(tag)
    );

    if (
      normalizedSelection.length !== this.filters.tags.length ||
      normalizedExcludedSelection.length !== this.filters.excludedTags.length
    ) {
      this.filters = {
        ...this.filters,
        tags: normalizedSelection,
        excludedTags: normalizedExcludedSelection,
      };
    }
  }

  onListSearchChange(value: string | null | undefined): void {
    this.listSearchQueryInput = (value ?? '').replace(/^\s+/, '');

    if (this.searchDebounceHandle !== null) {
      clearTimeout(this.searchDebounceHandle);
    }

    this.searchDebounceHandle = setTimeout(() => {
      this.listSearchQuery = this.listSearchQueryInput;
      this.searchDebounceHandle = null;
    }, ListPageComponent.SEARCH_DEBOUNCE_MS);
  }

  closeBottomFab(): void {
    if (this.quickActionsFab) {
      this.quickActionsFab.activated = false;
    }
  }

  onBottomFabSearch(): void {
    this.closeBottomFab();
    this.focusHeaderSearchbarFromUserGesture();
    window.setTimeout(() => {
      void this.focusHeaderSearchbar();
    }, 140);
  }

  onBottomFabAddGame(): void {
    this.closeBottomFab();
    this.openAddGameModal();
  }

  async onBottomFabScrollTop(): Promise<void> {
    this.closeBottomFab();
    this.gameListComponent?.scrollToTop();
    await this.pageContent?.scrollToTop(220);
  }

  clearSearch(): void {
    if (this.searchDebounceHandle !== null) {
      clearTimeout(this.searchDebounceHandle);
      this.searchDebounceHandle = null;
    }

    this.listSearchQueryInput = '';
    this.listSearchQuery = '';
  }

  private async focusHeaderSearchbar(): Promise<void> {
    await this.headerSearchbar?.setFocus();

    if (this.searchbarFocusRetryHandle !== null) {
      clearTimeout(this.searchbarFocusRetryHandle);
    }

    this.searchbarFocusRetryHandle = setTimeout(() => {
      void this.headerSearchbar?.setFocus();
      this.searchbarFocusRetryHandle = null;
    }, 120);
  }

  private focusHeaderSearchbarFromUserGesture(): void {
    const searchbar = this.headerSearchbar;

    if (!searchbar) {
      return;
    }

    // On iOS WebKit, keyboard opening is more reliable when focus is triggered
    // directly from the user gesture on the underlying native input.
    void searchbar.setFocus();
    void searchbar.getInputElement().then((input) => {
      input.focus();
      input.click();
    });
  }

  onDisplayedGamesChange(games: GameEntry[]): void {
    // app-game-list can emit this synchronously during the same change-detection
    // pass that first renders this component (e.g. when its games$ observable
    // replays cached data immediately on subscribe). Mutating displayedGames here
    // directly would then change a value (getListCountSummary()) already checked
    // earlier in that pass, tripping NG0100. Defer to the next microtask so the
    // update lands in its own change-detection cycle.
    queueMicrotask(() => {
      this.displayedGames = games;
      this.finishInitialListLoading();
    });
  }

  get isInitialListLoading(): boolean {
    return this._isInitialListLoading();
  }

  get showInitialListLoading(): boolean {
    if (this.syncBootstrapProgress.progress().active) {
      return false;
    }

    return this.isInitialListLoading;
  }

  private finishInitialListLoading(): void {
    if (this.receivedInitialListSnapshot) {
      return;
    }

    this.receivedInitialListSnapshot = true;
    this._isInitialListLoading.set(false);
  }

  onSelectionStateChange(state: GameListSelectionState): void {
    this.isSelectionMode = state.active;
    this.selectedGamesCount = state.selectedCount;
    this.allDisplayedSelected = state.allDisplayedSelected;

    if (!state.active) {
      this.closeBulkActionsPopover();
    }
  }

  onMetadataFilterSelected(selection: MetadataFilterSelection): void {
    const normalized = typeof selection.value === 'string' ? selection.value.trim() : '';

    if (normalized.length === 0) {
      return;
    }

    this.filters = {
      ...applyMetadataSelectionToFilters(selection, DEFAULT_GAME_LIST_FILTERS),
    };
    this.listSearchQueryInput = '';
    this.listSearchQuery = '';
    this.persistPreferences();
  }

  openAddGameModal(): void {
    this.isAddGameModalOpen = true;
  }

  closeAddGameModal(): void {
    this.isAddGameModalOpen = false;
    this.closeAddGameDetailModal();
  }

  async openAddGameDetail(result: GameCatalogResult): Promise<void> {
    const requestedIdentityKey = this.buildCatalogIdentityKey(result);
    const platformIgdbId =
      typeof result.platformIgdbId === 'number' &&
      Number.isInteger(result.platformIgdbId) &&
      result.platformIgdbId > 0
        ? result.platformIgdbId
        : null;
    this.selectedAddGameDetail = result;
    this.isAddGameDetailModalOpen = true;
    this.isAddGameDetailLoading = true;
    this.addGameDetailErrorMessage = '';
    this.isAddGameDetailInLibrary = false;
    this.isAddGameDetailAddLoading = false;
    let existingEntryPromise: ReturnType<typeof this.gameShelfService.findGameByIdentity> | null =
      null;

    try {
      if (platformIgdbId === null) {
        throw new Error('Platform selection is required.');
      }

      existingEntryPromise = this.gameShelfService.findGameByIdentity(
        result.igdbGameId,
        platformIgdbId
      );
      const [existingEntry, hydratedCatalog] = await Promise.all([
        existingEntryPromise,
        firstValueFrom(this.igdbProxyService.getGameById(result.igdbGameId)),
      ]);

      const isOwnedOnEveryPlatform =
        Boolean(existingEntry) &&
        (await this.isOwnedOnOtherPlatforms(hydratedCatalog, platformIgdbId));

      if (!this.hasRequestedAddGameDetail(requestedIdentityKey)) {
        return;
      }

      this.selectedAddGameDetail = applyGameCatalogPlatformContext(hydratedCatalog, platformIgdbId);
      this.isAddGameDetailInLibrary = isOwnedOnEveryPlatform;
    } catch (error) {
      if (!this.hasRequestedAddGameDetail(requestedIdentityKey)) {
        return;
      }

      this.addGameDetailErrorMessage =
        error instanceof Error ? error.message : 'Unable to load game details.';
      this.isAddGameDetailLoading = false;

      if (existingEntryPromise !== null && platformIgdbId !== null) {
        void existingEntryPromise
          .then(async (existingEntry) => {
            const isOwnedOnEveryPlatform =
              Boolean(existingEntry) &&
              (await this.isOwnedOnOtherPlatforms(result, platformIgdbId));

            if (this.hasRequestedAddGameDetail(requestedIdentityKey)) {
              this.isAddGameDetailInLibrary = isOwnedOnEveryPlatform;
            }
          })
          .catch(() => undefined);
      }

      return;
    } finally {
      if (this.hasRequestedAddGameDetail(requestedIdentityKey)) {
        this.isAddGameDetailLoading = false;
      }
    }
  }

  /**
   * Whether the game is also in the library on each of its other platforms. The detail opens on
   * one platform, but owning that one shouldn't block adding the game on another.
   */
  private async isOwnedOnOtherPlatforms(
    catalog: GameCatalogResult,
    ownedPlatformIgdbId: number
  ): Promise<boolean> {
    const otherPlatformIds = new Set(
      (Array.isArray(catalog.platformOptions) ? catalog.platformOptions : [])
        .map((option) => option.id)
        .filter(
          (id): id is number =>
            typeof id === 'number' && Number.isInteger(id) && id > 0 && id !== ownedPlatformIgdbId
        )
    );
    const entries = await Promise.all(
      [...otherPlatformIds].map((id) =>
        this.gameShelfService.findGameByIdentity(catalog.igdbGameId, id)
      )
    );
    return entries.every(Boolean);
  }

  closeAddGameDetailModal(): void {
    this.isAddGameDetailModalOpen = false;
    this.selectedAddGameDetail = null;
    this.isAddGameDetailLoading = false;
    this.addGameDetailErrorMessage = '';
    this.isAddGameDetailInLibrary = false;
    this.isAddGameDetailAddLoading = false;
    this.isAddGameVideosModalOpen = false;
    this.isAddGameWebsitesModalOpen = false;
  }

  async addSelectedAddGameDetailToLibrary(): Promise<void> {
    if (
      !this.selectedAddGameDetail ||
      this.isAddGameDetailInLibrary ||
      this.isAddGameDetailAddLoading
    ) {
      return;
    }

    this.isAddGameDetailAddLoading = true;

    try {
      const addResult = await this.addToLibraryWorkflow.addToLibrary(
        this.selectedAddGameDetail,
        this.listType
      );

      if (addResult.status === 'added' || addResult.status === 'duplicate') {
        this.isAddGameDetailInLibrary = true;
      }

      if (addResult.status === 'added') {
        this.closeAddGameDetailModal();
      }
    } finally {
      this.isAddGameDetailAddLoading = false;
    }
  }

  openAddGameDetailShortcutSearch(provider: DetailWebsiteSearchProvider): void {
    const url = this.openAddGameDetailShortcutSearchUrl(provider);

    if (!url) {
      return;
    }

    this.openExternalUrl(url);
  }

  get addGameDetailWebsiteItems(): DetailWebsiteModalItem[] {
    return buildDetailWebsiteModalItems({
      websites: this.addGameDetailWebsites,
      buildSearchUrl: (provider) => this.openAddGameDetailShortcutSearchUrl(provider),
    });
  }

  get addGameDetailVideos(): GameVideo[] {
    return Array.isArray(this.selectedAddGameDetail?.videos)
      ? this.selectedAddGameDetail.videos
      : [];
  }

  get addGameDetailWebsites(): GameWebsite[] {
    return Array.isArray(this.selectedAddGameDetail?.websites)
      ? this.selectedAddGameDetail.websites
      : [];
  }

  get hasAddGameDetailVideosShortcut(): boolean {
    return this.addGameDetailVideos.some((video) => isValidYouTubeVideoId(video.videoId));
  }

  openAddGameVideosModal(): void {
    if (!this.hasAddGameDetailVideosShortcut) {
      return;
    }

    this.isAddGameVideosModalOpen = true;
  }

  closeAddGameVideosModal(): void {
    this.isAddGameVideosModalOpen = false;
  }

  openAddGameWebsitesModal(): void {
    if (this.addGameDetailWebsiteItems.length === 0) {
      return;
    }

    this.isAddGameWebsitesModalOpen = true;
  }

  closeAddGameWebsitesModal(): void {
    this.isAddGameWebsitesModalOpen = false;
  }

  openAddGameDetailWebsite(item: DetailWebsiteModalItem): void {
    this.closeAddGameWebsitesModal();
    this.openExternalUrl(item.url);
  }

  async openFiltersMenu(): Promise<void> {
    if (this.isDesktop) {
      return;
    }

    await this.menuController.open(this.menuId);
  }

  async pickRandomGameFromPopover(): Promise<void> {
    this.closeHeaderActionsPopover();

    if (this.displayedGames.length === 0) {
      await this.presentToast('No games available in current results.', 'warning');
      return;
    }

    const randomIndex = Math.floor(Math.random() * this.displayedGames.length);
    const randomGame = this.displayedGames[randomIndex];
    this.gameListComponent?.openGameDetail(randomGame);
  }

  async openSettingsFromPopover(): Promise<void> {
    this.debugLogService.info('header_actions.settings_tapped');
    await this.debugLogService.flush();
    await this.headerActionsPopover?.dismiss();
    void this.router.navigateByUrl('/settings');
  }

  async openTagsFromPopover(): Promise<void> {
    this.debugLogService.info('header_actions.tags_tapped');
    await this.debugLogService.flush();
    await this.headerActionsPopover?.dismiss();
    void this.router.navigateByUrl('/tags');
  }

  async openViewsFromPopover(): Promise<void> {
    this.debugLogService.info('header_actions.views_tapped');
    this.viewsContextService.set({
      listType: this.listType,
      filters: this.filters,
      groupBy: this.groupBy,
    });
    // Dismiss the popover before running the bounded diagnostic so tapping
    // "Views" stays responsive even when storage is slow. The count is still
    // logged and flushed prior to navigation.
    await this.headerActionsPopover?.dismiss();
    await this.logViewRowCounts();
    await this.debugLogService.flush();
    void this.router.navigateByUrl('/views');
  }

  /**
   * Diagnostic: count rows in the views table before navigating. Logged and
   * flushed prior to navigation so the count survives even if rendering the
   * Views page freezes. A row count far exceeding the distinct-name count
   * indicates duplicate view rows accumulating in storage.
   *
   * Bounded by a short timeout and swallows errors so tapping "Views" stays
   * responsive even when storage is slow or unhealthy.
   */
  private async logViewRowCounts(): Promise<void> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error('views_count_timeout'));
        }, ListPageComponent.VIEWS_COUNT_DIAGNOSTIC_TIMEOUT_MS);
      });
      const inFlight = Promise.all([
        this.gameShelfService.listViews('collection'),
        this.gameShelfService.listViews('wishlist'),
      ]);
      // If the timeout wins the race, the in-flight reads keep running. Absorb
      // any late rejection so it never surfaces as an unhandled rejection.
      inFlight.catch(() => undefined);
      const [collectionViews, wishlistViews] = await Promise.race([inFlight, timeout]);
      // Match LocalGameRepository.normalizeViewName (trim-only) so the distinct
      // count reflects the app's actual view-name normalization and is directly
      // comparable to the row count when detecting duplicate view rows.
      const distinctNames = (views: GameListView[]): number => {
        const names = new Set<string>();
        for (const view of views) {
          names.add(view.name.trim());
        }
        return names.size;
      };
      this.debugLogService.info('header_actions.views_count', {
        collectionRows: collectionViews.length,
        collectionDistinctNames: distinctNames(collectionViews),
        wishlistRows: wishlistViews.length,
        wishlistDistinctNames: distinctNames(wishlistViews),
        totalRows: collectionViews.length + wishlistViews.length,
      });
    } catch (error: unknown) {
      const detail =
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : { error };
      this.debugLogService.error('header_actions.views_count_failed', detail);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private openAddGameDetailShortcutSearchUrl(provider: DetailWebsiteSearchProvider): string | null {
    return buildDetailWebsiteSearchUrl(this.selectedAddGameDetail?.title, provider);
  }

  activateMultiSelectFromPopover(): void {
    this.closeHeaderActionsPopover();
    this.gameListComponent?.activateSelectionMode();
  }

  getSelectionHeaderLabel(): string {
    return this.selectedGamesCount === 1
      ? '1 selected'
      : `${String(this.selectedGamesCount)} selected`;
  }

  getMoveTargetLabel(): 'Collection' | 'Wishlist' {
    return this.listType === 'collection' ? 'Wishlist' : 'Collection';
  }

  getHeaderActionsAriaLabel(): string {
    return `Open ${this.listType} actions`;
  }

  getActiveFilterCount(): number {
    let count = 0;

    if (this.filters.platform.length > 0) {
      count += 1;
    }

    if (this.filters.genres.length > 0) {
      count += 1;
    }

    if (this.filters.collections.length > 0) {
      count += 1;
    }

    if (this.filters.developers.length > 0) {
      count += 1;
    }

    if (this.filters.franchises.length > 0) {
      count += 1;
    }

    if (this.filters.publishers.length > 0) {
      count += 1;
    }

    if (this.filters.gameTypes.length > 0) {
      count += 1;
    }

    if (this.filters.tags.length > 0) {
      count += 1;
    }

    if (this.filters.statuses.length > 0) {
      count += 1;
    }

    if (this.filters.excludedPlatform.length > 0) {
      count += 1;
    }

    if (this.filters.excludedTags.length > 0) {
      count += 1;
    }

    if (this.filters.excludedGenres.length > 0) {
      count += 1;
    }

    if (this.filters.excludedStatuses.length > 0) {
      count += 1;
    }

    if (this.filters.excludedGameTypes.length > 0) {
      count += 1;
    }

    if (this.filters.ratings.length > 0) {
      count += 1;
    }

    if (this.filters.priorities.length > 0) {
      count += 1;
    }

    if (this.filters.hltbMainHoursMin !== null || this.filters.hltbMainHoursMax !== null) {
      count += 1;
    }

    if (this.filters.releaseDateFrom !== null || this.filters.releaseDateTo !== null) {
      count += 1;
    }

    if (this.filters.releaseStatus !== 'all') {
      count += 1;
    }

    if (this.filters.copyStatus !== 'all') {
      count += 1;
    }

    if (this.filters.copyLocations.length > 0) {
      count += 1;
    }

    return count;
  }

  clearSelectionMode(): void {
    this.gameListComponent?.clearSelectionMode();
  }

  toggleSelectAll(): void {
    this.gameListComponent?.toggleSelectAllDisplayed();
  }

  async deleteSelectedGames(): Promise<void> {
    await this.gameListComponent?.deleteSelectedGames();
  }

  async exportSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();

    if (this.selectedGamesCount === 0) {
      return;
    }

    await this.gameListComponent?.exportSelectedGamesToCsv();
  }

  async moveSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.moveSelectedGamesToOtherList();
  }

  async setTagsForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.setTagsForSelectedGames();
  }

  async setStatusForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.setStatusForSelectedGames();
  }

  async setPriorityForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.setPriorityForSelectedGames();
  }

  async setCopiesForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.setCopiesForSelectedGames();
  }

  async refreshMetadataForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.refreshMetadataForSelectedGames();
  }

  async updateHltbForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.updateHltbForSelectedGames();
  }

  async updateReviewForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.updateReviewForSelectedGames();
  }

  async updateMetacriticForSelectedGamesFromPopover(): Promise<void> {
    await this.updateReviewForSelectedGamesFromPopover();
  }

  async updatePricingForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();
    await this.gameListComponent?.updatePricingForSelectedGames();
  }

  async openExternalMetadataForSelectedGamesFromPopover(): Promise<void> {
    this.closeBulkActionsPopover();

    const selectedCount = Math.max(0, this.selectedGamesCount);
    if (selectedCount === 0) {
      return;
    }
    const includePricing = this.gameListComponent?.areAllSelectedGamesPricingSupported() ?? false;
    let selectedProvider: unknown = 'igdb';

    const alert = await this.alertController.create({
      header: 'External metadata',
      message: `Choose provider to refresh for ${String(selectedCount)} selected game${selectedCount === 1 ? '' : 's'}.`,
      inputs: [
        {
          type: 'radio' as const,
          label: 'IGDB',
          value: 'igdb',
          checked: true,
        },
        {
          type: 'radio' as const,
          label: 'HLTB',
          value: 'hltb',
        },
        {
          type: 'radio' as const,
          label: 'Review',
          value: 'review',
        },
        ...(includePricing
          ? ([
              {
                type: 'radio' as const,
                label: 'Pricing',
                value: 'pricing',
              },
            ] as const)
          : []),
      ],
      buttons: [
        {
          text: 'Cancel',
          role: 'cancel',
        },
        {
          text: 'Refresh',
          role: 'confirm',
          handler: (value: string | null | undefined) => {
            selectedProvider = value ?? 'igdb';
          },
        },
      ],
    });

    await alert.present();
    const dismissed = await alert.onDidDismiss();
    const provider = this.normalizeBulkExternalMetadataProvider(selectedProvider, includePricing);
    if (dismissed.role !== 'confirm' || provider === null) {
      return;
    }

    await this.refreshSelectedExternalMetadataProvider(provider);
  }

  openBulkActionsPopover(event: Event): void {
    this.bulkActionsPopoverEvent = event;
    this.isBulkActionsPopoverOpen = true;
  }

  private async refreshSelectedExternalMetadataProvider(
    provider: BulkExternalMetadataProvider
  ): Promise<void> {
    if (provider === 'igdb') {
      await this.gameListComponent?.refreshMetadataForSelectedGames();
      return;
    }

    if (provider === 'hltb') {
      await this.gameListComponent?.updateHltbForSelectedGames();
      return;
    }

    if (provider === 'review') {
      await this.gameListComponent?.updateReviewForSelectedGames();
      return;
    }

    await this.gameListComponent?.updatePricingForSelectedGames();
  }

  private normalizeBulkExternalMetadataProvider(
    value: unknown,
    includePricing: boolean
  ): BulkExternalMetadataProvider | null {
    if (value === 'igdb' || value === 'hltb' || value === 'review' || value === 'pricing') {
      if (value === 'pricing' && !includePricing) {
        return null;
      }
      return value;
    }

    return null;
  }

  openHeaderActionsPopover(event: Event): void {
    this.debugLogService.info('header_actions.popover_opened');
    this.headerActionsPopoverEvent = event;
    this.isHeaderActionsPopoverOpen = true;
  }

  closeBulkActionsPopover(): void {
    this.isBulkActionsPopoverOpen = false;
    this.bulkActionsPopoverEvent = undefined;
  }

  closeHeaderActionsPopover(): void {
    this.isHeaderActionsPopoverOpen = false;
    this.headerActionsPopoverEvent = undefined;
  }

  onHeaderActionsPopoverDidPresent(): void {
    this.debugLogService.info('header_actions.did_present_fired');
  }

  onHeaderActionsPopoverDidDismiss(): void {
    this.closeHeaderActionsPopover();
    this.debugLogService.info('header_actions.did_dismiss_fired');
  }

  onGroupByChange(value: GameGroupByField | null | undefined): void {
    const validValues = this.groupByOptions.map((option) => option.value);
    this.groupBy = value && validValues.includes(value) ? value : 'none';
    this.persistPreferences();
  }

  getDisplayedGamesLabel(): string {
    return this.displayedGames.length === 1
      ? '1 game'
      : `${String(this.displayedGames.length)} games`;
  }

  getListCountSummary(): string {
    const count = Math.max(0, this.displayedGames.length);
    return count === 1 ? '1 game' : `${String(count)} games`;
  }

  private async presentToast(
    message: string,
    color: 'primary' | 'warning' = 'primary'
  ): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 1500,
      position: 'bottom',
      color,
    });

    await toast.present();
  }

  private restorePreferences(): void {
    try {
      const preferences = parseListPagePreferences(
        this.preferenceStorage.getItem(this.preferenceStorageKey),
        this.noneTagFilterValue,
        { listType: this.listType }
      );

      if (!preferences) {
        return;
      }

      this.filters = preferences.filters;
      this.groupBy = preferences.groupBy;
    } catch {
      // Ignore invalid or unavailable storage and keep defaults.
    }
  }

  private persistPreferences(): void {
    try {
      this.preferenceStorage.setItem(
        this.preferenceStorageKey,
        serializeListPagePreferences({
          filters: this.filters,
          groupBy: this.groupBy,
        })
      );
    } catch {
      // Ignore storage failures.
    }
  }

  private isValidSortField(value: unknown): value is GameListFilters['sortField'] {
    return (
      value === 'title' ||
      value === 'releaseDate' ||
      value === 'createdAt' ||
      value === 'hltb' ||
      (value === 'tas' && isTasFeatureEnabled()) ||
      (value === 'ptas' && isTasFeatureEnabled() && this.listType === 'wishlist') ||
      (value === 'price' && this.listType === 'wishlist') ||
      (value === 'releasingSoon' && this.listType === 'wishlist') ||
      value === 'review' ||
      value === 'priority' ||
      value === 'metacritic' ||
      value === 'platform'
    );
  }

  /** A metadata link tapped in a game's detail on another tab (Series) filters this list. */
  private async applyMetadataFilterFromQueryParams(
    rawKind: string | null,
    rawValue: string | null
  ): Promise<void> {
    if (rawKind === null && rawValue === null) {
      return;
    }

    const selection = parseMetadataFilterSelection(rawKind, rawValue);
    if (selection) {
      this.onMetadataFilterSelected(selection);
    }
    // Clearing the params mid-navigation would cancel the navigation that brought them.
    await this.viewReady;
    const params = this.route.snapshot.queryParamMap;
    if (
      !params.has(METADATA_FILTER_KIND_QUERY_PARAM) &&
      !params.has(METADATA_FILTER_VALUE_QUERY_PARAM)
    ) {
      return;
    }
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        [METADATA_FILTER_KIND_QUERY_PARAM]: null,
        [METADATA_FILTER_VALUE_QUERY_PARAM]: null,
      },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private async applyViewFromQueryParam(rawViewId: string | null): Promise<void> {
    const parsed = Number.parseInt(rawViewId ?? '', 10);

    if (!Number.isInteger(parsed) || parsed <= 0) {
      return;
    }

    try {
      const view = await this.gameShelfService.getView(parsed);

      if (!view || view.listType !== this.listType) {
        return;
      }

      this.filters = normalizeListPageStoredFilters(view.filters, this.noneTagFilterValue, {
        listType: this.listType,
      });
      this.groupBy = normalizeListPageGroupBy(view.groupBy);
      this.listSearchQueryInput = '';
      this.listSearchQuery = '';
      this.persistPreferences();
    } finally {
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { applyView: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
  }

  /**
   * Opens a game's detail as if tapped in the list (a tapped push notification,
   * see NotificationService). Looks the game up in the full list rather than
   * `displayedGames`, so current filters/search can't hide it. A game no longer
   * in this list just leaves the user on the list.
   */
  private async openGameFromQueryParams(
    rawGameId: string | null,
    rawPlatformId: string | null
  ): Promise<void> {
    // Bumped before validating: a same-page navigation that drops or invalidates
    // the target (e.g. re-tapping the tab) must also supersede a pending request.
    const requestId = ++this.openGameRequestId;
    const igdbGameId = rawGameId?.trim() ?? '';
    const platformIgdbId = parseOpenGamePlatformId(rawPlatformId);

    if (igdbGameId.length === 0 || platformIgdbId === null) {
      return;
    }

    const isCurrent = (): boolean => requestId === this.openGameRequestId;

    try {
      await this.viewReady;
      const games = await firstValueFrom(this.gameShelfService.watchList(this.listType));
      if (!isCurrent()) {
        return;
      }

      const game = games.find(
        (entry) => entry.igdbGameId === igdbGameId && entry.platformIgdbId === platformIgdbId
      );

      if (!game) {
        this.debugLogService.trace('list_page.open_game.not_found', {
          listType: this.listType,
          igdbGameId,
          platformIgdbId,
        });
        return;
      }

      // A tap while editing another game (app already open) leaves that editor
      // or picker alone rather than switching `selectedGame` underneath its save.
      const isBusy = (await this.gameListComponent?.isSelectedGameBusy()) ?? false;
      if (!isCurrent()) {
        return;
      }
      // Re-read the modal flags in the same turn as the switch: an editor whose
      // async init (e.g. the edit-metadata platform lookup) finished during the
      // busy check's await is open now but wasn't when the flags were read.
      if (isBusy || this.gameListComponent?.hasSelectedGameModalOpen) {
        this.debugLogService.trace('list_page.open_game.skipped_modal_open', {
          listType: this.listType,
          igdbGameId,
          platformIgdbId,
        });
        return;
      }

      this.gameListComponent?.openGameDetail(game);
    } finally {
      if (isCurrent()) {
        this.clearOpenGameQueryParams();
      }
    }
  }

  private clearOpenGameQueryParams(): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { [OPEN_GAME_QUERY_PARAM]: null, [OPEN_GAME_PLATFORM_QUERY_PARAM]: null },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private buildCatalogIdentityKey(
    result: Pick<GameCatalogResult, 'igdbGameId' | 'platformIgdbId'>
  ): string {
    return `${result.igdbGameId}::${String(result.platformIgdbId ?? 'none')}`;
  }

  private hasRequestedAddGameDetail(identityKey: string): boolean {
    const selectedDetail = this.selectedAddGameDetail;
    if (!selectedDetail) {
      return false;
    }

    return this.buildCatalogIdentityKey(selectedDetail) === identityKey;
  }

  private openExternalUrl(url: string): void {
    openExternalUrl(url);
  }
}
