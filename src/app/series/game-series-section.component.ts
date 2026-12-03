import { ChangeDetectionStrategy, Component, Input, OnChanges, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Router } from '@angular/router';
import { IonButton, IonItem, IonLabel, IonList, ModalController } from '@ionic/angular';
import { Observable, of } from 'rxjs';
import type { SeriesSummary } from '../core/models/series.models';
import { SeriesService } from '../core/services/series.service';
import { type GameSeriesInfo, type GameSeriesRow, SeriesDataService } from './series-data.service';
import { openSeriesList } from './series-navigation';

/** The Series section of game detail: where the game sits in tracked lists, and Track buttons. */
@Component({
  selector: 'app-game-series-section',
  templateUrl: './game-series-section.component.html',
  styleUrls: ['./game-series-section.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncPipe, IonList, IonItem, IonLabel, IonButton],
})
export class GameSeriesSectionComponent implements OnChanges {
  @Input({ required: true }) igdbGameId = '';
  @Input() collectionIds: readonly number[] | null | undefined = [];

  private readonly seriesDataService = inject(SeriesDataService);
  private readonly seriesService = inject(SeriesService);
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);
  private watchedKey = '';

  info$: Observable<GameSeriesInfo> = of({ tracked: [], untracked: [] });

  ngOnChanges(): void {
    const collectionIds = [...new Set(this.collectionIds ?? [])];
    // A new array with the same ids (a detail payload rebuilt) keeps the same lookup.
    const key = `${this.igdbGameId}|${collectionIds.join(',')}`;
    if (key === this.watchedKey) {
      return;
    }
    this.watchedKey = key;
    this.info$ = this.seriesDataService.watchGameSeries(this.igdbGameId, collectionIds);
  }

  getPositionLabel(row: GameSeriesRow): string {
    if (row.state === 'loading') {
      return 'Loading...';
    }
    if (row.state === 'error') {
      return 'Unable to load this series.';
    }
    if (row.position === null) {
      return row.hidden ? 'Hidden in this list' : 'Not in this list';
    }
    return `${String(row.position)} of ${String(row.total)}`;
  }

  getNeighborsLabel(row: GameSeriesRow): string | null {
    const parts = [
      row.previousTitle !== null ? `Previous: ${row.previousTitle}` : null,
      row.nextTitle !== null ? `Next: ${row.nextTitle}` : null,
    ].filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  getGameCountLabel(summary: SeriesSummary): string {
    return summary.gameCount === 1 ? '1 game' : `${String(summary.gameCount)} games`;
  }

  track(summary: SeriesSummary): void {
    this.seriesService.trackIgdbSeries({
      igdbCollectionId: summary.igdbCollectionId,
      name: summary.name,
    });
  }

  async openList(row: GameSeriesRow): Promise<void> {
    await openSeriesList(this.router, this.modalController, row.listId);
  }
}
