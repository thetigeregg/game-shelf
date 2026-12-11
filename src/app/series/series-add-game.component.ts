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
  IonSegment,
  IonSegmentButton,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add } from 'ionicons/icons';
import { BehaviorSubject, type Observable, combineLatest, defer, of } from 'rxjs';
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
import { PreferenceStorageService } from '../core/storage/preference-storage.service';
import {
  SeriesDataService,
  type SeriesLibrarySnapshot,
  resolveSeriesEntryCoverUrl,
} from './series-data.service';
import { searchSeriesLibrary } from './series-library-search';
import { getSeriesEntryLibraryLabel, getSeriesGameTypeLabel } from './series-status-display';

addIcons({ add });

/** Where the modal looks for games: all of IGDB, or the user's Collection and Wishlist. */
export type SeriesAddGameSource = 'igdb' | 'library';

export const SERIES_ADD_GAME_SOURCE_STORAGE_KEY = 'game-shelf:series-add-game-source';

type SearchState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'error' }
  /** `hiddenCount`: library matches left out past the result limit. */
  | { kind: 'results'; items: GameCatalogResult[]; hiddenCount: number };

/**
 * Search IGDB, or the user's library, for games to add to a series list; stays open so several
 * can be added. The source picked last is remembered on the device.
 */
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
    IonSegment,
    IonSegmentButton,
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
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  // Behavior subjects, so switching source searches the current query again.
  private readonly query$ = new BehaviorSubject<string>('');
  private readonly source$ = new BehaviorSubject<SeriesAddGameSource>(this.readStoredSource());

  search: SearchState = { kind: 'idle' };

  get source(): SeriesAddGameSource {
    return this.source$.value;
  }

  ngOnInit(): void {
    const query$ = this.query$.pipe(map((query) => query.trim()));
    this.source$
      .pipe(
        switchMap((source) =>
          source === 'library' ? this.searchLibrary(query$) : this.searchIgdb(query$)
        ),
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

  onSourceChange(value: unknown): void {
    if ((value !== 'igdb' && value !== 'library') || value === this.source) {
      return;
    }
    this.search = { kind: 'idle' };
    this.source$.next(value);
    try {
      this.preferenceStorage.setItem(SERIES_ADD_GAME_SOURCE_STORAGE_KEY, value);
    } catch {
      // Unavailable storage only means the choice isn't remembered.
    }
  }

  getEmptyResultsLabel(): string {
    if (this.source === 'igdb') {
      return 'No games match that search.';
    }
    return this.query$.value.trim().length > 0
      ? 'No collection or wishlist games match that search.'
      : 'No collection or wishlist games left to add.';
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
      // Only library games are marked: "Not in library" on every other result would be noise.
      libraryInfo ? getSeriesEntryLibraryLabel(libraryInfo) : null,
    ];
    return parts.filter((part): part is string => part !== null).join(' · ');
  }

  private searchIgdb(query$: Observable<string>): Observable<SearchState> {
    return query$.pipe(
      debounceTime(300),
      // A repeat of the last query is dropped, except after an error, so it can be retried.
      distinctUntilChanged((previous, next) => previous === next && this.search.kind !== 'error'),
      switchMap((query) => {
        if (query.length < 2) {
          return of<SearchState>({ kind: 'idle' });
        }
        return this.seriesDataService.searchGames(query).pipe(
          map((items): SearchState => ({ kind: 'results', items, hiddenCount: 0 })),
          catchError(() => of<SearchState>({ kind: 'error' })),
          startWith<SearchState>({ kind: 'loading' })
        );
      })
    );
  }

  /**
   * Local, so no debounce, and an empty query lists the whole library. Games already in the list
   * when the source is picked are left out; ones added meanwhile stay, marked "In list", through
   * later searches and library changes.
   */
  private searchLibrary(query$: Observable<string>): Observable<SearchState> {
    return defer(() => {
      const excludedGameIds = this.existingGameIds;
      return combineLatest([
        query$.pipe(distinctUntilChanged()),
        this.seriesDataService.libraryGames$,
      ]).pipe(
        map(([query, games]): SearchState => {
          const { items, total } = searchSeriesLibrary(games, query, excludedGameIds);
          return { kind: 'results', items, hiddenCount: total - items.length };
        })
      );
    });
  }

  private readStoredSource(): SeriesAddGameSource {
    try {
      const stored = this.preferenceStorage.getItem(SERIES_ADD_GAME_SOURCE_STORAGE_KEY);
      return stored === 'library' ? 'library' : 'igdb';
    } catch {
      return 'igdb';
    }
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
