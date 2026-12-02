import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonModal,
  IonProgressBar,
  IonSpinner,
  IonThumbnail,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add, albums, checkmarkDone, imageOutline } from 'ionicons/icons';
import { SeriesDataService, type SeriesOverview } from './series-data.service';
import { SeriesTrackPickerComponent } from './series-track-picker.component';

addIcons({ add, albums, checkmarkDone, imageOutline });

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
    IonThumbnail,
    IonProgressBar,
    IonSpinner,
    IonModal,
    SeriesTrackPickerComponent,
  ],
})
export class SeriesPage {
  private readonly seriesDataService = inject(SeriesDataService);
  private readonly router = inject(Router);

  readonly overviews$ = this.seriesDataService.watchOverviews();
  isPickerOpen = false;
  /** Opened once the picker has finished dismissing; navigating first leaves it on screen. */
  private pendingListId: string | null = null;

  openPicker(): void {
    this.pendingListId = null;
    this.isPickerOpen = true;
  }

  closePicker(): void {
    this.isPickerOpen = false;
  }

  onPickerDidDismiss(): void {
    this.isPickerOpen = false;
    const listId = this.pendingListId;
    this.pendingListId = null;
    if (listId) {
      void this.router.navigate(['/tabs/series', listId]);
    }
  }

  onTracked(listId: string): void {
    this.pendingListId = listId;
    this.isPickerOpen = false;
  }

  getCoverUrl(overview: SeriesOverview): string | null {
    const timeline = overview.timeline;
    if (!timeline) {
      return null;
    }
    const firstVisible = timeline.entries.find((entry) => entry.visible && entry.coverUrl);
    return timeline.nextUp?.coverUrl ?? firstVisible?.coverUrl ?? null;
  }

  getProgressLabel(overview: SeriesOverview): string {
    const timeline = overview.timeline;
    if (!timeline) {
      return '';
    }
    return `${String(timeline.finishedCount)} of ${String(timeline.totalCount)} finished`;
  }

  getProgressValue(overview: SeriesOverview): number {
    const timeline = overview.timeline;
    return timeline && timeline.totalCount > 0 ? timeline.finishedCount / timeline.totalCount : 0;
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
    return overview.timeline.totalCount > 0 ? 'All caught up' : 'No released games yet';
  }
}
