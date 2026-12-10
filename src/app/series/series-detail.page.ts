import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ViewChild,
  inject,
} from '@angular/core';
import { AsyncPipe, NgClass, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  ToastController,
  IonBackButton,
  IonBadge,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonModal,
  IonPopover,
  IonReorder,
  IonReorderGroup,
  IonSegment,
  IonSegmentButton,
  IonSpinner,
  IonTitle,
  IonToggle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  addCircleOutline,
  bookmark,
  calendarOutline,
  ellipseOutline,
  ellipsisHorizontal,
  eyeOffOutline,
  eyeOutline,
  imageOutline,
  removeCircleOutline,
  pause,
  play,
  refresh,
  trashBin,
  trophy,
} from 'ionicons/icons';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { asapScheduler, combineLatest, firstValueFrom } from 'rxjs';
import { filter, map, observeOn, switchMap, take } from 'rxjs/operators';
import type { GameEntry, GameStatus, ListType } from '../core/models/game.models';
import type {
  SeriesGameVisibility,
  SeriesTimeline,
  SeriesTimelineEntry,
} from '../core/models/series.models';
import { DebugLogService } from '../core/services/debug-log.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import { PlatformCustomizationService } from '../core/services/platform-customization.service';
import { PlatformOrderService } from '../core/services/platform-order.service';
import { SeriesService } from '../core/services/series.service';
import { isSeriesGameVisibleByRules } from '../core/utils/series-timeline.util';
import { GameListComponent } from '../features/game-list/game-list.component';
import {
  METADATA_FILTER_KIND_QUERY_PARAM,
  METADATA_FILTER_VALUE_QUERY_PARAM,
  type MetadataFilterSelection,
} from '../features/game-list/metadata-filter.utils';
import { SeriesAddGameComponent } from './series-add-game.component';
import { SeriesGameDetailComponent } from './series-game-detail.component';
import {
  SeriesDataService,
  resolveSeriesEntryCoverUrl,
  type SeriesLibrarySnapshot,
  type SeriesOverview,
} from './series-data.service';
import { SeriesProgressComponent } from './series-progress.component';
import { SERIES_EDIT_QUERY_PARAM } from './series-query-params';
import {
  SERIES_STATUS_OPTIONS,
  getSeriesEntryLibraryLabel,
  getSeriesEntryLibraryPillClass,
  getSeriesEntryYearLabel,
  getSeriesHiddenReason,
  getSeriesStatusColor,
  getSeriesStatusTint,
  getSeriesStatusIcon,
  getSeriesStatusLabel,
} from './series-status-display';

addIcons({
  addCircleOutline,
  bookmark,
  calendarOutline,
  ellipseOutline,
  ellipsisHorizontal,
  eyeOffOutline,
  eyeOutline,
  imageOutline,
  removeCircleOutline,
  pause,
  play,
  refresh,
  trashBin,
  trophy,
});

