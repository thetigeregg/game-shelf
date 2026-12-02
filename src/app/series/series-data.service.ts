import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable, combineLatest, firstValueFrom, of } from 'rxjs';
import { catchError, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import { IgdbProxyService } from '../core/api/igdb-proxy.service';
import type { GameCatalogResult, GameEntry, ListType } from '../core/models/game.models';
import type {
  SeriesCatalog,
  SeriesList,
  SeriesPlatform,
  SeriesSummary,
  SeriesTimeline,
  SeriesTimelineEntry,
} from '../core/models/series.models';
import { buildThumbImageUrl } from '../core/utils/image-url.utils';
import { GameShelfService } from '../core/services/game-shelf.service';
import { SeriesService, getSeriesListDisplayName } from '../core/services/series.service';
import {
  type SeriesLibraryGameInfo,
  buildSeriesTimeline,
  indexLibraryForSeries,
} from '../core/utils/series-timeline.util';
import {
  type SeriesSuggestion,
  countLibrarySeries,
  mergeSeriesSuggestions,
} from './series-suggestions';

type CatalogState = SeriesCatalog | 'loading' | 'error';

/** Where tapping a game opens its detail: its library entry, preferring Collection. */
export interface SeriesLibraryTarget {
  listType: ListType;
  platformIgdbId: number;
  /** The entry's own cover (custom first), so the timeline matches the list row. */
  coverUrl: string | null;
  /** Platforms the game is on in that list; unordered, the timeline sorts them for display. */
  platforms: SeriesPlatform[];
}

export interface SeriesOverview {
  list: SeriesList;
  name: string;
  /** Null while IGDB's games for the series load, or when they failed to load. */
  timeline: SeriesTimeline | null;
  loading: boolean;
  error: boolean;
}

export interface SeriesLibrarySnapshot {
  index: Map<string, SeriesLibraryGameInfo>;
  targets: Map<string, SeriesLibraryTarget>;
}

/**
 * Combines the user's series lists, IGDB's games for each series, the library and the timeline's
 * own statuses into timelines. IGDB series are cached for the session (the server caches them too).
 */
@Injectable({ providedIn: 'root' })
export class SeriesDataService {
  private readonly igdbProxyService = inject(IgdbProxyService);
  private readonly gameShelfService = inject(GameShelfService);
  private readonly seriesService = inject(SeriesService);
  private readonly catalogCache = new Map<number, Observable<CatalogState>>();
  private readonly catalogReload$ = new BehaviorSubject<void>(undefined);

  private readonly libraryGames$: Observable<GameEntry[]> = combineLatest([
    this.gameShelfService.watchList('collection'),
    this.gameShelfService.watchList('wishlist'),
  ]).pipe(map(([collection, wishlist]) => [...collection, ...wishlist]));

  readonly library$: Observable<SeriesLibrarySnapshot> = this.libraryGames$.pipe(
    map((games) => buildLibrarySnapshot(games)),
    shareReplay({ bufferSize: 1, refCount: true })
  );

  /**
   * Untracked series of Collection and Wishlist games, most library games first. One IGDB lookup
   * per call, for the moment the picker opens.
   */
  async loadSuggestions(): Promise<SeriesSuggestion[]> {
    const games = await firstValueFrom(this.libraryGames$);
    const tracked = new Set(
      this.seriesService
        .listLists()
        .map((list) => list.igdbCollectionId)
        .filter((id): id is number => id !== null)
    );
    const counts = countLibrarySeries(games, tracked);
    const summaries = await firstValueFrom(
      this.igdbProxyService.lookupSeries(counts.map((count) => count.igdbCollectionId))
    );
    return mergeSeriesSuggestions(counts, summaries);
  }

  searchSeries(query: string): Observable<SeriesSummary[]> {
    return this.igdbProxyService.searchSeries(query);
  }

  searchGames(query: string): Observable<GameCatalogResult[]> {
    return this.igdbProxyService.searchGames(query);
  }

  watchOverviews(): Observable<SeriesOverview[]> {
    return this.seriesService.lists$.pipe(
      switchMap((lists) =>
        lists.length === 0
          ? of([] as SeriesOverview[])
          : combineLatest(lists.map((list) => this.watchOverview(list)))
      )
    );
  }

  /** Null once the list no longer exists (deleted here or on another device). */
  watchList(id: string): Observable<SeriesOverview | null> {
    return this.seriesService.lists$.pipe(
      map((lists) => lists.find((list) => list.id === id) ?? null),
      switchMap((list) => (list ? this.watchOverview(list) : of(null)))
    );
  }

  /** Fetches an IGDB series again, e.g. after it failed to load. */
  reloadCatalog(igdbCollectionId: number): void {
    this.catalogCache.delete(igdbCollectionId);
    this.catalogReload$.next();
  }

  private watchOverview(list: SeriesList): Observable<SeriesOverview> {
    const igdbCollectionId = list.igdbCollectionId;
    const catalog$: Observable<CatalogState | null> =
      igdbCollectionId === null
        ? of(null)
        : this.catalogReload$.pipe(switchMap(() => this.getCatalog(igdbCollectionId)));

    return combineLatest([catalog$, this.library$, this.seriesService.timelineStatuses$]).pipe(
      map(([catalog, library, timelineStatuses]) => {
        const loading = catalog === 'loading';
        const error = catalog === 'error';
        const timeline =
          loading || error
            ? null
            : buildSeriesTimeline({
                list,
                catalog,
                library: library.index,
                timelineStatuses,
                now: new Date(),
              });
        return { list, name: getSeriesListDisplayName(list), timeline, loading, error };
      })
    );
  }

  private getCatalog(igdbCollectionId: number): Observable<CatalogState> {
    const cached = this.catalogCache.get(igdbCollectionId);
    if (cached) {
      return cached;
    }

    const catalog$ = this.igdbProxyService.getSeriesById(igdbCollectionId).pipe(
      map((catalog): CatalogState => catalog),
      catchError(() => {
        // Not cached as a failure: the next read (or a retry) fetches it again. Only this
        // request's entry is dropped; a retry may already have replaced it.
        if (this.catalogCache.get(igdbCollectionId) === catalog$) {
          this.catalogCache.delete(igdbCollectionId);
        }
        return of('error' as const);
      }),
      startWith('loading' as const),
      shareReplay({ bufferSize: 1, refCount: false })
    );
    this.catalogCache.set(igdbCollectionId, catalog$);
    return catalog$;
  }

  getLibraryTarget(library: SeriesLibrarySnapshot, igdbGameId: string): SeriesLibraryTarget | null {
    return library.targets.get(igdbGameId) ?? null;
  }
}

/**
 * A row cover for a timeline game: the library entry's cover when it has one (custom, or the
 * IGDB/TheGamesDB cover picked for its platform), else IGDB's; null when there is none.
 */
export function resolveSeriesEntryCoverUrl(
  entry: Pick<SeriesTimelineEntry, 'igdbGameId' | 'coverUrl'>,
  library: SeriesLibrarySnapshot
): string | null {
  const libraryCover = library.targets.get(entry.igdbGameId)?.coverUrl ?? null;
  return buildThumbImageUrl(libraryCover ?? entry.coverUrl, environment.gameApiBaseUrl);
}

type LibraryGame = Pick<
  GameEntry,
  | 'igdbGameId'
  | 'platformIgdbId'
  | 'platform'
  | 'status'
  | 'listType'
  | 'coverUrl'
  | 'customCoverUrl'
>;

function buildLibrarySnapshot(games: readonly LibraryGame[]): SeriesLibrarySnapshot {
  const targets = new Map<string, SeriesLibraryTarget>();
  for (const game of games) {
    const existing = targets.get(game.igdbGameId);
    const platform: SeriesPlatform = { igdbId: game.platformIgdbId, name: game.platform };
    if (!existing || (existing.listType === 'wishlist' && game.listType === 'collection')) {
      targets.set(game.igdbGameId, {
        listType: game.listType,
        platformIgdbId: game.platformIgdbId,
        coverUrl: game.customCoverUrl ?? game.coverUrl,
        platforms: [platform],
      });
    } else if (
      existing.listType === game.listType &&
      !existing.platforms.some((known) => known.igdbId === platform.igdbId)
    ) {
      existing.platforms.push(platform);
    }
  }
  return { index: indexLibraryForSeries(games), targets };
}
