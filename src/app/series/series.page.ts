import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  IonBadge,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonModal,
  IonPopover,
  IonRadio,
  IonRadioGroup,
  IonReorder,
  IonReorderGroup,
  IonSearchbar,
  IonSpinner,
  IonTitle,
  IonToggle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add, albums, checkmarkDone, createOutline, filter, imageOutline } from 'ionicons/icons';
import { BehaviorSubject, combineLatest } from 'rxjs';
import { map, shareReplay, tap } from 'rxjs/operators';
import { SeriesService } from '../core/services/series.service';
import { PreferenceStorageService } from '../core/storage/preference-storage.service';
import {
  SeriesDataService,
  countNewSeriesGames,
  resolveSeriesEntryCoverUrl,
  type SeriesLibrarySnapshot,
  type SeriesOverview,
} from './series-data.service';
import { SERIES_EDIT_QUERY_PARAM } from './series-query-params';
import { SeriesProgressComponent } from './series-progress.component';
import { SeriesTrackPickerComponent } from './series-track-picker.component';
import {
  SERIES_LIST_PREFERENCES_STORAGE_KEY,
  SERIES_LIST_SORT_OPTIONS,
  applySeriesCustomOrder,
  filterSeriesOverviews,
  parseSeriesListPreferences,
  serializeSeriesListPreferences,
  sortSeriesOverviews,
  type SeriesListPreferences,
} from './series-list-controls';

addIcons({ add, albums, checkmarkDone, createOutline, filter, imageOutline });

