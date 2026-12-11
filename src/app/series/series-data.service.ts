import { Injectable, inject } from '@angular/core';
import { BehaviorSubject, Observable, combineLatest, defer, firstValueFrom, of } from 'rxjs';
import {
  catchError,
  distinctUntilChanged,
  map,
  shareReplay,
  startWith,
  switchMap,
} from 'rxjs/operators';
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
import { CopySettingsService } from '../core/services/copy-settings.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import {
  SeriesService,
  getSeriesListDisplayName,
  seriesListHasGame,
} from '../core/services/series.service';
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
  /**
   * Games IGDB added to the series since the user last opened the list; empty until the list was
   * opened once, and for a custom list.
   */
  newGameIds: ReadonlySet<string>;
}

export type SeriesLibraryIdentity = Pick<GameEntry, 'igdbGameId' | 'platformIgdbId'>;

export interface SeriesLibrarySnapshot {
  index: Map<string, SeriesLibraryGameInfo>;
  targets: Map<string, SeriesLibraryTarget>;
  /** Every library entry of each game, Collection and Wishlist, as the timeline counts them. */
  identities: Map<string, SeriesLibraryIdentity[]>;
}

/** Where a game sits in one of the user's lists, for the Series section of game detail. */
export interface GameSeriesRow {
  listId: string;
  name: string;
  state: 'loading' | 'error' | 'ready';
  /** 1-based, among the list's shown games; null when the game is hidden or not in the list. */
  position: number | null;
  /** The list's shown games. */
  total: number;
  hidden: boolean;
  previousTitle: string | null;
  nextTitle: string | null;
}

export interface GameSeriesInfo {
  tracked: GameSeriesRow[];
  /** The game's IGDB series that aren't tracked yet. */
  untracked: SeriesSummary[];
}

/**
 * Combines the user's series lists, IGDB's games for each series, the library and the timeline's
 * own statuses into timelines. IGDB series are cached for the session (the server caches them too).
 */
@Injectable({ providedIn: 'root' })
export class SeriesDataService {
  private readonly igdbProxyService = inject(IgdbProxyService);
  private readonly gameShelfService = inject(GameShelfService);
  private readonly copySettings = inject(CopySettingsService);
  private readonly seriesService = inject(SeriesService);
  private readonly catalogCache = new Map<number, Observable<CatalogState>>();
  private readonly catalogReload$ = new BehaviorSubject<void>(undefined);

  /** Every Collection and Wishlist entry, one per platform; shared, so subscribers reuse one watch. */
  readonly libraryGames$: Observable<GameEntry[]> = combineLatest([
    this.gameShelfService.watchList('collection'),
    this.gameShelfService.watchList('wishlist'),
  ]).pipe(
    map(([collection, wishlist]) => [...collection, ...wishlist]),
    shareReplay({ bufferSize: 1, refCount: true })
  );

