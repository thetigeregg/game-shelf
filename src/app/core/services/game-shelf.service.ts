import { Injectable, inject } from '@angular/core';
import { merge, Observable, Subject, firstValueFrom, from, of } from 'rxjs';
import { catchError, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { GAME_REPOSITORY, GameRepository } from '../data/game-repository';
import { GAME_SEARCH_API, GameSearchApi } from '../api/game-search-api';
import {
  GameCatalogPlatformOption,
  GameCatalogResult,
  GameEntry,
  GameGroupByField,
  GameListFilters,
  GameListView,
  HltbCompletionTimes,
  HltbMatchCandidate,
  PriceMatchCandidate,
  PriceSource,
  MetacriticMatchCandidate,
  ReviewMatchCandidate,
  ReviewScoreResult,
  GamePriority,
  GameRating,
  GameStatus,
  GameTag,
  ListType,
  Tag,
  TagChanges,
  TagSummary,
} from '../models/game.models';
import { SyncEventsService } from './sync-events.service';
import { PlatformOrderService } from './platform-order.service';
import { environment } from '../../../environments/environment';
import { DebugLogService } from './debug-log.service';
import { ImageCacheService } from './image-cache.service';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import {
  CLIENT_WRITE_TOKEN_HEADER_NAME,
  ClientWriteAuthService,
} from './client-write-auth.service';
import {
  hasCompletionTimes,
  normalizeGameId,
  normalizePlatform,
  normalizePlatformIgdbId,
  normalizeRating,
  normalizeTagColor,
  normalizeTagIds,
  normalizeTheGamesDbUrl,
} from './game-shelf-normalization';
import {
  effectivePlatformIgdbId,
  locationFitsPlatform,
  normalizeGameCopies,
} from '../data/game-copies';
import { CopySettingsService } from './copy-settings.service';
import { isGameOnDiscount } from '../utils/game-filter-utils';
import { pickLibraryStatus } from '../utils/series-timeline.util';
import { SeriesService } from './series.service';

export interface GameStatusChange {
  /** Each game once, however many of its entries changed. */
  games: Pick<GameEntry, 'igdbGameId' | 'collectionIds'>[];
  status: GameStatus | null;
}

interface SteamPriceLookupApi {
  lookupSteamPrice(
    igdbGameId: string,
    platformIgdbId: number,
    countryCode?: string,
    steamAppId?: number | null
  ): Observable<unknown>;
}

interface SteamPriceLookupResult {
  status?: string;
  bestPrice?: {
    amount?: number | null;
    currency?: string | null;
    initialAmount?: number | null;
    discountPercent?: number | null;
    isFree?: boolean | null;
    url?: string | null;
  } | null;
}

interface StoreSearchLookupResult {
  status?: string;
  bestPrice?: {
    title?: string | null;
    amount?: number | null;
    currency?: string | null;
    regularAmount?: number | null;
    discountPercent?: number | null;
    isFree?: boolean | null;
    url?: string | null;
  } | null;
  candidates?: Array<{
    title?: string | null;
    amount?: number | null;
    currency?: string | null;
    regularAmount?: number | null;
    discountPercent?: number | null;
    isFree?: boolean | null;
    url?: string | null;
    score?: number | null;
    imageUrl?: string | null;
  }> | null;
}

interface PlayStationStoreLookupApi {
  lookupPlayStationStorePrice(
    igdbGameId: string,
    platformIgdbId: number,
    query?: { title?: string | null; productId?: string | null }
  ): Observable<unknown>;
  lookupPlayStationStoreCandidates(
    igdbGameId: string,
    platformIgdbId: number,
    title: string
  ): Observable<unknown>;
}

interface NintendoEshopLookupApi {
  lookupNintendoEshopPrice(
    igdbGameId: string,
    platformIgdbId: number,
    query?: { title?: string | null; nsuid?: string | null }
  ): Observable<unknown>;
  lookupNintendoEshopCandidates(
    igdbGameId: string,
    platformIgdbId: number,
    title: string
  ): Observable<unknown>;
}

/** Sources whose price comes from a store search, answered in the same shape. */
type StoreSearchPriceSource = 'playstation_store' | 'nintendo_eshop';

interface UnifiedPriceSnapshot {
  source: PriceSource;
  amount: number | null;
  currency: string | null;
  regularAmount: number | null;
  discountPercent: number | null;
  isFree: boolean | null;
  url: string | null;
  fetchedAt: string;
}

interface GameIdentity {
  igdbGameId: string;
  platformIgdbId: number;
}

interface AddGameOptions {
  enrichInBackground?: boolean;
  refreshPricingInBackground?: boolean;
}

/** The rematched entry, and the copies not carried over because their location can't hold it. */
export interface RematchResult {
  entry: GameEntry;
  droppedCopyLocationIds: string[];
}

@Injectable({ providedIn: 'root' })
export class GameShelfService {
  private static readonly LEGACY_CUSTOM_COVER_MIGRATION_DONE_STORAGE_KEY =
    'game-shelf:legacy-custom-cover-migration:v1';
  private static readonly IGDB_ID_QUERY_PATTERN = /^igdb:\s*(\d+)$/i;
  private static readonly IGDB_COVER_PLATFORM_IGDB_IDS = new Set<number>([
    6, 34, 39, 47, 48, 49, 82, 130, 163, 165, 167, 169, 390, 472, 508,
  ]);
  private static readonly IGDB_COVER_MIGRATION_DONE_STORAGE_KEY =
    'game-shelf:igdb-cover-migration:v3';
  private static readonly IGDB_COVER_MIGRATION_PLATFORM_IGDB_IDS =
    GameShelfService.IGDB_COVER_PLATFORM_IGDB_IDS;
  private static readonly IGDB_COVER_PLATFORM_NAMES = new Set<string>([
    'pc',
    'windows',
    'microsoft windows',
    'pc (microsoft windows)',
    'android',
    'ios',
    'virtual console',
    'playstation 4',
    'xbox one',
    'web browser',
    'nintendo switch',
    'steamvr',
    'playstation vr',
    'visionos',
    'playstation 5',
    'xbox series x|s',
    'playstation vr2',
    'nintendo switch 2',
  ]);
  /** PS4 and PS5, priced from the PlayStation Store. */
  static readonly PLAYSTATION_STORE_SUPPORTED_PLATFORM_IGDB_IDS: ReadonlySet<number> = new Set([
    48, 167,
  ]);
  /** Switch and Switch 2, priced from the Nintendo eShop. */
  static readonly NINTENDO_ESHOP_SUPPORTED_PLATFORM_IGDB_IDS: ReadonlySet<number> = new Set([
    130, 508,
  ]);
  private static readonly STEAM_SUPPORTED_PLATFORM_IGDB_IDS = new Set<number>([6]);
  private static readonly PRICE_SUPPORTED_PLATFORM_IGDB_IDS = new Set<number>([
    ...GameShelfService.STEAM_SUPPORTED_PLATFORM_IGDB_IDS,
    ...GameShelfService.PLAYSTATION_STORE_SUPPORTED_PLATFORM_IGDB_IDS,
    ...GameShelfService.NINTENDO_ESHOP_SUPPORTED_PLATFORM_IGDB_IDS,
  ]);

  /**
   * Platforms whose price comes from a store search with several candidates to pick from (the
   * PlayStation Store and Nintendo eShop), unlike Steam, which prices one app directly.
   */
  static hasPriceCandidates(platformIgdbId: number): boolean {
    return GameShelfService.resolveStoreSearchPriceSource(platformIgdbId) !== null;
  }

  /** The store a platform's prices come from by search, or null for Steam and unpriced ones. */
  static resolveStoreSearchPriceSource(platformIgdbId: number): StoreSearchPriceSource | null {
    if (GameShelfService.PLAYSTATION_STORE_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)) {
      return 'playstation_store';
    }
    return GameShelfService.NINTENDO_ESHOP_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)
      ? 'nintendo_eshop'
      : null;
  }
  private readonly listRefresh$ = new Subject<void>();
  private readonly watchListCache = new Map<ListType, Observable<GameEntry[]>>();
  private readonly watchTagsCache: { observable?: Observable<TagSummary[]> } = {};
  private readonly watchViewsCache = new Map<ListType, Observable<GameListView[]>>();
  private readonly syncEvents = inject(SyncEventsService);
  private readonly repository: GameRepository = inject(GAME_REPOSITORY);
  private readonly searchApi: GameSearchApi = inject(GAME_SEARCH_API);
  private readonly platformOrderService = inject(PlatformOrderService);
  private readonly imageCacheService = inject(ImageCacheService);
  private readonly debugLogService = inject(DebugLogService);
  private readonly clientWriteAuthService = inject(ClientWriteAuthService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly seriesService = inject(SeriesService);
  private readonly copySettings = inject(CopySettingsService);
  private readonly statusChangesSubject = new Subject<GameStatusChange>();

  /** Statuses the user set on library games on this device (not ones synced from others). */
  readonly statusChanges$: Observable<GameStatusChange> = this.statusChangesSubject.asObservable();

  watchList(listType: ListType): Observable<GameEntry[]> {
    const cached = this.watchListCache.get(listType);
    if (cached) {
      return cached;
    }

    const observable = merge(this.listRefresh$, this.syncEvents.changed$).pipe(
      startWith(undefined),
      switchMap(() =>
        from(this.loadGamesWithTags(listType)).pipe(
          catchError((error: unknown) => {
            this.debugLogService.error('game-shelf.watch-list.load_failed', { listType, error });
            return of([] as GameEntry[]);
          })
        )
      ),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.watchListCache.set(listType, observable);
    return observable;
  }

  watchTags(): Observable<TagSummary[]> {
    if (this.watchTagsCache.observable) {
      return this.watchTagsCache.observable;
    }

    const observable = merge(this.listRefresh$, this.syncEvents.changed$).pipe(
      startWith(undefined),
      switchMap(() =>
        from(this.loadTagSummaries()).pipe(
          catchError((error: unknown) => {
            this.debugLogService.error('game-shelf.watch-tags.load_failed', { error });
            return of([] as TagSummary[]);
          })
        )
      ),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.watchTagsCache.observable = observable;
    return observable;
  }

  watchViews(listType: ListType): Observable<GameListView[]> {
    const cached = this.watchViewsCache.get(listType);
    if (cached) {
      return cached;
    }

    const observable = merge(this.listRefresh$, this.syncEvents.changed$).pipe(
      startWith(undefined),
      switchMap(() =>
        from(this.repository.listViews(listType)).pipe(
          catchError((error: unknown) => {
            this.debugLogService.error('game-shelf.watch-views.load_failed', { listType, error });
            return of([] as GameListView[]);
          })
        )
      ),
      shareReplay({ bufferSize: 1, refCount: true })
    );
    this.watchViewsCache.set(listType, observable);
    return observable;
  }

  async listTags(): Promise<Tag[]> {
    return this.repository.listTags();
  }

  async listLibraryGames(): Promise<GameEntry[]> {
    const [games, tags] = await Promise.all([
      this.repository.listAll(),
      this.repository.listTags(),
    ]);

    return this.attachTags(games, tags);
  }

  searchGames(query: string, platformIgdbId?: number | null): Observable<GameCatalogResult[]> {
    const normalized = query.trim();
    const directLookupId = this.parseIgdbIdSearchQuery(normalized);

    if (directLookupId !== null) {
      return this.searchApi.getGameById(directLookupId).pipe(map((result) => [result]));
    }

    if (normalized.length < 2) {
      return of([]);
    }

    return this.searchApi.searchGames(normalized, platformIgdbId);
  }

  private parseIgdbIdSearchQuery(query: string): string | null {
    const match = GameShelfService.IGDB_ID_QUERY_PATTERN.exec(query);
    return match ? match[1] : null;
  }

  listSearchPlatforms(): Observable<GameCatalogPlatformOption[]> {
    return this.searchApi
      .listPlatforms()
      .pipe(map((platforms) => this.platformOrderService.sortPlatformOptions(platforms)));
  }

  searchHltbCandidates(
    title: string,
    releaseYear?: number | null,
    platform?: string | null
  ): Observable<HltbMatchCandidate[]> {
    const normalized = title.trim();

    if (normalized.length < 2) {
      return of([]);
    }

    return this.searchApi.lookupCompletionTimeCandidates(normalized, releaseYear, platform);
  }

  searchMetacriticCandidates(
    title: string,
    releaseYear?: number | null,
    platform?: string | null,
    platformIgdbId?: number | null
  ): Observable<MetacriticMatchCandidate[]> {
    return this.searchReviewCandidates(title, releaseYear, platform, platformIgdbId).pipe(
      map((candidates) =>
        candidates.map((candidate) => ({
          title: candidate.title,
          releaseYear: candidate.releaseYear,
          platform: candidate.platform,
          metacriticScore: candidate.reviewScore,
          metacriticUrl: candidate.reviewUrl,
          ...(candidate.imageUrl ? { imageUrl: candidate.imageUrl } : {}),
        }))
      )
    );
  }

  searchReviewCandidates(
    title: string,
    releaseYear?: number | null,
    platform?: string | null,
    platformIgdbId?: number | null
  ): Observable<ReviewMatchCandidate[]> {
    const normalized = title.trim();

    if (normalized.length < 2) {
      return of([]);
    }

    const reviewLookup = (this.searchApi as Partial<GameSearchApi>).lookupReviewCandidates;

    if (typeof reviewLookup === 'function') {
      return reviewLookup.call(this.searchApi, normalized, releaseYear, platform, platformIgdbId);
    }

    return this.searchApi
      .lookupMetacriticCandidates(normalized, releaseYear, platform, platformIgdbId)
      .pipe(
        map((candidates) =>
          candidates.map((candidate) => ({
            ...candidate,
            reviewScore: candidate.metacriticScore,
            reviewUrl: candidate.metacriticUrl,
            reviewSource: 'metacritic',
            mobyScore: null,
            mobygamesGameId: null,
          }))
        )
      );
  }

  async addGame(
    result: GameCatalogResult,
    listType: ListType,
    options: AddGameOptions = {}
  ): Promise<GameEntry> {
    const normalizedGameId = normalizeGameId(result.igdbGameId);
    const normalizedPlatformIgdbId = normalizePlatformIgdbId(result.platformIgdbId);
    const normalizedPlatform = normalizePlatform(result.platform);
    const { enrichInBackground = true, refreshPricingInBackground = true } = options;
    const normalizedCatalog: GameCatalogResult = {
      ...result,
      igdbGameId: normalizedGameId,
      platform: normalizedPlatform,
      platformIgdbId: normalizedPlatformIgdbId,
    };
    const upserted = await this.repository.upsertFromCatalog(
      {
        ...normalizedCatalog,
      },
      listType
    );
    const entry = await this.applyTimelineStatus(upserted);
    this.listRefresh$.next();
    if (enrichInBackground) {
      void this.enrichCatalogWithMetadataInBackground(normalizedCatalog, listType);
    }
    if (listType === 'wishlist' && refreshPricingInBackground) {
      void this.refreshGamePricingInBackground(normalizedGameId, normalizedPlatformIgdbId);
    }
    return entry;
  }

  async findGameByIdentity(
    igdbGameId: string,
    platformIgdbId: number | null | undefined
  ): Promise<GameEntry | undefined> {
    const normalizedGameId = normalizeGameId(igdbGameId);
    const normalizedPlatform = normalizePlatformIgdbId(platformIgdbId);
    return this.repository.exists(normalizedGameId, normalizedPlatform);
  }

  async moveGame(igdbGameId: string, platformIgdbId: number, targetList: ListType): Promise<void> {
    await this.repository.moveToList(igdbGameId, platformIgdbId, targetList);
    this.listRefresh$.next();
  }

  async setGameTimestamps(
    igdbGameId: string,
    platformIgdbId: number,
    timestamps: {
      createdAt?: string;
      updatedAt?: string;
      enteredCollectionAt?: string | null;
      completedAt?: string | null;
    }
  ): Promise<GameEntry | undefined> {
    const updated = await this.repository.setGameTimestamps(igdbGameId, platformIgdbId, timestamps);

    if (!updated) {
      return undefined;
    }

    this.listRefresh$.next();
    // Callers show the result (the game page), so it carries its tags like other setters'.
    const tags = await this.repository.listTags();
    return this.attachTags([updated], tags)[0];
  }

  async moveGamesToList(games: readonly GameIdentity[], targetList: ListType): Promise<void> {
    let mutatedAny = false;

    try {
      for (const game of games) {
        await this.repository.moveToList(game.igdbGameId, game.platformIgdbId, targetList);
        mutatedAny = true;
      }
    } finally {
      if (mutatedAny) {
        this.listRefresh$.next();
      }
    }
  }

  async removeGame(igdbGameId: string, platformIgdbId: number): Promise<void> {
    const removed = await this.repository.exists(igdbGameId, platformIgdbId);
    await this.repository.remove(igdbGameId, platformIgdbId);
    await this.keepStatusesInTimeline(removed ? [removed] : []);
    this.listRefresh$.next();
  }

  async removeGames(games: readonly GameIdentity[]): Promise<void> {
    let mutatedAny = false;
    const removed: GameEntry[] = [];

    try {
      for (const game of games) {
        const entry = await this.repository.exists(game.igdbGameId, game.platformIgdbId);
        await this.repository.remove(game.igdbGameId, game.platformIgdbId);
        mutatedAny = true;
        if (entry) {
          removed.push(entry);
        }
      }
    } finally {
      if (mutatedAny) {
        await this.keepStatusesInTimeline(removed);
        this.listRefresh$.next();
      }
    }
  }

  /**
   * A game added to the library takes the status a series timeline kept for it (when the new
   * entry has none), and the timeline's copy is cleared: from now on the library status counts.
   */
  private async applyTimelineStatus(entry: GameEntry): Promise<GameEntry> {
    const timelineEntry = this.seriesService.getTimelineStatuses().get(entry.igdbGameId);
    const timelineStatus = timelineEntry?.status;
    if (!timelineStatus) {
      return entry;
    }
    if (entry.status) {
      // Left in place, it would show again once the library status is cleared.
      this.seriesService.setTimelineStatus(entry.igdbGameId, null);
      return entry;
    }
    try {
      let updated = await this.repository.setGameStatus(
        entry.igdbGameId,
        entry.platformIgdbId,
        timelineStatus
      );
      if (!updated) {
        return entry;
      }
      this.seriesService.setTimelineStatus(entry.igdbGameId, null);
      // Setting the status stamped today. A game marked Completed on the timeline was completed
      // when the timeline says; for Replay the timeline has no completion date to give.
      const completedAt = timelineStatus === 'completed' ? timelineEntry.updatedAt : null;
      if ((updated.completedAt ?? null) !== completedAt) {
        updated =
          (await this.repository.setGameTimestamps(entry.igdbGameId, entry.platformIgdbId, {
            completedAt,
          })) ?? updated;
      }
      return updated;
    } catch (error: unknown) {
      this.debugLogService.warn('game-shelf.series-status.carry_over_failed', {
        igdbGameId: entry.igdbGameId,
        error,
      });
      return entry;
    }
  }

  /**
   * When the last library entry of a game a tracked series has is removed, its status is kept as
   * the timeline's own status, so series progress isn't lost.
   */
  private async keepStatusesInTimeline(removed: readonly GameEntry[]): Promise<void> {
    const candidates = removed.filter(
      (entry) =>
        entry.status &&
        this.seriesService.isGameInTrackedList(entry.igdbGameId, entry.collectionIds ?? [])
    );
    if (candidates.length === 0) {
      return;
    }
    try {
      const remainingIds = new Set(
        (await this.repository.listAll()).map((entry) => entry.igdbGameId)
      );
      const statusesByGame = new Map<string, GameStatus[]>();
      for (const entry of candidates) {
        if (entry.status && !remainingIds.has(entry.igdbGameId)) {
          statusesByGame.set(entry.igdbGameId, [
            ...(statusesByGame.get(entry.igdbGameId) ?? []),
            entry.status,
          ]);
        }
      }
      for (const [igdbGameId, statuses] of statusesByGame) {
        const status = pickLibraryStatus(statuses);
        if (status) {
          this.seriesService.setTimelineStatus(igdbGameId, status);
        }
      }
    } catch (error: unknown) {
      this.debugLogService.warn('game-shelf.series-status.keep_failed', { error });
    }
  }

  async rematchGame(
    currentIgdbGameId: string,
    currentPlatformIgdbId: number,
    replacement: GameCatalogResult
  ): Promise<RematchResult> {
    const current = await this.repository.exists(currentIgdbGameId, currentPlatformIgdbId);

    if (!current) {
      throw new Error('Game entry no longer exists.');
    }

    const normalizedGameId = normalizeGameId(replacement.igdbGameId);
    const normalizedPlatformIgdbId = normalizePlatformIgdbId(replacement.platformIgdbId);
    const normalizedPlatform = normalizePlatform(replacement.platform);
    const normalizedReplacement: GameCatalogResult = {
      ...replacement,
      igdbGameId: normalizedGameId,
      platform: normalizedPlatform,
      platformIgdbId: normalizedPlatformIgdbId,
      // Reset manual metadata so it can be regenerated from the selected match.
      hltbMainHours: null,
      hltbMainExtraHours: null,
      hltbCompletionistHours: null,
      reviewScore: null,
      reviewUrl: null,
      reviewSource: null,
      mobyScore: null,
      mobygamesGameId: null,
      metacriticScore: null,
      metacriticUrl: null,
      hltbFetchedAt: null,
      reviewFetchedAt: null,
    };

    const updated = await this.repository.upsertFromCatalog(
      normalizedReplacement,
      current.listType
    );

    const replacementIsDifferentIdentity =
      current.igdbGameId !== normalizedGameId ||
      current.platformIgdbId !== normalizedPlatformIgdbId;

    let withDates = updated;

    if (replacementIsDifferentIdentity) {
      await this.repository.remove(current.igdbGameId, current.platformIgdbId);

      // The replacement row is new, so carry over the original "Date added".
      const next = await this.repository.setGameTimestamps(
        updated.igdbGameId,
        updated.platformIgdbId,
        {
          createdAt: current.createdAt,
          enteredCollectionAt: current.enteredCollectionAt ?? null,
        }
      );
      if (next) {
        withDates = next;
      }
    }

    let withStatus = withDates;

    if (current.status !== null && current.status !== undefined) {
      const next = await this.repository.setGameStatus(
        withStatus.igdbGameId,
        withStatus.platformIgdbId,
        current.status
      );
      if (next) {
        withStatus = next;
      }
    }

    // The new match's date comes from setting the status there (today's date for Completed, none
    // for Replay on a new row); keep the original completion date instead.
    if (
      (withStatus.status === 'completed' || withStatus.status === 'replay') &&
      (current.completedAt ?? null) !== (withStatus.completedAt ?? null)
    ) {
      const next = await this.repository.setGameTimestamps(
        withStatus.igdbGameId,
        withStatus.platformIgdbId,
        { completedAt: current.completedAt ?? null }
      );
      if (next) {
        withStatus = next;
      }
    }

    // Each step starts from the previous one's result, so a skipped step doesn't drop an earlier one.
    let withRating = withStatus;
    if (current.rating !== null && current.rating !== undefined) {
      const next = await this.repository.setGameRating(
        withStatus.igdbGameId,
        withStatus.platformIgdbId,
        current.rating
      );
      if (next) {
        withRating = next;
      }
    }

    let withPriority = withRating;
    if (current.priority !== null && current.priority !== undefined) {
      const next = await this.repository.setGamePriority(
        withRating.igdbGameId,
        withRating.platformIgdbId,
        current.priority
      );
      if (next) {
        withPriority = next;
      }
    }

    let withTags = withPriority;
    const tagIds = normalizeTagIds(current.tagIds);
    if (tagIds.length > 0) {
      const next = await this.repository.setGameTags(
        withPriority.igdbGameId,
        withPriority.platformIgdbId,
        tagIds
      );
      if (next) {
        withTags = next;
      }
    }

    let withNotes = withTags;
    if (typeof current.notes === 'string') {
      const next = await this.repository.setGameNotes(
        withTags.igdbGameId,
        withTags.platformIgdbId,
        current.notes
      );
      if (next) {
        withNotes = next;
      }
    }

    // A custom title and platform are the user's, like status and notes (e.g. a Vita game matched
    // to a PC entry because IGDB doesn't list it on Vita), so they move to the new match. The
    // repository drops either one when the new match already has that title or platform.
    const customizations: {
      title?: string;
      platform?: { name: string; igdbId: number };
    } = {};
    if (typeof current.customTitle === 'string' && current.customTitle.trim().length > 0) {
      customizations.title = current.customTitle;
    }
    if (
      typeof current.customPlatformIgdbId === 'number' &&
      typeof current.customPlatform === 'string' &&
      current.customPlatform.trim().length > 0
    ) {
      customizations.platform = {
        name: current.customPlatform,
        igdbId: current.customPlatformIgdbId,
      };
    }
    let withCustomizations = withNotes;
    if (customizations.title !== undefined || customizations.platform !== undefined) {
      const next = await this.repository.setGameCustomMetadata(
        withNotes.igdbGameId,
        withNotes.platformIgdbId,
        customizations
      );
      if (next) {
        withCustomizations = next;
      }
    }

    // Manual copies belong to the user, not the IGDB match: carry them over with their dates,
    // except at a location that can't hold the platform the game ends up on (a Vita copy on a
    // Switch match). A copy at a deleted location is kept, so it still shows as "Unknown location".
    const locationsById = new Map(
      this.copySettings.getLocations().map((location) => [location.id, location])
    );
    const newPlatformIgdbId = effectivePlatformIgdbId(withCustomizations);
    const droppedCopyLocationIds: string[] = [];
    let withCopies = withCustomizations;
    for (const copy of normalizeGameCopies(current.copies)) {
      const location = locationsById.get(copy.locationId);
      if (location && !locationFitsPlatform(location, newPlatformIgdbId)) {
        droppedCopyLocationIds.push(copy.locationId);
        continue;
      }
      const next = await this.repository.setGameCopy(
        withCopies.igdbGameId,
        withCopies.platformIgdbId,
        copy.locationId,
        true,
        copy.addedAt
      );
      if (next) {
        withCopies = next;
      }
    }

    this.listRefresh$.next();
    void this.enrichCatalogWithMetadataInBackground(normalizedReplacement, current.listType);

    const tags = await this.repository.listTags();
    return { entry: this.attachTags([withCopies], tags)[0], droppedCopyLocationIds };
  }

  async refreshGameMetadata(igdbGameId: string, platformIgdbId: number): Promise<GameEntry> {
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      throw new Error('Game entry no longer exists.');
    }

    const refreshed = await firstValueFrom(this.searchApi.getGameById(igdbGameId));
    const resolvedPlatform = this.resolvePlatformSelection(
      existing.platform,
      existing.platformIgdbId,
      refreshed.platforms,
      refreshed.platformOptions,
      refreshed.platform,
      refreshed.platformIgdbId ?? null
    );

    const updated = await this.repository.upsertFromCatalog(
      {
        ...refreshed,
        igdbGameId: existing.igdbGameId,
        platform: resolvedPlatform.platform,
        platformIgdbId: resolvedPlatform.platformIgdbId,
        coverUrl: existing.coverUrl,
        coverSource: existing.coverSource,
      },
      existing.listType
    );

    this.listRefresh$.next();
    return updated;
  }

  async refreshGameCompletionTimes(igdbGameId: string, platformIgdbId: number): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.hltb.refresh_start', {
      igdbGameId,
      platformIgdbId,
      mode: 'default',
    });
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      this.debugLogService.trace('game_shelf.hltb.refresh_missing_game', {
        igdbGameId,
        platformIgdbId,
      });
      throw new Error('Game entry no longer exists.');
    }

    const lookupTitle =
      typeof existing.hltbMatchQueryTitle === 'string' &&
      existing.hltbMatchQueryTitle.trim().length > 0
        ? existing.hltbMatchQueryTitle.trim()
        : existing.title;
    const lookupReleaseYear =
      Number.isInteger(existing.hltbMatchQueryReleaseYear) &&
      (existing.hltbMatchQueryReleaseYear as number) > 0
        ? (existing.hltbMatchQueryReleaseYear as number)
        : existing.releaseYear;
    const lookupPlatform =
      typeof existing.hltbMatchQueryPlatform === 'string' &&
      existing.hltbMatchQueryPlatform.trim().length > 0
        ? existing.hltbMatchQueryPlatform.trim()
        : existing.platform;
    const preferredHltbGameId =
      existing.hltbMatchLocked === true &&
      Number.isInteger(existing.hltbMatchGameId) &&
      (existing.hltbMatchGameId as number) > 0
        ? (existing.hltbMatchGameId as number)
        : null;
    const preferredHltbUrl =
      existing.hltbMatchLocked === true &&
      typeof existing.hltbMatchUrl === 'string' &&
      existing.hltbMatchUrl.trim().length > 0
        ? existing.hltbMatchUrl.trim()
        : null;

    return this.refreshGameCompletionTimesWithLookup(
      existing,
      lookupTitle,
      lookupReleaseYear,
      lookupPlatform,
      preferredHltbGameId,
      preferredHltbUrl,
      existing.hltbMatchLocked ?? null
    );
  }

  async refreshGameCompletionTimesWithQuery(
    igdbGameId: string,
    platformIgdbId: number,
    query: {
      title: string;
      releaseYear?: number | null;
      platform?: string | null;
      preferredGameId?: number | null;
      preferredUrl?: string | null;
    }
  ): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.hltb.refresh_start', {
      igdbGameId,
      platformIgdbId,
      mode: 'query',
      query,
    });
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      this.debugLogService.trace('game_shelf.hltb.refresh_missing_game', {
        igdbGameId,
        platformIgdbId,
        mode: 'query',
      });
      throw new Error('Game entry no longer exists.');
    }

    const title = query.title.trim() || existing.title;
    const releaseYear = Number.isInteger(query.releaseYear)
      ? (query.releaseYear as number)
      : existing.releaseYear;
    const platform =
      typeof query.platform === 'string' && query.platform.trim().length > 0
        ? query.platform.trim()
        : existing.platform;
    const preferredHltbGameId =
      typeof query.preferredGameId === 'number' &&
      Number.isInteger(query.preferredGameId) &&
      query.preferredGameId > 0
        ? query.preferredGameId
        : null;
    const preferredHltbUrl =
      typeof query.preferredUrl === 'string' && query.preferredUrl.trim().length > 0
        ? query.preferredUrl.trim()
        : null;

    return this.refreshGameCompletionTimesWithLookup(
      existing,
      title,
      releaseYear,
      platform,
      preferredHltbGameId,
      preferredHltbUrl,
      true
    );
  }

  async refreshGameMetacriticScore(igdbGameId: string, platformIgdbId: number): Promise<GameEntry> {
    return this.refreshGameReviewScore(igdbGameId, platformIgdbId);
  }

  async refreshGamePricing(igdbGameId: string, platformIgdbId: number): Promise<GameEntry> {
    return this.refreshGamePricingWithQuery(igdbGameId, platformIgdbId);
  }

  async refreshGamePricingWithQuery(
    igdbGameId: string,
    platformIgdbId: number,
    query?: { title?: string | null; preferredUrl?: string | null }
  ): Promise<GameEntry> {
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      throw new Error('Game entry no longer exists.');
    }
    if (existing.listType !== 'wishlist') {
      return existing;
    }

    const lookupTitle =
      typeof query?.title === 'string' && query.title.trim().length > 0
        ? query.title.trim()
        : undefined;
    const preferredUrl =
      typeof query?.preferredUrl === 'string' && query.preferredUrl.trim().length > 0
        ? query.preferredUrl.trim()
        : undefined;
    const pricing = await this.lookupUnifiedPrice(
      existing.igdbGameId,
      existing.platformIgdbId,
      lookupTitle,
      preferredUrl
    );
    const shouldRetainExistingPricing =
      this.isPricingSupportedPlatform(existing.platformIgdbId) && pricing === null;
    const effectivePricing = shouldRetainExistingPricing
      ? this.snapshotRetainablePrice(existing)
      : pricing;
    const updated = await this.repository.upsertFromCatalog(
      {
        igdbGameId: existing.igdbGameId,
        title: existing.title,
        coverUrl: existing.coverUrl,
        coverSource: existing.coverSource,
        storyline: existing.storyline ?? null,
        summary: existing.summary ?? null,
        gameType: existing.gameType ?? null,
        hltbMainHours: existing.hltbMainHours ?? null,
        hltbMainExtraHours: existing.hltbMainExtraHours ?? null,
        hltbCompletionistHours: existing.hltbCompletionistHours ?? null,
        reviewScore: existing.reviewScore ?? existing.metacriticScore ?? null,
        reviewUrl: existing.reviewUrl ?? existing.metacriticUrl ?? null,
        reviewSource: existing.reviewSource ?? null,
        mobyScore: existing.mobyScore ?? null,
        mobygamesGameId: existing.mobygamesGameId ?? null,
        metacriticScore: existing.metacriticScore ?? null,
        metacriticUrl: existing.metacriticUrl ?? null,
        similarGameIgdbIds: existing.similarGameIgdbIds ?? [],
        collections: existing.collections ?? [],
        developers: existing.developers ?? [],
        franchises: existing.franchises ?? [],
        genres: existing.genres ?? [],
        themes: existing.themes ?? [],
        themeIds: existing.themeIds ?? [],
        keywords: existing.keywords ?? [],
        keywordIds: existing.keywordIds ?? [],
        steamAppId: existing.steamAppId ?? null,
        priceSource: effectivePricing?.source ?? null,
        priceFetchedAt: effectivePricing?.fetchedAt ?? new Date().toISOString(),
        priceAmount: effectivePricing?.amount ?? null,
        priceCurrency: effectivePricing?.currency ?? null,
        priceRegularAmount: effectivePricing?.regularAmount ?? null,
        priceDiscountPercent: effectivePricing?.discountPercent ?? null,
        priceIsFree: effectivePricing?.isFree ?? null,
        priceUrl: effectivePricing?.url ?? null,
        // The stores' match locks are kept by the server, which sets them on an override.
        psPricesMatchLocked: existing.psPricesMatchLocked ?? null,
        screenshots: existing.screenshots ?? [],
        videos: existing.videos ?? [],
        publishers: existing.publishers ?? [],
        platforms: [existing.platform],
        platformOptions: [{ id: existing.platformIgdbId, name: existing.platform }],
        platform: existing.platform,
        platformIgdbId: existing.platformIgdbId,
        releaseDate: existing.releaseDate,
        releaseYear: existing.releaseYear,
      },
      existing.listType
    );

    this.listRefresh$.next();
    return updated;
  }

  searchPricingCandidates(
    igdbGameId: string,
    platformIgdbId: number,
    title: string
  ): Observable<PriceMatchCandidate[]> {
    const normalizedTitle = title.trim();
    if (normalizedTitle.length < 2 || !this.isPricingSupportedPlatform(platformIgdbId)) {
      return of([]);
    }

    if (GameShelfService.STEAM_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)) {
      const steamPricingApi = this.searchApi as Partial<SteamPriceLookupApi>;
      if (typeof steamPricingApi.lookupSteamPrice !== 'function') {
        return of([]);
      }

      return steamPricingApi
        .lookupSteamPrice(igdbGameId, platformIgdbId)
        .pipe(
          map((response) =>
            this.normalizeSteamPriceCandidates(response as SteamPriceLookupResult, normalizedTitle)
          )
        );
    }

    const storeSource = GameShelfService.resolveStoreSearchPriceSource(platformIgdbId);
    if (storeSource === 'playstation_store') {
      const storeApi = this.searchApi as Partial<PlayStationStoreLookupApi>;
      if (typeof storeApi.lookupPlayStationStoreCandidates !== 'function') {
        return of([]);
      }
      return storeApi
        .lookupPlayStationStoreCandidates(igdbGameId, platformIgdbId, normalizedTitle)
        .pipe(
          map((response) =>
            this.normalizeStoreSearchCandidates(response as StoreSearchLookupResult, storeSource)
          )
        );
    }

    if (storeSource === 'nintendo_eshop') {
      const eshopApi = this.searchApi as Partial<NintendoEshopLookupApi>;
      if (typeof eshopApi.lookupNintendoEshopCandidates !== 'function') {
        return of([]);
      }
      return eshopApi
        .lookupNintendoEshopCandidates(igdbGameId, platformIgdbId, normalizedTitle)
        .pipe(
          map((response) =>
            this.normalizeStoreSearchCandidates(response as StoreSearchLookupResult, storeSource)
          )
        );
    }

    return of([]);
  }

  async refreshGameReviewScore(igdbGameId: string, platformIgdbId: number): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.metacritic.refresh_start', {
      igdbGameId,
      platformIgdbId,
      mode: 'default',
    });
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      this.debugLogService.trace('game_shelf.metacritic.refresh_missing_game', {
        igdbGameId,
        platformIgdbId,
      });
      throw new Error('Game entry no longer exists.');
    }

    const lookupTitle =
      typeof existing.reviewMatchQueryTitle === 'string' &&
      existing.reviewMatchQueryTitle.trim().length > 0
        ? existing.reviewMatchQueryTitle.trim()
        : existing.title;
    const lookupReleaseYear =
      Number.isInteger(existing.reviewMatchQueryReleaseYear) &&
      (existing.reviewMatchQueryReleaseYear as number) > 0
        ? (existing.reviewMatchQueryReleaseYear as number)
        : existing.releaseYear;
    const lookupPlatform =
      typeof existing.reviewMatchQueryPlatform === 'string' &&
      existing.reviewMatchQueryPlatform.trim().length > 0
        ? existing.reviewMatchQueryPlatform.trim()
        : existing.platform;
    const lookupPlatformIgdbId =
      Number.isInteger(existing.reviewMatchPlatformIgdbId) &&
      (existing.reviewMatchPlatformIgdbId as number) > 0
        ? (existing.reviewMatchPlatformIgdbId as number)
        : existing.platformIgdbId;
    const lookupMobyGameId =
      existing.reviewMatchMobygamesGameId ?? existing.mobygamesGameId ?? null;
    const preferredReviewUrl =
      existing.reviewMatchLocked === true
        ? (existing.reviewUrl ?? existing.metacriticUrl ?? null)
        : null;

    return this.refreshGameReviewWithLookup(
      existing,
      lookupTitle,
      lookupReleaseYear,
      lookupPlatform,
      lookupPlatformIgdbId,
      lookupMobyGameId,
      preferredReviewUrl,
      existing.reviewMatchLocked ?? null
    );
  }

  async refreshGameMetacriticScoreWithQuery(
    igdbGameId: string,
    platformIgdbId: number,
    query: {
      title: string;
      releaseYear?: number | null;
      platform?: string | null;
      platformIgdbId?: number | null;
      mobygamesGameId?: number | null;
      preferredUrl?: string | null;
    }
  ): Promise<GameEntry> {
    return this.refreshGameReviewScoreWithQuery(igdbGameId, platformIgdbId, query);
  }

  async refreshGameReviewScoreWithQuery(
    igdbGameId: string,
    platformIgdbId: number,
    query: {
      title: string;
      releaseYear?: number | null;
      platform?: string | null;
      platformIgdbId?: number | null;
      mobygamesGameId?: number | null;
      preferredUrl?: string | null;
    }
  ): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.metacritic.refresh_start', {
      igdbGameId,
      platformIgdbId,
      mode: 'query',
      query,
    });
    const existing = await this.repository.exists(igdbGameId, platformIgdbId);

    if (!existing) {
      this.debugLogService.trace('game_shelf.metacritic.refresh_missing_game', {
        igdbGameId,
        platformIgdbId,
        mode: 'query',
      });
      throw new Error('Game entry no longer exists.');
    }

    const title = query.title.trim() || existing.title;
    const releaseYear = Number.isInteger(query.releaseYear)
      ? (query.releaseYear as number)
      : existing.releaseYear;
    const platform =
      typeof query.platform === 'string' && query.platform.trim().length > 0
        ? query.platform.trim()
        : existing.platform;
    const lookupPlatformIgdbId =
      typeof query.platformIgdbId === 'number' &&
      Number.isInteger(query.platformIgdbId) &&
      query.platformIgdbId > 0
        ? query.platformIgdbId
        : existing.platformIgdbId;
    const lookupMobyGameId =
      typeof query.mobygamesGameId === 'number' &&
      Number.isInteger(query.mobygamesGameId) &&
      query.mobygamesGameId > 0
        ? query.mobygamesGameId
        : (existing.reviewMatchMobygamesGameId ?? existing.mobygamesGameId ?? null);
    const preferredReviewUrl =
      typeof query.preferredUrl === 'string' && query.preferredUrl.trim().length > 0
        ? query.preferredUrl.trim()
        : null;

    return this.refreshGameReviewWithLookup(
      existing,
      title,
      releaseYear,
      platform,
      lookupPlatformIgdbId,
      lookupMobyGameId,
      preferredReviewUrl,
      true
    );
  }

  private async refreshGameCompletionTimesWithLookup(
    existing: GameEntry,
    title: string,
    releaseYear: number | null,
    platform: string,
    preferredHltbGameId: number | null,
    preferredHltbUrl: string | null,
    matchLocked: boolean | null
  ): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.hltb.lookup_start', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      lookupTitle: title,
      lookupReleaseYear: releaseYear,
      lookupPlatform: platform,
      preferredHltbGameId,
      preferredHltbUrl,
    });
    const completionTimes = await firstValueFrom(
      this.searchApi.lookupCompletionTimes(title, releaseYear, platform, {
        preferredGameId: preferredHltbGameId,
        preferredUrl: preferredHltbUrl,
      })
    );
    this.debugLogService.trace('game_shelf.hltb.lookup_complete', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      completionTimes,
      hasCompletionTimes: completionTimes !== null,
    });

    const updated = await this.repository.upsertFromCatalog(
      {
        igdbGameId: existing.igdbGameId,
        title: existing.title,
        coverUrl: existing.coverUrl,
        coverSource: existing.coverSource,
        storyline: existing.storyline ?? null,
        summary: existing.summary ?? null,
        gameType: existing.gameType ?? null,
        hltbMainHours: completionTimes?.hltbMainHours ?? null,
        hltbMainExtraHours: completionTimes?.hltbMainExtraHours ?? null,
        hltbCompletionistHours: completionTimes?.hltbCompletionistHours ?? null,
        hltbMatchGameId: completionTimes?.hltbGameId ?? preferredHltbGameId,
        hltbMatchUrl: completionTimes?.hltbUrl ?? preferredHltbUrl,
        hltbMatchQueryTitle: title,
        hltbMatchQueryReleaseYear: releaseYear,
        hltbMatchQueryPlatform: platform,
        hltbMatchLocked: matchLocked,
        hltbFetchedAt: this.resolveLookupFetchedAt(completionTimes),
        reviewScore: existing.reviewScore ?? existing.metacriticScore ?? null,
        reviewUrl: existing.reviewUrl ?? existing.metacriticUrl ?? null,
        reviewSource: existing.reviewSource ?? null,
        mobyScore: existing.mobyScore ?? null,
        mobygamesGameId: existing.mobygamesGameId ?? null,
        metacriticScore: existing.metacriticScore ?? null,
        metacriticUrl: existing.metacriticUrl ?? null,
        similarGameIgdbIds: existing.similarGameIgdbIds ?? [],
        collections: existing.collections ?? [],
        developers: existing.developers ?? [],
        franchises: existing.franchises ?? [],
        genres: existing.genres ?? [],
        themes: existing.themes ?? [],
        themeIds: existing.themeIds ?? [],
        keywords: existing.keywords ?? [],
        keywordIds: existing.keywordIds ?? [],
        publishers: existing.publishers ?? [],
        platforms: [existing.platform],
        platformOptions: [{ id: existing.platformIgdbId, name: existing.platform }],
        platform: existing.platform,
        platformIgdbId: existing.platformIgdbId,
        releaseDate: existing.releaseDate,
        releaseYear: existing.releaseYear,
      },
      existing.listType
    );

    this.listRefresh$.next();
    this.debugLogService.trace('game_shelf.hltb.refresh_complete', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      updatedHltbMainHours: updated.hltbMainHours,
      updatedHltbMainExtraHours: updated.hltbMainExtraHours,
      updatedHltbCompletionistHours: updated.hltbCompletionistHours,
    });
    return updated;
  }

  private async refreshGameReviewWithLookup(
    existing: GameEntry,
    title: string,
    releaseYear: number | null,
    platform: string,
    platformIgdbId: number | null,
    mobygamesGameId: number | null,
    preferredReviewUrl: string | null,
    matchLocked: boolean | null
  ): Promise<GameEntry> {
    this.debugLogService.trace('game_shelf.metacritic.lookup_start', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      lookupTitle: title,
      lookupReleaseYear: releaseYear,
      lookupPlatform: platform,
      lookupPlatformIgdbId: platformIgdbId,
      lookupMobyGameId: mobygamesGameId,
      preferredReviewUrl,
    });
    const reviewLookup = (this.searchApi as Partial<GameSearchApi>).lookupReviewScore;
    const scoreResult: ReviewScoreResult | null =
      typeof reviewLookup === 'function'
        ? await firstValueFrom(
            reviewLookup.call(
              this.searchApi,
              title,
              releaseYear,
              platform,
              platformIgdbId,
              mobygamesGameId,
              preferredReviewUrl
            )
          )
        : await firstValueFrom(
            this.searchApi
              .lookupMetacriticScore(
                title,
                releaseYear,
                platform,
                platformIgdbId,
                preferredReviewUrl
              )
              .pipe(
                map((result) =>
                  result
                    ? {
                        ...result,
                        reviewScore: result.metacriticScore,
                        reviewUrl: result.metacriticUrl,
                        reviewSource: 'metacritic',
                        mobyScore: null,
                        mobygamesGameId: null,
                      }
                    : null
                )
              )
          );
    this.debugLogService.trace('game_shelf.metacritic.lookup_complete', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      scoreResult,
      hasScoreResult: scoreResult !== null,
    });

    const updated = await this.repository.upsertFromCatalog(
      {
        igdbGameId: existing.igdbGameId,
        title: existing.title,
        coverUrl: existing.coverUrl,
        coverSource: existing.coverSource,
        storyline: existing.storyline ?? null,
        summary: existing.summary ?? null,
        gameType: existing.gameType ?? null,
        hltbMainHours: existing.hltbMainHours ?? null,
        hltbMainExtraHours: existing.hltbMainExtraHours ?? null,
        hltbCompletionistHours: existing.hltbCompletionistHours ?? null,
        reviewScore: scoreResult?.reviewScore ?? null,
        reviewUrl: scoreResult?.reviewUrl ?? null,
        reviewSource: scoreResult?.reviewSource ?? null,
        mobyScore:
          scoreResult?.reviewSource === 'mobygames' ? (scoreResult.mobyScore ?? null) : null,
        mobygamesGameId:
          scoreResult?.reviewSource === 'mobygames' ? (scoreResult.mobygamesGameId ?? null) : null,
        reviewMatchQueryTitle: title,
        reviewMatchQueryReleaseYear: releaseYear,
        reviewMatchQueryPlatform: platform,
        reviewMatchPlatformIgdbId: platformIgdbId,
        reviewMatchMobygamesGameId: mobygamesGameId,
        reviewMatchLocked: matchLocked,
        reviewFetchedAt: this.resolveLookupFetchedAt(scoreResult),
        metacriticScore:
          scoreResult?.reviewSource === 'metacritic'
            ? (scoreResult.reviewScore ?? scoreResult.metacriticScore ?? null)
            : (existing.metacriticScore ?? null),
        metacriticUrl:
          scoreResult?.reviewSource === 'metacritic'
            ? (scoreResult.reviewUrl ?? scoreResult.metacriticUrl ?? null)
            : (existing.metacriticUrl ?? null),
        similarGameIgdbIds: existing.similarGameIgdbIds ?? [],
        collections: existing.collections ?? [],
        developers: existing.developers ?? [],
        franchises: existing.franchises ?? [],
        genres: existing.genres ?? [],
        themes: existing.themes ?? [],
        themeIds: existing.themeIds ?? [],
        keywords: existing.keywords ?? [],
        keywordIds: existing.keywordIds ?? [],
        publishers: existing.publishers ?? [],
        platforms: [existing.platform],
        platformOptions: [{ id: existing.platformIgdbId, name: existing.platform }],
        platform: existing.platform,
        platformIgdbId: existing.platformIgdbId,
        releaseDate: existing.releaseDate,
        releaseYear: existing.releaseYear,
      },
      existing.listType
    );

    this.listRefresh$.next();
    this.debugLogService.trace('game_shelf.metacritic.refresh_complete', {
      gameKey: `${existing.igdbGameId}::${String(existing.platformIgdbId)}`,
      updatedMetacriticScore: updated.metacriticScore,
      updatedMetacriticUrl: updated.metacriticUrl,
    });
    return updated;
  }

  searchBoxArtByTitle(
    query: string,
    platform?: string | null,
    platformIgdbId?: number | null,
    igdbGameId?: string
  ): Observable<string[]> {
    const normalized = query.trim();

    if (normalized.length < 2) {
      return of([]);
    }

    if (
      this.shouldUseIgdbCoverForPlatform(platform, platformIgdbId) &&
      typeof igdbGameId === 'string' &&
      igdbGameId.trim().length > 0
    ) {
      return this.searchApi.getGameById(igdbGameId.trim()).pipe(
        map((result) => {
          const coverUrl = typeof result.coverUrl === 'string' ? result.coverUrl.trim() : '';
          return coverUrl.length > 0 ? [coverUrl] : [];
        }),
        catchError(() => of([]))
      );
    }

    return this.searchApi.searchBoxArtByTitle(normalized, platform, platformIgdbId);
  }

  getIgdbCoverByGameId(igdbGameId: string): Observable<string | null> {
    const normalized = igdbGameId.trim();

    if (normalized.length === 0) {
      return of(null);
    }

    return this.searchApi.getGameById(normalized).pipe(
      map((result) => {
        const coverUrl = typeof result.coverUrl === 'string' ? result.coverUrl.trim() : '';
        return coverUrl.length > 0 ? coverUrl : null;
      }),
      catchError(() => of(null))
    );
  }

  shouldUseIgdbCoverForPlatform(platform?: string | null, platformIgdbId?: number | null): boolean {
    if (
      typeof platformIgdbId === 'number' &&
      Number.isInteger(platformIgdbId) &&
      platformIgdbId > 0
    ) {
      return GameShelfService.IGDB_COVER_PLATFORM_IGDB_IDS.has(platformIgdbId);
    }

    const normalizedPlatform = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    return GameShelfService.IGDB_COVER_PLATFORM_NAMES.has(normalizedPlatform);
  }

  isPricingSupportedPlatform(platformIgdbId: number | null | undefined): boolean {
    return (
      typeof platformIgdbId === 'number' &&
      Number.isInteger(platformIgdbId) &&
      GameShelfService.PRICE_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)
    );
  }

  hasUnifiedPriceData(game: Pick<GameEntry, 'priceAmount' | 'priceIsFree'>): boolean {
    if (
      typeof game.priceAmount === 'number' &&
      Number.isFinite(game.priceAmount) &&
      game.priceAmount >= 0
    ) {
      return true;
    }

    return game.priceIsFree === true;
  }

  isGameOnDiscount(
    game: Pick<
      GameEntry,
      'priceAmount' | 'priceRegularAmount' | 'priceDiscountPercent' | 'priceIsFree'
    >
  ): boolean {
    return isGameOnDiscount(game);
  }

  async updateGameCover(
    igdbGameId: string,
    platformIgdbId: number,
    coverUrl: string,
    coverSource: 'thegamesdb' | 'igdb' = 'thegamesdb'
  ): Promise<GameEntry> {
    const updated = await this.repository.updateCover(
      igdbGameId,
      platformIgdbId,
      coverUrl,
      coverSource
    );

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    this.listRefresh$.next();
    return updated;
  }

  async setGameCustomCover(
    igdbGameId: string,
    platformIgdbId: number,
    customCoverUrl: string | null
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameCustomCover(
      igdbGameId,
      platformIgdbId,
      customCoverUrl
    );

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    this.listRefresh$.next();
    return updated;
  }

  async setGameTags(
    igdbGameId: string,
    platformIgdbId: number,
    tagIds: number[]
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameTags(igdbGameId, platformIgdbId, tagIds);

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();

    return this.attachTags([updated], tags)[0];
  }

  /**
   * Adds and removes tags on each game; tags in neither list are left alone. Returns how many
   * games changed: ones that already match or no longer exist are skipped.
   */
  async updateGameTagsForGames(
    games: readonly GameIdentity[],
    changes: TagChanges
  ): Promise<number> {
    let updatedCount = 0;

    try {
      for (const game of games) {
        if (await this.repository.updateGameTags(game.igdbGameId, game.platformIgdbId, changes)) {
          updatedCount += 1;
        }
      }
    } finally {
      if (updatedCount > 0) {
        this.listRefresh$.next();
      }
    }

    return updatedCount;
  }

  async setGameNotes(
    igdbGameId: string,
    platformIgdbId: number,
    notes: string | null
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameNotes(igdbGameId, platformIgdbId, notes);

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  /** Adds or removes the manual copy at a location (one copy per location). */
  async setGameCopy(
    igdbGameId: string,
    platformIgdbId: number,
    locationId: string,
    present: boolean,
    addedAt?: string
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameCopy(
      igdbGameId,
      platformIgdbId,
      locationId,
      present,
      addedAt
    );

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  async setGameCustomMetadata(
    igdbGameId: string,
    platformIgdbId: number,
    customizations: {
      title?: string | null;
      platform?: { name: string; igdbId: number } | null;
    }
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameCustomMetadata(
      igdbGameId,
      platformIgdbId,
      customizations
    );

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  async setGameStatus(
    igdbGameId: string,
    platformIgdbId: number,
    status: GameStatus | null
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameStatus(igdbGameId, platformIgdbId, status);

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    this.statusChangesSubject.next({
      games: [{ igdbGameId: updated.igdbGameId, collectionIds: updated.collectionIds }],
      status,
    });
    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  async setGameStatusForGames(
    games: readonly GameIdentity[],
    status: GameStatus | null
  ): Promise<void> {
    const updatedGames = new Map<string, Pick<GameEntry, 'igdbGameId' | 'collectionIds'>>();

    try {
      for (const game of games) {
        const updated = await this.repository.setGameStatus(
          game.igdbGameId,
          game.platformIgdbId,
          status
        );

        if (!updated) {
          throw new Error(
            `Game entry no longer exists (${game.igdbGameId}:${String(game.platformIgdbId)}).`
          );
        }

        updatedGames.set(updated.igdbGameId, {
          igdbGameId: updated.igdbGameId,
          collectionIds: updated.collectionIds,
        });
      }
    } finally {
      if (updatedGames.size > 0) {
        this.statusChangesSubject.next({ games: [...updatedGames.values()], status });
        this.listRefresh$.next();
      }
    }
  }

  async setGamePriority(
    igdbGameId: string,
    platformIgdbId: number,
    priority: GamePriority | null
  ): Promise<GameEntry> {
    const updated = await this.repository.setGamePriority(igdbGameId, platformIgdbId, priority);

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  async setGamePriorityForGames(
    games: readonly GameIdentity[],
    priority: GamePriority | null
  ): Promise<void> {
    let mutatedAny = false;

    try {
      for (const game of games) {
        const updated = await this.repository.setGamePriority(
          game.igdbGameId,
          game.platformIgdbId,
          priority
        );

        if (!updated) {
          throw new Error(
            `Game entry no longer exists (${game.igdbGameId}:${String(game.platformIgdbId)}).`
          );
        }

        mutatedAny = true;
      }
    } finally {
      if (mutatedAny) {
        this.listRefresh$.next();
      }
    }
  }

  /**
   * Adds (`present: true`) or removes manual copies on many games, then refreshes the lists once.
   * Throws on the first game that no longer exists; the copies set before it stay set.
   */
  async setGameCopyForGames(
    changes: readonly (GameIdentity & { locationId: string })[],
    present: boolean
  ): Promise<void> {
    let mutatedAny = false;

    try {
      for (const change of changes) {
        const updated = await this.repository.setGameCopy(
          change.igdbGameId,
          change.platformIgdbId,
          change.locationId,
          present
        );

        if (!updated) {
          throw new Error(
            `Game entry no longer exists (${change.igdbGameId}:${String(change.platformIgdbId)}).`
          );
        }

        mutatedAny = true;
      }
    } finally {
      if (mutatedAny) {
        this.listRefresh$.next();
      }
    }
  }

  async setGameRating(
    igdbGameId: string,
    platformIgdbId: number,
    rating: GameRating | null
  ): Promise<GameEntry> {
    const updated = await this.repository.setGameRating(
      igdbGameId,
      platformIgdbId,
      normalizeRating(rating)
    );

    if (!updated) {
      throw new Error('Game entry no longer exists.');
    }

    const tags = await this.repository.listTags();
    this.listRefresh$.next();
    return this.attachTags([updated], tags)[0];
  }

  async createTag(name: string, color: string): Promise<Tag> {
    const normalizedName = name.trim();

    if (normalizedName.length === 0) {
      throw new Error('Tag name is required.');
    }

    const created = await this.repository.upsertTag({
      name: normalizedName,
      color: normalizeTagColor(color),
    });
    this.listRefresh$.next();
    return created;
  }

  async updateTag(tagId: number, name: string, color: string): Promise<Tag> {
    const normalizedName = name.trim();

    if (normalizedName.length === 0) {
      throw new Error('Tag name is required.');
    }

    const updated = await this.repository.upsertTag({
      id: tagId,
      name: normalizedName,
      color: normalizeTagColor(color),
    });
    this.listRefresh$.next();
    return updated;
  }

  async deleteTag(tagId: number): Promise<void> {
    await this.repository.deleteTag(tagId);
    this.listRefresh$.next();
  }

  async getView(viewId: number): Promise<GameListView | undefined> {
    return this.repository.getView(viewId);
  }

  async createView(
    name: string,
    listType: ListType,
    filters: GameListFilters,
    groupBy: GameGroupByField
  ): Promise<GameListView> {
    const created = await this.repository.createView({
      name: name.trim(),
      listType,
      filters,
      groupBy,
    });
    this.listRefresh$.next();
    return created;
  }

  async renameView(viewId: number, name: string): Promise<GameListView> {
    const updated = await this.repository.updateView(viewId, { name: name.trim() });

    if (!updated) {
      throw new Error('View no longer exists.');
    }

    this.listRefresh$.next();
    return updated;
  }

  async updateViewConfiguration(
    viewId: number,
    filters: GameListFilters,
    groupBy: GameGroupByField
  ): Promise<GameListView> {
    const updated = await this.repository.updateView(viewId, { filters, groupBy });

    if (!updated) {
      throw new Error('View no longer exists.');
    }

    this.listRefresh$.next();
    return updated;
  }

  async deleteView(viewId: number): Promise<void> {
    await this.repository.deleteView(viewId);
    this.listRefresh$.next();
  }

  async migratePreferredPlatformCoversToIgdb(): Promise<void> {
    if (this.isIgdbCoverMigrationComplete()) {
      return;
    }

    const allGames = await this.repository.listAll();
    const candidates = allGames.filter((game) => {
      if (!GameShelfService.IGDB_COVER_MIGRATION_PLATFORM_IGDB_IDS.has(game.platformIgdbId)) {
        return false;
      }

      if (game.coverSource !== 'thegamesdb') {
        return false;
      }

      if (typeof game.customCoverUrl === 'string' && game.customCoverUrl.trim().length > 0) {
        return false;
      }

      return typeof game.coverUrl === 'string' && game.coverUrl.trim().length > 0;
    });

    if (candidates.length === 0) {
      this.markIgdbCoverMigrationComplete();
      return;
    }

    const staleServerUrls = new Set<string>();
    let updatedCount = 0;

    for (const game of candidates) {
      const gameKey = `${game.igdbGameId}::${String(game.platformIgdbId)}`;
      await this.imageCacheService.purgeGameCache(gameKey);

      const staleUrl = normalizeTheGamesDbUrl(game.coverUrl);

      if (staleUrl) {
        staleServerUrls.add(staleUrl);
      }

      try {
        const refreshed = await firstValueFrom(this.searchApi.getGameById(game.igdbGameId));
        const igdbCoverUrl =
          typeof refreshed.coverUrl === 'string' ? refreshed.coverUrl.trim() : '';

        if (!igdbCoverUrl) {
          continue;
        }

        const updated = await this.repository.updateCover(
          game.igdbGameId,
          game.platformIgdbId,
          igdbCoverUrl,
          'igdb'
        );

        if (updated) {
          updatedCount += 1;
        }
      } catch {
        // Keep migration best-effort. A failed title should not block startup.
      }
    }

    await this.purgeServerImageCacheUrls([...staleServerUrls]);

    if (updatedCount > 0) {
      this.listRefresh$.next();
    }

    this.markIgdbCoverMigrationComplete();
  }

  async migrateLegacyPickerCoversToCustomCovers(): Promise<void> {
    if (this.isLegacyCustomCoverMigrationComplete()) {
      return;
    }

    const allGames = await this.repository.listAll();
    const candidates = allGames.filter((game) => this.shouldPromoteLegacyCoverUrlToCustom(game));

    if (candidates.length === 0) {
      this.markLegacyCustomCoverMigrationComplete();
      return;
    }

    let updatedCount = 0;

    for (const game of candidates) {
      const coverUrl = typeof game.coverUrl === 'string' ? game.coverUrl.trim() : '';
      const normalizedCoverSource = this.inferCoverSourceFromUrl(coverUrl);

      if (coverUrl.length === 0 || normalizedCoverSource === null) {
        continue;
      }

      try {
        const updated = await this.repository.promoteLegacyCoverToCustomCover(
          game.igdbGameId,
          game.platformIgdbId,
          coverUrl,
          normalizedCoverSource
        );

        if (updated) {
          updatedCount += 1;
        }
      } catch {
        // Keep migration best-effort. A failed row should not block startup.
      }
    }

    if (updatedCount > 0) {
      this.listRefresh$.next();
    }

    this.markLegacyCustomCoverMigrationComplete();
  }

  private shouldPromoteLegacyCoverUrlToCustom(game: GameEntry): boolean {
    const customCoverUrl =
      typeof game.customCoverUrl === 'string' ? game.customCoverUrl.trim() : '';

    if (customCoverUrl.length > 0) {
      return false;
    }

    const coverUrl = typeof game.coverUrl === 'string' ? game.coverUrl.trim() : '';

    if (!/^https?:\/\//i.test(coverUrl)) {
      return false;
    }

    if (game.coverSource !== 'igdb' && game.coverSource !== 'thegamesdb') {
      return false;
    }

    const inferredCoverSource = this.inferCoverSourceFromUrl(coverUrl);
    return inferredCoverSource !== null && inferredCoverSource !== game.coverSource;
  }

  private inferCoverSourceFromUrl(url: string): 'igdb' | 'thegamesdb' | null {
    const normalized = url.trim().toLowerCase();

    if (normalized.includes('images.igdb.com/igdb/image/upload/')) {
      return 'igdb';
    }

    if (normalized.includes('cdn.thegamesdb.net/images/')) {
      return 'thegamesdb';
    }

    return null;
  }

  private resolvePlatformSelection(
    currentPlatform: string,
    currentPlatformIgdbId: number,
    availablePlatforms: string[],
    platformOptions: { id: number | null; name: string }[] | undefined,
    refreshedPlatform: string | null,
    refreshedPlatformIgdbId: number | null
  ): { platform: string; platformIgdbId: number } {
    const normalizedOptions = this.normalizePlatformOptions(availablePlatforms, platformOptions);

    if (refreshedPlatform) {
      const match = normalizedOptions.find((option) => option.name === refreshedPlatform);
      return {
        platform: refreshedPlatform,
        platformIgdbId: match?.id ?? refreshedPlatformIgdbId ?? currentPlatformIgdbId,
      };
    }

    if (currentPlatform && availablePlatforms.includes(currentPlatform)) {
      const match = normalizedOptions.find((option) => option.name === currentPlatform);
      return {
        platform: currentPlatform,
        platformIgdbId: match?.id ?? currentPlatformIgdbId,
      };
    }

    if (currentPlatformIgdbId > 0) {
      const match = normalizedOptions.find((option) => option.id === currentPlatformIgdbId);

      if (match) {
        return {
          platform: match.name,
          platformIgdbId: currentPlatformIgdbId,
        };
      }
    }

    return {
      platform: currentPlatform,
      platformIgdbId: currentPlatformIgdbId,
    };
  }

  private normalizePlatformOptions(
    availablePlatforms: string[],
    platformOptions: { id: number | null; name: string }[] | undefined
  ): { id: number | null; name: string }[] {
    if (Array.isArray(platformOptions) && platformOptions.length > 0) {
      return platformOptions
        .map((option) => ({
          id:
            typeof option.id === 'number' && Number.isInteger(option.id) && option.id > 0
              ? option.id
              : null,
          name: option.name,
        }))
        .filter((option) => typeof option.name === 'string' && option.name.length > 0);
    }

    return availablePlatforms.map((platform) => ({
      id: null,
      name: platform,
    }));
  }

  private attachTags(games: GameEntry[], tags: Tag[]): GameEntry[] {
    const tagsById = new Map<number, GameTag>();

    tags.forEach((tag) => {
      if (typeof tag.id !== 'number' || !Number.isInteger(tag.id) || tag.id <= 0) {
        return;
      }

      tagsById.set(tag.id, {
        id: tag.id,
        name: tag.name,
        color: tag.color,
      });
    });

    return games.map((game) => {
      const gameTagIds = normalizeTagIds(game.tagIds);
      const gameTags = gameTagIds
        .map((tagId) => tagsById.get(tagId))
        .filter((tag): tag is GameTag => Boolean(tag));

      return {
        ...game,
        tagIds: gameTagIds,
        tags: gameTags,
      };
    });
  }

  private async loadGamesWithTags(listType: ListType): Promise<GameEntry[]> {
    const [games, tags] = await Promise.all([
      this.repository.listByType(listType),
      this.repository.listTags(),
    ]);

    return this.attachTags(games, tags);
  }

  private async loadTagSummaries(): Promise<TagSummary[]> {
    const [tags, games] = await Promise.all([
      this.repository.listTags(),
      this.repository.listAll(),
    ]);
    const usageCountByTag = new Map<number, number>();

    games.forEach((game) => {
      normalizeTagIds(game.tagIds).forEach((tagId) => {
        usageCountByTag.set(tagId, (usageCountByTag.get(tagId) ?? 0) + 1);
      });
    });

    return tags.map((tag) => ({
      ...tag,
      gameCount: tag.id ? (usageCountByTag.get(tag.id) ?? 0) : 0,
    }));
  }

  private async enrichCatalogWithMetadataInBackground(
    result: GameCatalogResult,
    listType: ListType
  ): Promise<void> {
    const title = typeof result.title === 'string' ? result.title.trim() : '';

    if (title.length < 2) {
      return;
    }

    const releaseYear = Number.isInteger(result.releaseYear) ? result.releaseYear : null;
    const platform = typeof result.platform === 'string' ? result.platform : null;
    const platformIgdbId =
      Number.isInteger(result.platformIgdbId) && (result.platformIgdbId as number) > 0
        ? (result.platformIgdbId as number)
        : null;
    const shouldLookupCompletionTimes = !hasCompletionTimes(result);
    const shouldLookupReviewScore =
      this.normalizeReviewScoreValue(result.reviewScore ?? result.metacriticScore) === null;

    if (!shouldLookupCompletionTimes && !shouldLookupReviewScore) {
      return;
    }

    let completionTimes: HltbCompletionTimes | null = null;
    let reviewScore: ReviewScoreResult | null = null;

    if (shouldLookupCompletionTimes) {
      try {
        completionTimes = await firstValueFrom(
          this.searchApi.lookupCompletionTimes(title, releaseYear, platform)
        );
      } catch {
        // Ignore HLTB enrichment failures. Add flow should stay responsive.
      }
    }

    if (shouldLookupReviewScore) {
      try {
        reviewScore = await this.lookupReviewScoreForCatalog(
          title,
          releaseYear,
          platform,
          platformIgdbId
        );
      } catch {
        // Ignore review enrichment failures. Add flow should stay responsive.
      }
    }

    if (!completionTimes && !reviewScore) {
      return;
    }

    await this.repository.upsertFromCatalog(
      {
        ...result,
        ...(completionTimes
          ? {
              hltbMainHours: completionTimes.hltbMainHours,
              hltbMainExtraHours: completionTimes.hltbMainExtraHours,
              hltbCompletionistHours: completionTimes.hltbCompletionistHours,
              hltbFetchedAt: this.resolveLookupFetchedAt(completionTimes),
            }
          : {}),
        ...(reviewScore
          ? {
              reviewScore: reviewScore.reviewScore,
              reviewUrl: reviewScore.reviewUrl,
              reviewSource: reviewScore.reviewSource,
              mobyScore:
                reviewScore.reviewSource === 'mobygames' ? (reviewScore.mobyScore ?? null) : null,
              mobygamesGameId:
                reviewScore.reviewSource === 'mobygames'
                  ? (reviewScore.mobygamesGameId ?? null)
                  : null,
              metacriticScore:
                reviewScore.reviewSource === 'metacritic'
                  ? (reviewScore.reviewScore ?? reviewScore.metacriticScore ?? null)
                  : (result.metacriticScore ?? null),
              metacriticUrl:
                reviewScore.reviewSource === 'metacritic'
                  ? (reviewScore.reviewUrl ?? reviewScore.metacriticUrl ?? null)
                  : (result.metacriticUrl ?? null),
              reviewFetchedAt: this.resolveLookupFetchedAt(reviewScore),
            }
          : {}),
      },
      listType
    );
    this.listRefresh$.next();
  }

  private async refreshGamePricingInBackground(
    igdbGameId: string,
    platformIgdbId: number
  ): Promise<void> {
    try {
      await this.refreshGamePricing(igdbGameId, platformIgdbId);
    } catch {
      // Keep add flow resilient when pricing endpoints are unavailable.
    }
  }

  private async lookupUnifiedPrice(
    igdbGameId: string,
    platformIgdbId: number,
    titleOverride?: string | null,
    preferredUrl?: string | null
  ): Promise<UnifiedPriceSnapshot | null> {
    if (!this.isPricingSupportedPlatform(platformIgdbId)) {
      return null;
    }

    if (GameShelfService.STEAM_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)) {
      const steamPricingApi = this.searchApi as Partial<SteamPriceLookupApi>;
      if (typeof steamPricingApi.lookupSteamPrice !== 'function') {
        return null;
      }

      const result = (await firstValueFrom(
        steamPricingApi.lookupSteamPrice(igdbGameId, platformIgdbId)
      )) as SteamPriceLookupResult;
      return this.normalizeSteamPriceLookupResult(result);
    }

    if (GameShelfService.PLAYSTATION_STORE_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)) {
      const storeApi = this.searchApi as Partial<PlayStationStoreLookupApi>;
      if (typeof storeApi.lookupPlayStationStorePrice !== 'function') {
        return null;
      }

      // A picked candidate's URL is a store product URL, which the server accepts as the product.
      const result = (await firstValueFrom(
        titleOverride === undefined && preferredUrl === undefined
          ? storeApi.lookupPlayStationStorePrice(igdbGameId, platformIgdbId)
          : storeApi.lookupPlayStationStorePrice(igdbGameId, platformIgdbId, {
              title: titleOverride ?? null,
              productId: preferredUrl ?? null,
            })
      )) as StoreSearchLookupResult;
      return this.normalizeStoreSearchLookupResult(result, 'playstation_store');
    }

    if (GameShelfService.NINTENDO_ESHOP_SUPPORTED_PLATFORM_IGDB_IDS.has(platformIgdbId)) {
      const eshopApi = this.searchApi as Partial<NintendoEshopLookupApi>;
      if (typeof eshopApi.lookupNintendoEshopPrice !== 'function') {
        return null;
      }

      // A picked candidate's URL is an eShop link, which the server accepts as the nsuid.
      const result = (await firstValueFrom(
        titleOverride === undefined && preferredUrl === undefined
          ? eshopApi.lookupNintendoEshopPrice(igdbGameId, platformIgdbId)
          : eshopApi.lookupNintendoEshopPrice(igdbGameId, platformIgdbId, {
              title: titleOverride ?? null,
              nsuid: preferredUrl ?? null,
            })
      )) as StoreSearchLookupResult;
      return this.normalizeStoreSearchLookupResult(result, 'nintendo_eshop');
    }

    return null;
  }

  private normalizeSteamPriceLookupResult(
    result: SteamPriceLookupResult
  ): UnifiedPriceSnapshot | null {
    if (result.status !== 'ok' || !result.bestPrice) {
      return null;
    }

    return {
      source: 'steam_store',
      amount: this.normalizePriceAmount(result.bestPrice.amount),
      currency: this.normalizePriceCurrency(result.bestPrice.currency),
      regularAmount: this.normalizePriceAmount(result.bestPrice.initialAmount),
      discountPercent: this.normalizePriceDiscountPercent(result.bestPrice.discountPercent),
      isFree: this.normalizePriceIsFree(result.bestPrice.isFree),
      url: this.normalizePriceUrl(result.bestPrice.url),
      fetchedAt: new Date().toISOString(),
    };
  }

  private normalizeSteamPriceCandidates(
    result: SteamPriceLookupResult,
    fallbackTitle: string
  ): PriceMatchCandidate[] {
    if (result.status !== 'ok' || !result.bestPrice) {
      return [];
    }

    return [
      {
        title: fallbackTitle,
        amount: this.normalizePriceAmount(result.bestPrice.amount),
        currency: this.normalizePriceCurrency(result.bestPrice.currency),
        regularAmount: this.normalizePriceAmount(result.bestPrice.initialAmount),
        discountPercent: this.normalizePriceDiscountPercent(result.bestPrice.discountPercent),
        isFree: this.normalizePriceIsFree(result.bestPrice.isFree),
        url: this.normalizePriceUrl(result.bestPrice.url),
        score: null,
        source: 'steam_store',
        isRecommended: true,
      },
    ];
  }

  /** The PlayStation Store and Nintendo eShop routes answer in the same shape. */
  private normalizeStoreSearchLookupResult(
    result: StoreSearchLookupResult,
    source: StoreSearchPriceSource
  ): UnifiedPriceSnapshot | null {
    if (result.status !== 'ok' || !result.bestPrice) {
      return null;
    }

    return {
      source,
      amount: this.normalizePriceAmount(result.bestPrice.amount),
      currency: this.normalizePriceCurrency(result.bestPrice.currency),
      regularAmount: this.normalizePriceAmount(result.bestPrice.regularAmount),
      discountPercent: this.normalizePriceDiscountPercent(result.bestPrice.discountPercent),
      isFree: this.normalizePriceIsFree(result.bestPrice.isFree),
      url: this.normalizePriceUrl(result.bestPrice.url),
      fetchedAt: new Date().toISOString(),
    };
  }

  private normalizeStoreSearchCandidates(
    result: StoreSearchLookupResult,
    source: StoreSearchPriceSource
  ): PriceMatchCandidate[] {
    const candidates = result.candidates;
    if (!Array.isArray(candidates)) {
      return [];
    }

    const recommendedUrl = this.normalizePriceUrl(result.bestPrice?.url);
    const recommendedTitle =
      typeof result.bestPrice?.title === 'string' ? result.bestPrice.title.trim() : '';

    const normalizedCandidates = candidates
      .map((candidate) => {
        const normalizedTitle = typeof candidate.title === 'string' ? candidate.title.trim() : '';
        const normalizedUrl = this.normalizePriceUrl(candidate.url);
        const imageUrl = this.normalizePriceUrl(candidate.imageUrl);

        return {
          title: normalizedTitle,
          amount: this.normalizePriceAmount(candidate.amount),
          currency: this.normalizePriceCurrency(candidate.currency),
          regularAmount: this.normalizePriceAmount(candidate.regularAmount),
          discountPercent: this.normalizePriceDiscountPercent(candidate.discountPercent),
          isFree: this.normalizePriceIsFree(candidate.isFree),
          url: normalizedUrl,
          score:
            typeof candidate.score === 'number' && Number.isFinite(candidate.score)
              ? Math.round(candidate.score * 100) / 100
              : null,
          ...(imageUrl ? { imageUrl } : {}),
        };
      })
      .filter((candidate) => candidate.title.length > 0);

    const recommendedIndex = this.resolveRecommendedStoreCandidateIndex(
      normalizedCandidates,
      recommendedUrl,
      recommendedTitle
    );

    return normalizedCandidates.map((candidate, index) => ({
      ...candidate,
      source,
      isRecommended: index === recommendedIndex,
    }));
  }

  private resolveRecommendedStoreCandidateIndex(
    candidates: PriceMatchCandidate[],
    recommendedUrl: string | null,
    recommendedTitle: string
  ): number {
    if (candidates.length === 0) {
      return -1;
    }

    if (recommendedUrl !== null) {
      const byUrl = candidates.findIndex((candidate) => candidate.url === recommendedUrl);
      if (byUrl >= 0) {
        return byUrl;
      }
    }

    if (recommendedTitle.length > 0) {
      const byTitle = candidates.findIndex((candidate) => candidate.title === recommendedTitle);
      if (byTitle >= 0) {
        return byTitle;
      }
    }

    return 0;
  }

  private normalizePriceAmount(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return null;
    }
    return Math.round(value * 100) / 100;
  }

  private normalizePriceCurrency(value: unknown): string | null {
    const normalized = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return /^[A-Z]{3}$/.test(normalized) ? normalized : null;
  }

  private normalizePriceDiscountPercent(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      return null;
    }
    return Math.round(value * 100) / 100;
  }

  private normalizePriceIsFree(value: unknown): boolean | null {
    return typeof value === 'boolean' ? value : null;
  }

  private normalizePriceUrl(value: unknown): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (normalized.length === 0) {
      return null;
    }
    if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
      return normalized;
    }
    if (normalized.startsWith('//')) {
      return `https:${normalized}`;
    }
    return null;
  }

  /**
   * The saved price to keep when a lookup comes back unavailable. For PS4/PS5 and Switch/Switch 2
   * only a price from the platform's own store is kept: the server sets those prices, and keeping
   * one from another source here would sync it back.
   */
  private snapshotRetainablePrice(game: GameEntry): UnifiedPriceSnapshot | null {
    const snapshot = this.snapshotUnifiedPriceFromGame(game);
    const storeSource = GameShelfService.resolveStoreSearchPriceSource(game.platformIgdbId);
    if (snapshot !== null && storeSource !== null && snapshot.source !== storeSource) {
      return null;
    }
    return snapshot;
  }

  private snapshotUnifiedPriceFromGame(
    game: Pick<
      GameEntry,
      | 'priceSource'
      | 'priceAmount'
      | 'priceCurrency'
      | 'priceRegularAmount'
      | 'priceDiscountPercent'
      | 'priceIsFree'
      | 'priceUrl'
      | 'priceFetchedAt'
    >
  ): UnifiedPriceSnapshot | null {
    const source = game.priceSource;
    if (source !== 'steam_store' && source !== 'playstation_store' && source !== 'nintendo_eshop') {
      return null;
    }

    return {
      source,
      amount: this.normalizePriceAmount(game.priceAmount),
      currency: this.normalizePriceCurrency(game.priceCurrency),
      regularAmount: this.normalizePriceAmount(game.priceRegularAmount),
      discountPercent: this.normalizePriceDiscountPercent(game.priceDiscountPercent),
      isFree: this.normalizePriceIsFree(game.priceIsFree),
      url: this.normalizePriceUrl(game.priceUrl),
      fetchedAt:
        typeof game.priceFetchedAt === 'string' && game.priceFetchedAt.trim().length > 0
          ? game.priceFetchedAt
          : new Date().toISOString(),
    };
  }

  private async lookupReviewScoreForCatalog(
    title: string,
    releaseYear: number | null,
    platform: string | null,
    platformIgdbId: number | null
  ): Promise<ReviewScoreResult | null> {
    const reviewLookup = (this.searchApi as Partial<GameSearchApi>).lookupReviewScore;

    if (typeof reviewLookup === 'function') {
      return await firstValueFrom(
        reviewLookup.call(this.searchApi, title, releaseYear, platform, platformIgdbId)
      );
    }

    return await firstValueFrom(
      this.searchApi.lookupMetacriticScore(title, releaseYear, platform, platformIgdbId).pipe(
        map((result) =>
          result
            ? {
                ...result,
                reviewScore: result.metacriticScore,
                reviewUrl: result.metacriticUrl,
                reviewSource: 'metacritic',
                mobyScore: null,
                mobygamesGameId: null,
              }
            : null
        )
      )
    );
  }

  /**
   * When a lookup's data was read: the server's cache date, else now (it was just fetched).
   * Null when the lookup found nothing.
   */
  private resolveLookupFetchedAt(result: { fetchedAt?: string | null } | null): string | null {
    if (result === null) {
      return null;
    }
    return result.fetchedAt ?? new Date().toISOString();
  }

  private normalizeReviewScoreValue(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return null;
    }

    if (value <= 0 || value > 100) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private async purgeServerImageCacheUrls(urls: string[]): Promise<void> {
    const normalizedUrls = [
      ...new Set(
        urls
          .map((url) => normalizeTheGamesDbUrl(url))
          .filter((url): url is string => typeof url === 'string' && url.length > 0)
      ),
    ];

    if (normalizedUrls.length === 0) {
      return;
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const clientWriteToken = this.clientWriteAuthService.getToken();

      if (clientWriteToken) {
        headers[CLIENT_WRITE_TOKEN_HEADER_NAME] = clientWriteToken;
      }

      await fetch(`${environment.gameApiBaseUrl}/v1/images/cache/purge`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ urls: normalizedUrls }),
      });
    } catch {
      // Ignore server cache purge failures. Client cover migration still succeeds.
    }
  }

  private isIgdbCoverMigrationComplete(): boolean {
    try {
      return (
        this.preferenceStorage.getItem(GameShelfService.IGDB_COVER_MIGRATION_DONE_STORAGE_KEY) ===
        '1'
      );
    } catch {
      return false;
    }
  }

  private markIgdbCoverMigrationComplete(): void {
    try {
      this.preferenceStorage.setItem(GameShelfService.IGDB_COVER_MIGRATION_DONE_STORAGE_KEY, '1');
    } catch {
      // Ignore storage failures.
    }
  }

  private isLegacyCustomCoverMigrationComplete(): boolean {
    try {
      return (
        this.preferenceStorage.getItem(
          GameShelfService.LEGACY_CUSTOM_COVER_MIGRATION_DONE_STORAGE_KEY
        ) === '1'
      );
    } catch {
      return false;
    }
  }

  private markLegacyCustomCoverMigrationComplete(): void {
    try {
      this.preferenceStorage.setItem(
        GameShelfService.LEGACY_CUSTOM_COVER_MIGRATION_DONE_STORAGE_KEY,
        '1'
      );
    } catch {
      // Ignore storage failures.
    }
  }
}
