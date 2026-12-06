import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonNote,
  IonSearchbar,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add } from 'ionicons/icons';
import { Subject, of } from 'rxjs';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  map,
  startWith,
  switchMap,
} from 'rxjs/operators';
import type { GameCatalogResult } from '../core/models/game.models';
import type { SeriesGameSnapshot } from '../core/models/series.models';
import { SeriesService } from '../core/services/series.service';
import {
  SeriesDataService,
  type SeriesLibrarySnapshot,
  resolveSeriesEntryCoverUrl,
} from './series-data.service';
import { getSeriesEntryLibraryLabel, getSeriesGameTypeLabel } from './series-status-display';

addIcons({ add });

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'results'; items: GameCatalogResult[] };

/** Search IGDB games and add them to a series list; stays open so several can be added. */
@Component({
  selector: 'app-series-add-game',
  templateUrl: './series-add-game.component.html',
  styleUrls: ['./series-add-game.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Modal content needs ion-page so the header and a full-height ion-content lay out.
  host: { class: 'ion-page' },
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonSearchbar,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
    IonNote,
    IonIcon,
    IonSpinner,
  ],
})
export class SeriesAddGameComponent implements OnInit {
  @Input({ required: true }) listId = '';
  /** Games already in the list, hidden ones included. */
  @Input() existingGameIds: ReadonlySet<string> = new Set();
  /** The user's library, so a game they own shows its library cover, as on the timeline. */
  @Input() library: SeriesLibrarySnapshot = {
    index: new Map(),
    targets: new Map(),
    identities: new Map(),
  };
  @Output() readonly dismissed = new EventEmitter<void>();

  private readonly seriesDataService = inject(SeriesDataService);
  private readonly seriesService = inject(SeriesService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly query$ = new Subject<string>();

  search: SearchState = { kind: 'idle' };

  ngOnInit(): void {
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
          return this.seriesDataService.searchGames(query).pipe(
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

  isInList(game: GameCatalogResult): boolean {
    return this.existingGameIds.has(game.igdbGameId);
  }

  getCoverUrl(game: GameCatalogResult): string {
    return resolveSeriesEntryCoverUrl(game, this.library) ?? 'assets/icon/placeholder.png';
  }

  getDetailLabel(game: GameCatalogResult): string {
    const libraryInfo = this.library.index.get(game.igdbGameId);
    const parts = [
      game.releaseYear !== null ? String(game.releaseYear) : 'TBA',
      getSeriesGameTypeLabel(game.gameType),
      // Only owned games are marked: "Not in library" on every other result would be noise.
      libraryInfo ? getSeriesEntryLibraryLabel(libraryInfo) : null,
    ];
    return parts.filter((part): part is string => part !== null).join(' · ');
  }

  add(game: GameCatalogResult): void {
    if (this.isInList(game)) {
      return;
    }
    this.seriesService.addGame(this.listId, game.igdbGameId, buildSeriesGameSnapshot(game));
  }
}

export function buildSeriesGameSnapshot(game: GameCatalogResult): SeriesGameSnapshot {
  const options =
    game.platformOptions && game.platformOptions.length > 0
      ? game.platformOptions
      : game.platforms.map((name) => ({ id: null, name }));
  return {
    title: game.title,
    coverUrl: game.coverUrl,
    releaseDate: game.releaseDate,
    gameType: game.gameType ?? null,
    platforms: options.map((option) => ({ igdbId: option.id, name: option.name })),
  };
}
