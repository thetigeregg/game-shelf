import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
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
  IonModal,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add, albums, checkmarkDone, createOutline, imageOutline } from 'ionicons/icons';
import { combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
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

addIcons({ add, albums, checkmarkDone, createOutline, imageOutline });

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
    SeriesTrackPickerComponent,
    SeriesProgressComponent,
  ],
})
export class SeriesPage {
  private readonly seriesDataService = inject(SeriesDataService);
  private readonly router = inject(Router);

  readonly vm$ = combineLatest([
    this.seriesDataService.watchOverviews(),
    this.seriesDataService.library$,
  ]).pipe(map(([overviews, library]) => ({ overviews, library })));
  isPickerOpen = false;
  /** Opened once the picker has finished dismissing; navigating first leaves it on screen. */
  private pendingListId: string | null = null;
  private pendingEdit = false;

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