  readonly library$: Observable<SeriesLibrarySnapshot> = combineLatest([
    this.libraryGames$,
    // Every sync re-reads the setting into a new array: only a real change rebuilds the library.
    this.copySettings.manualOnlyPlatformIds$.pipe(
      distinctUntilChanged(
        (previous, current) =>
          previous.length === current.length && previous.every((id, i) => id === current[i])
      )
    ),
  ]).pipe(
    map(([games, manualOnlyPlatformIds]) => buildLibrarySnapshot(games, manualOnlyPlatformIds)),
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

  /** One IGDB game with its full details, for a timeline game outside the library. */
  getGame(igdbGameId: string): Observable<GameCatalogResult> {
    return this.igdbProxyService.getGameById(igdbGameId);
  }

  /**
   * The lists that have a game and where it sits in each, plus its IGDB series not tracked yet.
   * Only the lists that have the game load their IGDB series.
   */
  watchGameSeries(
    igdbGameId: string,
    collectionIds: readonly number[]
  ): Observable<GameSeriesInfo> {
    const lists$ = this.seriesService.lists$;
    const tracked$ = lists$.pipe(
      map((lists) => lists.filter((list) => seriesListHasGame(list, igdbGameId, collectionIds))),
      distinctUntilChanged(
        (previous, next) =>
          previous.length === next.length && previous.every((list, index) => list === next[index])
      ),
      switchMap((lists) =>
        lists.length === 0
          ? of([] as SeriesOverview[])
          : combineLatest(lists.map((list) => this.watchOverview(list)))
      ),
      map((overviews) => overviews.map((overview) => buildGameSeriesRow(overview, igdbGameId)))
    );
    const summaries$ =
      collectionIds.length === 0
        ? of([] as SeriesSummary[])
        : defer(() => this.igdbProxyService.lookupSeries(collectionIds)).pipe(
            catchError(() => of([] as SeriesSummary[])),
            startWith([] as SeriesSummary[]),
            shareReplay({ bufferSize: 1, refCount: true })
          );
    const untracked$ = combineLatest([summaries$, lists$]).pipe(
      map(([summaries, lists]) => {
        const trackedIds = new Set(lists.map((list) => list.igdbCollectionId));
        return summaries.filter((summary) => !trackedIds.has(summary.igdbCollectionId));
      })
    );
    return combineLatest([tracked$, untracked$]).pipe(
      map(([tracked, untracked]) => ({ tracked, untracked }))
    );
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
        const newGameIds =
          catalog === null || loading || error || list.seenGameIds === null
            ? NO_GAME_IDS
            : findNewGameIds(catalog, list.seenGameIds);
        return {
          list,
          name: getSeriesListDisplayName(list),
          timeline,
          loading,
          error,
          newGameIds,
        };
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

const NO_GAME_IDS: ReadonlySet<string> = new Set();

function findNewGameIds(
  catalog: SeriesCatalog,
  seenGameIds: readonly string[]
): ReadonlySet<string> {
  const seen = new Set(seenGameIds);
  const ids = catalog.games.map((game) => game.igdbGameId).filter((id) => !seen.has(id));
  return ids.length === 0 ? NO_GAME_IDS : new Set(ids);
}

/** New games the list shows, for the Series tab's count. */
export function countNewSeriesGames(overview: SeriesOverview): number {
  if (overview.newGameIds.size === 0) {
    return 0;
  }
  return (
    overview.timeline?.entries.filter(
      (entry) => entry.visible && overview.newGameIds.has(entry.igdbGameId)
    ).length ?? 0
  );
}

export function buildGameSeriesRow(overview: SeriesOverview, igdbGameId: string): GameSeriesRow {
  const row: GameSeriesRow = {
    listId: overview.list.id,
    name: overview.name,
    state: overview.loading ? 'loading' : overview.error ? 'error' : 'ready',
    position: null,
    total: 0,
    hidden: false,
    previousTitle: null,
    nextTitle: null,
  };
  const entries = overview.timeline?.entries ?? [];
  const shown = entries.filter((entry) => entry.visible);
  const index = shown.findIndex((entry) => entry.igdbGameId === igdbGameId);
  row.total = shown.length;
  if (index === -1) {
    row.hidden = entries.some((entry) => entry.igdbGameId === igdbGameId);
    return row;
  }
  row.position = index + 1;
  row.previousTitle = index > 0 ? shown[index - 1].title : null;
  row.nextTitle = index < shown.length - 1 ? shown[index + 1].title : null;
  return row;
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
  | 'copies'
  | 'sourceCopies'
  | 'customPlatformIgdbId'
>;

function buildLibrarySnapshot(
  games: readonly LibraryGame[],
  manualOnlyPlatformIds: readonly number[]
): SeriesLibrarySnapshot {
  const targets = new Map<string, SeriesLibraryTarget>();
  const identities = new Map<string, SeriesLibraryIdentity[]>();
  for (const game of games) {
    identities.set(game.igdbGameId, [
      ...(identities.get(game.igdbGameId) ?? []),
      { igdbGameId: game.igdbGameId, platformIgdbId: game.platformIgdbId },
    ]);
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
  return {
    index: indexLibraryForSeries(games, manualOnlyPlatformIds),
    targets,
    identities,
  };
}
