import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  EventEmitter,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertController,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonNote,
  IonSearchbar,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { Subject, of } from 'rxjs';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  map,
  startWith,
  switchMap,
} from 'rxjs/operators';
import type { SeriesSummary } from '../core/models/series.models';
import { SeriesService, buildIgdbSeriesListId } from '../core/services/series.service';
import { SeriesDataService } from './series-data.service';
import type { SeriesSuggestion } from './series-suggestions';

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'results'; items: SeriesSummary[] };

/** Search IGDB series, or pick one from the series of Collection and Wishlist games. */
@Component({
  selector: 'app-series-track-picker',
  templateUrl: './series-track-picker.component.html',
  styleUrls: ['./series-track-picker.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Modal content needs ion-page so the header and a full-height ion-content lay out.
  host: { class: 'ion-page' },
  imports: [
    NgTemplateOutlet,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonSearchbar,
    IonContent,
    IonList,
    IonListHeader,
    IonItem,
    IonLabel,
    IonNote,
    IonIcon,
    IonSpinner,
  ],
})
export class SeriesTrackPickerComponent implements OnInit {
  /** The id of the list that was tracked. */
  @Output() readonly tracked = new EventEmitter<string>();
  /** The id of a custom list just created; it opens in edit mode to add games. */
  @Output() readonly created = new EventEmitter<string>();
  @Output() readonly dismissed = new EventEmitter<void>();

  private readonly seriesDataService = inject(SeriesDataService);
  private readonly seriesService = inject(SeriesService);
  private readonly alertController = inject(AlertController);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly query$ = new Subject<string>();

  suggestions: SeriesSuggestion[] = [];
  suggestionsState: 'loading' | 'error' | 'ready' = 'loading';
  search: SearchState = { kind: 'idle' };

  ngOnInit(): void {
    void this.loadSuggestions();

    this.query$
      .pipe(
        map((query) => query.trim()),
        debounceTime(300),
        // A repeat of the last query is dropped, except after an error, so it can be retried.
        distinctUntilChanged((previous, next) => previous === next && this.search.kind !== 'error'),
        switchMap((query) => {
          if (query.length < 2) {
            return of<SearchState>({ kind: 'idle' });
          }
          // Loading starts here, after repeats are dropped: set earlier, a retyped query that
          // dedupes away would leave the spinner up for good.
          return this.seriesDataService.searchSeries(query).pipe(
            map((items): SearchState => ({ kind: 'results', items })),
            catchError(() => of<SearchState>({ kind: 'error' })),
            startWith<SearchState>({ kind: 'loading' })
          );
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((state) => {
        this.search = state;
        this.changeDetector.markForCheck();
      });
  }

  onQueryChange(value: string | null | undefined): void {
    this.query$.next(value ?? '');
  }

  isTracked(igdbCollectionId: number): boolean {
    return this.seriesService.getList(buildIgdbSeriesListId(igdbCollectionId)) !== null;
  }

  getGameCountLabel(count: number): string {
    return count === 1 ? '1 game' : `${String(count)} games`;
  }

  track(series: SeriesSummary): void {
    const list = this.seriesService.trackIgdbSeries({
      igdbCollectionId: series.igdbCollectionId,
      name: series.name,
    });
    if (list) {
      this.tracked.emit(list.id);
    }
  }

  async createCustomList(): Promise<void> {
    const alert = await this.alertController.create({
      header: 'Create Custom List',
      message: 'Build a list from any games, in any order.',
      inputs: [
        {
          name: 'name',
          type: 'text',
          placeholder: 'List name',
          attributes: { maxlength: 120, autocapitalize: 'words' },
        },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Create',
          handler: (data: { name?: string } | undefined) => {
            const list = this.seriesService.createCustomList(data?.name ?? '');
            if (!list) {
              // Keep the alert open until it has a name.
              return false;
            }
            this.created.emit(list.id);
            return true;
          },
        },
      ],
    });
    await alert.present();
  }

  async loadSuggestions(): Promise<void> {
    this.suggestionsState = 'loading';
    this.changeDetector.markForCheck();
    try {
      this.suggestions = await this.seriesDataService.loadSuggestions();
      this.suggestionsState = 'ready';
    } catch {
      this.suggestionsState = 'error';
    }
    this.changeDetector.markForCheck();
  }
}