@Component({
  selector: 'app-series-page',
  templateUrl: './series.page.html',
  styleUrls: ['./series.page.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    RouterLink,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonIcon,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
    IonBadge,
    IonSpinner,
    IonModal,
    IonPopover,
    IonListHeader,
    IonRadioGroup,
    IonRadio,
    IonToggle,
    IonSearchbar,
    IonReorderGroup,
    IonReorder,
    SeriesTrackPickerComponent,
    SeriesProgressComponent,
  ],
})
export class SeriesPage {
  private readonly seriesDataService = inject(SeriesDataService);
  private readonly router = inject(Router);
  private readonly seriesService = inject(SeriesService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly sortOptions = SERIES_LIST_SORT_OPTIONS;
  private readonly preferencesSubject = new BehaviorSubject<SeriesListPreferences>(
    this.readPreferences()
  );
  private readonly searchQuerySubject = new BehaviorSubject<string>('');

  readonly vm$ = combineLatest([
    this.seriesDataService.watchOverviews(),
    this.seriesDataService.library$,
    this.seriesService.listOrder$,
    this.preferencesSubject,
    this.searchQuerySubject,
  ]).pipe(
    map(([overviews, library, listOrder, preferences, searchQuery]) => ({
      overviews,
      library,
      preferences,
      searchQuery,
      shown: sortSeriesOverviews(
        filterSeriesOverviews(overviews, searchQuery, preferences.hideCompleted),
        preferences.sort,
        listOrder
      ),
      /** Edit mode lists every series, in the custom order. */
      editOrder: applySeriesCustomOrder(overviews, listOrder),
    })),
    // Edit mode ends with the last series (e.g. untracked on another device), so a later
    // series doesn't open in it.
    tap((vm) => {
      if (vm.overviews.length === 0 && this.editing) {
        this.editing = false;
        this.changeDetector.markForCheck();
      }
    }),
    shareReplay({ bufferSize: 1, refCount: true })
  );
  editing = false;
  isControlsPopoverOpen = false;
  controlsPopoverEvent: Event | undefined;
  isPickerOpen = false;
  /** Opened once the picker has finished dismissing; navigating first leaves it on screen. */
  private pendingListId: string | null = null;
  private pendingEdit = false;

  get searchQuery(): string {
    return this.searchQuerySubject.value;
  }

  onSearchChange(value: string | null | undefined): void {
    this.searchQuerySubject.next(value ?? '');
  }

  openControls(event: Event): void {
    this.controlsPopoverEvent = event;
    this.isControlsPopoverOpen = true;
  }

  closeControls(): void {
    this.isControlsPopoverOpen = false;
  }

  onSortChange(value: unknown): void {
    const sort = this.sortOptions.find((option) => option.value === value)?.value;
    if (sort) {
      this.updatePreferences({ sort });
    }
  }

  onHideCompletedChange(hideCompleted: boolean): void {
    this.updatePreferences({ hideCompleted });
  }

  setEditing(editing: boolean): void {
    this.editing = editing;
    this.isControlsPopoverOpen = false;
    this.changeDetector.markForCheck();
  }

  onReorder(editOrder: readonly SeriesOverview[], event: CustomEvent): void {
    const detail = event.detail as { from: number; to: number; complete: () => void };
    const ids = editOrder.map((overview) => overview.list.id);
    if (detail.from !== detail.to && detail.from < ids.length && detail.to < ids.length) {
      const [moved] = ids.splice(detail.from, 1);
      ids.splice(detail.to, 0, moved);
      this.seriesService.setListOrder(ids);
      // Dragging sets the custom order, so the list switches to it; otherwise the drag seems
      // to do nothing. Opening Edit alone keeps the current sort.
      if (this.preferencesSubject.value.sort !== 'custom') {
        this.updatePreferences({ sort: 'custom' });
      }
    }
    detail.complete();
  }

  openPicker(): void {
    this.pendingListId = null;
    this.pendingEdit = false;
    this.isPickerOpen = true;
  }

  closePicker(): void {
    this.isPickerOpen = false;
  }

  onPickerDidDismiss(): void {
    this.isPickerOpen = false;
    const listId = this.pendingListId;
    const edit = this.pendingEdit;
    this.pendingListId = null;
    this.pendingEdit = false;
    if (listId) {
      void this.router.navigate(
        ['/tabs/series', listId],
        edit ? { queryParams: { [SERIES_EDIT_QUERY_PARAM]: '1' } } : {}
      );
    }
  }

  onTracked(listId: string): void {
    this.pendingListId = listId;
    this.isPickerOpen = false;
  }

  onCreated(listId: string): void {
    this.pendingListId = listId;
    this.pendingEdit = true;
    this.isPickerOpen = false;
  }

  /** The next-up game's cover, else the first visible game's: the series has no image of its own. */
  getCoverUrl(overview: SeriesOverview, library: SeriesLibrarySnapshot): string | null {
    const timeline = overview.timeline;
    if (!timeline) {
      return null;
    }
    const candidates = [timeline.nextUp, ...timeline.entries.filter((entry) => entry.visible)];
    for (const entry of candidates) {
      const coverUrl = entry ? resolveSeriesEntryCoverUrl(entry, library) : null;
      if (coverUrl) {
        return coverUrl;
      }
    }
    return null;
  }

  private readPreferences(): SeriesListPreferences {
    try {
      return parseSeriesListPreferences(
        this.preferenceStorage.getItem(SERIES_LIST_PREFERENCES_STORAGE_KEY)
      );
    } catch {
      return parseSeriesListPreferences(null);
    }
  }

  private updatePreferences(changes: Partial<SeriesListPreferences>): void {
    const next = { ...this.preferencesSubject.value, ...changes };
    try {
      this.preferenceStorage.setItem(
        SERIES_LIST_PREFERENCES_STORAGE_KEY,
        serializeSeriesListPreferences(next)
      );
    } catch {
      // Ignore storage failures: the choice still applies until the app restarts.
    }
    this.preferencesSubject.next(next);
  }

  getNewCount(overview: SeriesOverview): number {
    return countNewSeriesGames(overview);
  }

  getNextUpLabel(overview: SeriesOverview): string {
    if (overview.loading) {
      return 'Loading games...';
    }
    if (overview.error || !overview.timeline) {
      return 'Unable to load games';
    }
    const { nextUp, entries } = overview.timeline;
    if (nextUp) {
      return `Next up: ${nextUp.title}`;
    }
    const playing = entries.find((entry) => entry.visible && entry.state === 'playing');
    if (playing) {
      return `Playing: ${playing.title}`;
    }
    if (overview.timeline.totalCount > 0) {
      return 'All caught up';
    }
    return entries.length === 0 ? 'No games yet' : 'No released games yet';
  }
}