@Component({
  selector: 'app-series-detail-page',
  templateUrl: './series-detail.page.html',
  styleUrls: ['./series-detail.page.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    NgClass,
    NgTemplateOutlet,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonButton,
    IonIcon,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
    IonBadge,
    IonSpinner,
    IonPopover,
    IonToggle,
    IonModal,
    IonReorderGroup,
    IonReorder,
    IonSegment,
    IonSegmentButton,
    SeriesProgressComponent,
    SeriesAddGameComponent,
    SeriesGameDetailComponent,
    GameListComponent,
  ],
})
export class SeriesDetailPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly seriesDataService = inject(SeriesDataService);
  private readonly seriesService = inject(SeriesService);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly platformCustomizationService = inject(PlatformCustomizationService);
  private readonly platformOrderService = inject(PlatformOrderService);
  private readonly gameShelfService = inject(GameShelfService);
  private readonly debugLogService = inject(DebugLogService);

  /** Session-only: hidden games are a peek, not a setting. */
  showHidden = false;
  isActionsPopoverOpen = false;
  actionsPopoverEvent: Event | undefined;
  /** Edit mode: every game shown, with hide/show, remove and reorder; changes save as made. */
  editing = this.route.snapshot.queryParamMap.get(SERIES_EDIT_QUERY_PARAM) === '1';
  /** Edit mode, session-only: only the Collection and Wishlist games, to find them in a long list. */
  editLibraryOnly = false;
  isAddGameOpen = false;
  /** The timeline game outside the library whose IGDB details are open. */
  detailEntry: SeriesTimelineEntry | null = null;
  /**
   * The library lists whose detail has been opened here. Library games open their own detail, with
   * its editors, through a detail-only list, so the user stays on the Series tab.
   */
  libraryDetailListTypes: ReadonlySet<ListType> = new Set();
  /** Resolves once a list's detail can open; every tap waits on it, a second quick one too. */
  private readonly libraryDetailReady = new Map<ListType, Promise<void>>();
  @ViewChild('collectionDetail') private collectionDetail?: GameListComponent;
  @ViewChild('wishlistDetail') private wishlistDetail?: GameListComponent;
  /** Games new when the list was opened: they keep their badge until it is opened again. */
  newGameIds: ReadonlySet<string> = new Set();
  private entryIdsCache: { timeline: SeriesTimeline | null; ids: ReadonlySet<string> } | null =
    null;

  readonly vm$ = this.route.paramMap.pipe(
    map((params) => params.get('id') ?? ''),
    switchMap((id) =>
      combineLatest([this.seriesDataService.watchList(id), this.seriesDataService.library$])
    ),
    map(([overview, library]) => ({ overview, library }))
  );

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get('id') ?? ''),
        switchMap((id) =>
          this.seriesDataService.watchList(id).pipe(
            filter((overview): overview is SeriesOverview => overview?.timeline != null),
            take(1)
          )
        ),
        // Saving changes the lists the page is reading; let the current emission finish first.
        observeOn(asapScheduler),
        takeUntilDestroyed()
      )
      .subscribe((overview) => {
        this.newGameIds = overview.newGameIds;
        this.changeDetector.markForCheck();
        const catalogIds =
          overview.timeline?.entries
            .filter((entry) => entry.inCatalog)
            .map((entry) => entry.igdbGameId) ?? [];
        this.seriesService.markGamesSeen(overview.list.id, catalogIds);
      });
  }

  isNew(entry: SeriesTimelineEntry): boolean {
    return this.newGameIds.has(entry.igdbGameId);
  }

  getVisibleEntries(overview: SeriesOverview): SeriesTimelineEntry[] {
    const entries = overview.timeline?.entries ?? [];
    return this.showHidden ? entries : entries.filter((entry) => entry.visible);
  }

  getEditEntries(overview: SeriesOverview): SeriesTimelineEntry[] {
    const entries = overview.timeline?.entries ?? [];
    return this.editLibraryOnly
      ? entries.filter((entry) => entry.inCollection || entry.inWishlist)
      : entries;
  }

  onEditFilterChange(value: unknown): void {
    this.editLibraryOnly = value === 'library';
  }

  isCustomList(overview: SeriesOverview): boolean {
    return overview.list.igdbCollectionId === null;
  }

  /** One set per timeline, so the OnPush Add Games modal's input only changes with the list. */
  getEntryIds(overview: SeriesOverview): ReadonlySet<string> {
    const timeline = overview.timeline;
    if (this.entryIdsCache?.timeline !== timeline) {
      this.entryIdsCache = {
        timeline,
        ids: new Set(timeline?.entries.map((entry) => entry.igdbGameId) ?? []),
      };
    }
    return this.entryIdsCache.ids;
  }

  getHiddenCount(overview: SeriesOverview): number {
    return overview.timeline?.entries.filter((entry) => !entry.visible).length ?? 0;
  }

  getCoverUrl(entry: SeriesTimelineEntry, library: SeriesLibrarySnapshot): string {
    return resolveSeriesEntryCoverUrl(entry, library) ?? 'assets/icon/placeholder.png';
  }

  /**
   * Library games show the platforms they are on in that list, other games every platform IGDB
   * lists; either way in the user's platform order and with their platform display names, as in
   * Collection rows.
   */
  getPlatformLabel(entry: SeriesTimelineEntry, library: SeriesLibrarySnapshot): string {
    const platforms = library.targets.get(entry.igdbGameId)?.platforms ?? entry.platforms;
    const names = [...platforms]
      .sort((left, right) =>
        this.platformOrderService.comparePlatformNamesByCustomOrder(left.name, right.name)
      )
      .map((platform) =>
        this.platformCustomizationService
          .getDisplayNameWithAliasSource(platform.name, platform.igdbId)
          .trim()
      )
      .filter((name) => name.length > 0);
    return [...new Set(names)].join(' / ');
  }

  /** Completed (or replayed) and dropped rows get a light wash of their status color. */
  getRowBackground(entry: SeriesTimelineEntry): string | null {
    const finished = entry.state === 'completed' || entry.state === 'dropped';
    return finished && entry.status ? getSeriesStatusTint(entry.status) : null;
  }

  getHiddenReason(entry: SeriesTimelineEntry): string | null {
    return getSeriesHiddenReason(entry);
  }

  getEntryClasses(entry: SeriesTimelineEntry): Record<string, boolean> {
    return {
      'entry-next-up': entry.state === 'nextUp',
      'entry-dropped': entry.state === 'dropped',
      'entry-upcoming': entry.state === 'upcoming',
      'entry-hidden': !entry.visible,
    };
  }

  getYearLabel(entry: SeriesTimelineEntry): string {
    return getSeriesEntryYearLabel(entry);
  }

  getLibraryLabel(entry: SeriesTimelineEntry): string {
    return getSeriesEntryLibraryLabel(entry);
  }

  getLibraryPillClass(entry: SeriesTimelineEntry): string {
    return getSeriesEntryLibraryPillClass(entry);
  }

  getStatusIcon(status: GameStatus): string {
    return getSeriesStatusIcon(status);
  }

  getStatusColor(status: GameStatus): string {
    return getSeriesStatusColor(status);
  }

  getStatusLabel(status: GameStatus): string {
    return getSeriesStatusLabel(status);
  }

  openActions(event: Event): void {
    this.actionsPopoverEvent = event;
    this.isActionsPopoverOpen = true;
  }

  closeActions(): void {
    this.isActionsPopoverOpen = false;
  }

  onShowHiddenChange(checked: boolean): void {
    this.showHidden = checked;
  }

  onShowRemakesChange(overview: SeriesOverview, checked: boolean): void {
    this.seriesService.updateListSettings(overview.list.id, { showRemakes: checked });
  }

  onShowRemastersChange(overview: SeriesOverview, checked: boolean): void {
    this.seriesService.updateListSettings(overview.list.id, { showRemasters: checked });
  }

  onShowMobileGamesChange(overview: SeriesOverview, checked: boolean): void {
    this.seriesService.updateListSettings(overview.list.id, { showMobileGames: checked });
  }

  setEditing(editing: boolean): void {
    this.editing = editing;
    this.editLibraryOnly = false;
    this.isActionsPopoverOpen = false;
    // A list opened with ?edit=1 would reopen in edit mode on reload or history navigation.
    if (!editing && this.route.snapshot.queryParamMap.has(SERIES_EDIT_QUERY_PARAM)) {
      void this.router.navigate([], {
        relativeTo: this.route,
        queryParams: { [SERIES_EDIT_QUERY_PARAM]: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });
    }
  }

  openAddGame(): void {
    this.isAddGameOpen = true;
  }

  closeAddGame(): void {
    this.isAddGameOpen = false;
  }

  /**
   * Shows a hidden game or hides a shown one. The per-game override is kept only where it differs
   * from the list's rules, so turning a rule on or off later still applies to the other games.
   */
  toggleVisibility(overview: SeriesOverview, entry: SeriesTimelineEntry): void {
    const show = !entry.visible;
    const visibility: SeriesGameVisibility | null =
      show === isSeriesGameVisibleByRules(overview.list, entry) ? null : show ? 'show' : 'hide';
    this.seriesService.setGameVisibility(overview.list.id, entry.igdbGameId, visibility);
  }

  removeAddedGame(overview: SeriesOverview, entry: SeriesTimelineEntry): void {
    this.seriesService.removeAddedGame(overview.list.id, entry.igdbGameId);
  }

  /**
   * `from` and `to` index the games shown, which the library filter can narrow. The moved game goes
   * right after the shown game now above it (before the one below, at the top), so the games the
   * filter hides keep their order.
   */
  onReorder(overview: SeriesOverview, event: CustomEvent): void {
    const detail = event.detail as { from: number; to: number; complete: () => void };
    const shownIds = this.getEditEntries(overview).map((entry) => entry.igdbGameId);
    if (detail.from !== detail.to && detail.from < shownIds.length && detail.to < shownIds.length) {
      const [moved] = shownIds.splice(detail.from, 1);
      const ids = (overview.timeline?.entries ?? [])
        .map((entry) => entry.igdbGameId)
        .filter((id) => id !== moved);
      const index =
        detail.to > 0 ? ids.indexOf(shownIds[detail.to - 1]) + 1 : ids.indexOf(shownIds[0]);
      ids.splice(index, 0, moved);
      this.seriesService.setManualOrder(overview.list.id, ids);
    }
    detail.complete();
  }

  resetOrder(overview: SeriesOverview): void {
    this.seriesService.setManualOrder(overview.list.id, null);
  }

  async openRename(overview: SeriesOverview): Promise<void> {
    this.isActionsPopoverOpen = false;
    this.changeDetector.markForCheck();
    const list = overview.list;
    const custom = this.isCustomList(overview);
    const alert = await this.alertController.create({
      header: custom ? 'Rename List' : 'Rename Series',
      message: custom ? undefined : `IGDB name: ${list.igdbName}`,
      inputs: [
        {
          name: 'name',
          type: 'text',
          value: overview.name,
          placeholder: custom ? 'List name' : list.igdbName,
          attributes: { maxlength: 120, autocapitalize: 'words' },
        },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        ...(!custom && list.customName !== null
          ? [
              {
                text: 'Use IGDB Name',
                handler: () => {
                  this.seriesService.renameList(list.id, null);
                },
              },
            ]
          : []),
        {
          text: 'Save',
          handler: (data: { name?: string } | undefined) => {
            this.seriesService.renameList(list.id, data?.name ?? null);
          },
        },
      ],
    });
    await alert.present();
  }

  retry(overview: SeriesOverview): void {
    if (overview.list.igdbCollectionId !== null) {
      this.seriesDataService.reloadCatalog(overview.list.igdbCollectionId);
    }
  }

  /** Library games open their library detail; other games IGDB's details. */
  async onEntryClick(entry: SeriesTimelineEntry, library: SeriesLibrarySnapshot): Promise<void> {
    const target = this.seriesDataService.getLibraryTarget(library, entry.igdbGameId);
    if (target) {
      await this.openLibraryDetail(target.listType, entry.igdbGameId, target.platformIgdbId);
      return;
    }
    this.detailEntry = entry;
  }

  private async openLibraryDetail(
    listType: ListType,
    igdbGameId: string,
    platformIgdbId: number
  ): Promise<void> {
    let game: GameEntry | undefined;
    try {
      const games = await firstValueFrom(this.gameShelfService.watchList(listType));
      game = games.find(
        (candidate) =>
          candidate.igdbGameId === igdbGameId && candidate.platformIgdbId === platformIgdbId
      );
    } catch (error: unknown) {
      this.debugLogService.error('series.library_detail.load_failed', {
        listType,
        igdbGameId,
        error,
      });
      return;
    }
    if (!game) {
      this.debugLogService.trace('series.library_detail.not_found', {
        listType,
        igdbGameId,
        platformIgdbId,
      });
      return;
    }
    await this.ensureLibraryDetailList(listType);
    const list = listType === 'collection' ? this.collectionDetail : this.wishlistDetail;
    list?.openGameDetail(game);
  }

  /** Renders a list's detail the first time it is needed. */
  private ensureLibraryDetailList(listType: ListType): Promise<void> {
    let ready = this.libraryDetailReady.get(listType);
    if (!ready) {
      this.libraryDetailListTypes = new Set([...this.libraryDetailListTypes, listType]);
      this.changeDetector.detectChanges();
      // Ionic ignores a modal opened in the frame it was created in, and it would then stay
      // closed for good: the list's open flag is already set, so later taps change nothing.
      ready = new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          resolve();
        })
      );
      this.libraryDetailReady.set(listType, ready);
    }
    return ready;
  }

  /** A developer, series, genre... link in a library game's detail: its list, filtered by it. */
  openFilteredList(listType: ListType, selection: MetadataFilterSelection): void {
    // The list has just closed its detail. Ionic stops checking this page once it navigates
    // away, so the close has to reach the modal first or the detail stays over the next tab.
    this.changeDetector.detectChanges();
    void this.router.navigate(['/tabs', listType], {
      queryParams: {
        [METADATA_FILTER_KIND_QUERY_PARAM]: selection.kind,
        [METADATA_FILTER_VALUE_QUERY_PARAM]: selection.value,
      },
    });
  }

  closeGameDetail(): void {
    this.detailEntry = null;
  }

  /**
   * Library games get their library status, set on every entry of the game so the row shows it
   * whichever entry would win; other games a status kept in the timeline.
   */
  async openStatusPicker(
    entry: SeriesTimelineEntry,
    library: SeriesLibrarySnapshot
  ): Promise<void> {
    const identities = library.identities.get(entry.igdbGameId) ?? [];
    const inLibrary = identities.length > 0;
    const current = inLibrary || entry.statusSource === 'timeline' ? entry.status : null;
    const setStatus = (status: GameStatus | null): void => {
      if (inLibrary) {
        void this.gameShelfService.setGameStatusForGames(identities, status).then(
          () => {
            // A status the timeline kept from before the game was in the library would show
            // again once the library status is cleared.
            this.seriesService.setTimelineStatus(entry.igdbGameId, null);
          },
          (error: unknown) => {
            this.debugLogService.error('series.status.set_failed', {
              igdbGameId: entry.igdbGameId,
              error,
            });
            void this.presentErrorToast('Unable to update game status.');
          }
        );
      } else {
        this.seriesService.setTimelineStatus(entry.igdbGameId, status);
      }
    };
    const sheet = await this.actionSheetController.create({
      header: entry.title,
      subHeader: inLibrary
        ? 'Sets the status of this game in your library.'
        : 'Not in your library. Status is kept in this timeline.',
      buttons: [
        ...SERIES_STATUS_OPTIONS.map((option) => ({
          text: option.value === current ? `${option.label} ✓` : option.label,
          handler: () => {
            setStatus(option.value);
          },
        })),
        ...(current
          ? [
              {
                text: 'Clear Status',
                role: 'destructive',
                handler: () => {
                  setStatus(null);
                },
              },
            ]
          : []),
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
  }

  private async presentErrorToast(message: string): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 1600,
      position: 'bottom',
      color: 'danger',
    });
    await toast.present();
  }

  async confirmStopTracking(overview: SeriesOverview): Promise<void> {
    this.isActionsPopoverOpen = false;
    this.changeDetector.markForCheck();
    const custom = this.isCustomList(overview);
    const alert = await this.alertController.create({
      header: custom ? 'Delete list?' : 'Stop tracking?',
      message: custom
        ? `${overview.name} will be deleted. Game statuses stay.`
        : `${overview.name} and your changes to it will be removed. Game statuses stay.`,
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: custom ? 'Delete List' : 'Stop Tracking',
          role: 'destructive',
          handler: () => {
            this.seriesService.deleteList(overview.list.id);
            void this.router.navigate(['/tabs/series'], { replaceUrl: true });
          },
        },
      ],
    });
    await alert.present();
  }
}
