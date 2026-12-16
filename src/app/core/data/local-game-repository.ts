import { Injectable, inject } from '@angular/core';
import { OutboxEntry } from './app-db';
import { GameRepository } from './game-repository';
import { STORAGE_ENGINE, StorageScope } from './storage-engine';
import {
  CoverSource,
  DEFAULT_GAME_LIST_FILTERS,
  GAME_RATING_VALUES,
  GameCatalogResult,
  GameEntry,
  GameGroupByField,
  GameListFilters,
  GameWebsite,
  GameListView,
  GamePriority,
  GameRating,
  GameStatus,
  ListType,
  Tag,
  TagChanges,
} from '../models/game.models';
import {
  normalizeBooleanFilter,
  normalizeCompatibilityFilterList,
  normalizeGameRatingFilterList,
  normalizeGameStatusFilterList,
  normalizeGameTypeList,
  normalizeNonNegativeNumber,
  normalizeReleaseStatusFilter,
  normalizeCopyStatusFilter,
  normalizeStringList,
} from '../utils/game-filter-utils';
import {
  normalizeGamePriority,
  normalizeGamePriorityFilterList,
} from '../utils/game-priority.util';
import { detectReviewSourceFromUrl, sanitizeExternalHttpUrlString } from '../utils/url-host.util';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from './sync-outbox-writer';
import { HtmlSanitizerService } from '../security/html-sanitizer.service';
import { normalizeGameScreenshots, normalizeGameVideos } from '../utils/game-media-normalization';
import { buildOutboxEntry, generateOperationId } from './outbox-entry.util';
import { isTasFeatureEnabled } from '../config/runtime-config';
import { normalizeGameCopies } from './game-copies';
import { dropPriceWithUnknownSource } from '../utils/price-source.util';

@Injectable({ providedIn: 'root' })
export class LocalGameRepository implements GameRepository {
  private readonly engine = inject(STORAGE_ENGINE);
  private readonly htmlSanitizer = inject(HtmlSanitizerService);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });

  async listByType(listType: ListType): Promise<GameEntry[]> {
    return this.engine.listGamesByTypeSortedByTitle(listType);
  }

  async listAll(): Promise<GameEntry[]> {
    return this.engine.listAllGames();
  }

  async upsertFromCatalog(rawResult: GameCatalogResult, targetList: ListType): Promise<GameEntry> {
    const result = dropPriceWithUnknownSource(rawResult);
    const now = new Date().toISOString();
    const normalizedGameId = this.normalizeGameId(result.igdbGameId);
    const normalizedPlatformIgdbId = this.normalizePlatformIgdbId(result.platformIgdbId);
    const normalizedPlatformName = this.normalizePlatformName(result.platform);
    const existing = await this.exists(normalizedGameId, normalizedPlatformIgdbId);
    const incomingReviewScore = result.reviewScore ?? result.metacriticScore;
    const incomingReviewUrl = result.reviewUrl ?? result.metacriticUrl;
    const incomingMetacriticScore =
      result.reviewSource === 'metacritic' ? incomingReviewScore : result.metacriticScore;
    const incomingMetacriticUrl =
      result.reviewSource === 'metacritic' ? incomingReviewUrl : result.metacriticUrl;

    if (existing?.id !== undefined) {
      const resolvedSteamAppId = this.resolveSteamAppId(result.steamAppId, existing.steamAppId);
      const updated: GameEntry = {
        ...existing,
        igdbGameId: normalizedGameId,
        title: result.title,
        customTitle: this.resolveCustomTitle(existing.customTitle, result.title),
        coverUrl: result.coverUrl,
        customCoverUrl: this.normalizeCustomCoverUrl(existing.customCoverUrl),
        coverSource: result.coverSource,
        storyline: this.normalizeTextValue(result.storyline),
        summary: this.normalizeTextValue(result.summary),
        gameType: this.resolveGameType(result.gameType, existing.gameType),
        hltbMainHours: this.resolveCompletionHours(result.hltbMainHours, existing.hltbMainHours),
        hltbMainExtraHours: this.resolveCompletionHours(
          result.hltbMainExtraHours,
          existing.hltbMainExtraHours
        ),
        hltbCompletionistHours: this.resolveCompletionHours(
          result.hltbCompletionistHours,
          existing.hltbCompletionistHours
        ),
        hltbMatchGameId: this.resolveHltbGameId(result.hltbMatchGameId, existing.hltbMatchGameId),
        hltbMatchUrl: this.resolveHltbUrl(result.hltbMatchUrl, existing.hltbMatchUrl),
        hltbMatchQueryTitle: this.resolveLookupQueryTitle(
          result.hltbMatchQueryTitle,
          existing.hltbMatchQueryTitle
        ),
        hltbMatchQueryReleaseYear: this.resolveLookupQueryReleaseYear(
          result.hltbMatchQueryReleaseYear,
          existing.hltbMatchQueryReleaseYear
        ),
        hltbMatchQueryPlatform: this.resolveLookupQueryPlatform(
          result.hltbMatchQueryPlatform,
          existing.hltbMatchQueryPlatform
        ),
        hltbMatchLocked: this.resolveMatchLock(result.hltbMatchLocked, existing.hltbMatchLocked),
        hltbFetchedAt: this.resolveFetchedAt(result.hltbFetchedAt, existing.hltbFetchedAt),
        reviewScore: this.resolveReviewScore(
          incomingReviewScore,
          existing.reviewScore ?? existing.metacriticScore
        ),
        reviewUrl: this.resolveMetacriticUrl(
          incomingReviewUrl,
          existing.reviewUrl ?? existing.metacriticUrl
        ),
        reviewSource: this.resolveReviewSource(
          result.reviewSource,
          existing.reviewSource,
          incomingReviewScore,
          incomingReviewUrl,
          existing.reviewScore ?? existing.metacriticScore,
          existing.reviewUrl ?? existing.metacriticUrl
        ),
        mobyScore: this.resolveMobyScore(result.mobyScore, existing.mobyScore),
        mobygamesGameId: this.resolveMobygamesGameId(
          result.mobygamesGameId,
          existing.mobygamesGameId
        ),
        reviewMatchQueryTitle: this.resolveLookupQueryTitle(
          result.reviewMatchQueryTitle,
          existing.reviewMatchQueryTitle
        ),
        reviewMatchQueryReleaseYear: this.resolveLookupQueryReleaseYear(
          result.reviewMatchQueryReleaseYear,
          existing.reviewMatchQueryReleaseYear
        ),
        reviewMatchQueryPlatform: this.resolveLookupQueryPlatform(
          result.reviewMatchQueryPlatform,
          existing.reviewMatchQueryPlatform
        ),
        reviewMatchPlatformIgdbId: this.resolveLookupQueryPlatformIgdbId(
          result.reviewMatchPlatformIgdbId,
          existing.reviewMatchPlatformIgdbId
        ),
        reviewMatchMobygamesGameId: this.resolveMobygamesGameId(
          result.reviewMatchMobygamesGameId,
          existing.reviewMatchMobygamesGameId
        ),
        reviewMatchLocked: this.resolveMatchLock(
          result.reviewMatchLocked,
          existing.reviewMatchLocked
        ),
        reviewFetchedAt: this.resolveFetchedAt(result.reviewFetchedAt, existing.reviewFetchedAt),
        metacriticScore: this.resolveMetacriticScore(
          incomingMetacriticScore,
          existing.metacriticScore
        ),
        metacriticUrl: this.resolveMetacriticUrl(incomingMetacriticUrl, existing.metacriticUrl),
        similarGameIgdbIds: this.resolveGameIdList(
          result.similarGameIgdbIds,
          existing.similarGameIgdbIds
        ),
        collections: this.normalizeTextList(result.collections),
        collectionIds: this.resolveCollectionIds(result.collectionIds, existing.collectionIds),
        developers: this.normalizeTextList(result.developers),
        franchises: this.normalizeTextList(result.franchises),
        genres: this.normalizeTextList(result.genres),
        themes:
          result.themes === undefined
            ? this.normalizeTextList(existing.themes)
            : this.normalizeTextList(result.themes),
        themeIds:
          result.themeIds === undefined
            ? this.normalizePositiveIntegerList(existing.themeIds)
            : this.normalizePositiveIntegerList(result.themeIds),
        keywords:
          result.keywords === undefined
            ? this.normalizeTextList(existing.keywords)
            : this.normalizeTextList(result.keywords),
        keywordIds:
          result.keywordIds === undefined
            ? this.normalizePositiveIntegerList(existing.keywordIds)
            : this.normalizePositiveIntegerList(result.keywordIds),
        websites:
          result.websites === undefined
            ? this.normalizeWebsites(existing.websites)
            : this.normalizeWebsites(result.websites),
        ...(result.steamAppId !== undefined
          ? { steamAppId: resolvedSteamAppId }
          : resolvedSteamAppId !== null
            ? { steamAppId: resolvedSteamAppId }
            : {}),
        priceSource: this.resolvePriceSource(result.priceSource, existing.priceSource),
        priceFetchedAt: this.resolveFetchedAt(result.priceFetchedAt, existing.priceFetchedAt),
        priceAmount: this.resolvePriceAmount(result.priceAmount, existing.priceAmount),
        priceCurrency: this.resolvePriceCurrency(result.priceCurrency, existing.priceCurrency),
        priceRegularAmount: this.resolvePriceAmount(
          result.priceRegularAmount,
          existing.priceRegularAmount
        ),
        priceDiscountPercent: this.resolvePriceDiscountPercent(
          result.priceDiscountPercent,
          existing.priceDiscountPercent
        ),
        priceIsFree: this.resolvePriceIsFree(result.priceIsFree, existing.priceIsFree),
        priceUrl: this.resolvePriceUrl(result.priceUrl, existing.priceUrl),
        psPricesMatchLocked: this.resolveMatchLock(
          result.psPricesMatchLocked,
          existing.psPricesMatchLocked
        ),
        screenshots:
          result.screenshots === undefined
            ? normalizeGameScreenshots(existing.screenshots, { maxItems: 20 })
            : normalizeGameScreenshots(result.screenshots, { maxItems: 20 }),
        videos:
          result.videos === undefined
            ? normalizeGameVideos(existing.videos, { maxItems: 5 })
            : normalizeGameVideos(result.videos, { maxItems: 5 }),
        publishers: this.normalizeTextList(result.publishers),
        platform: normalizedPlatformName,
        platformIgdbId: normalizedPlatformIgdbId,
        customPlatform: this.resolveCustomPlatformName(
          existing.customPlatform,
          existing.customPlatformIgdbId,
          normalizedPlatformName,
          normalizedPlatformIgdbId
        ),
        customPlatformIgdbId: this.resolveCustomPlatformIgdbId(
          existing.customPlatformIgdbId,
          existing.customPlatform,
          normalizedPlatformName,
          normalizedPlatformIgdbId
        ),
        tagIds: this.normalizeTagIds(existing.tagIds),
        notes: this.normalizeNotes(existing.notes),
        releaseDate: result.releaseDate,
        releaseYear: result.releaseYear,
        status: this.normalizeStatus(existing.status),
        rating: this.normalizeRating(existing.rating),
        listType: targetList,
        enteredCollectionAt:
          existing.listType === targetList
            ? (existing.enteredCollectionAt ?? null)
            : targetList === 'collection'
              ? now
              : null,
        updatedAt: now,
      };

      await this.withOutboxTransaction(['games'], () =>
        this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
      );
      return updated;
    }

    const normalizedSteamAppId = this.normalizeSteamAppId(result.steamAppId);
    const created: GameEntry = {
      igdbGameId: normalizedGameId,
      title: result.title,
      customTitle: null,
      coverUrl: result.coverUrl,
      customCoverUrl: null,
      coverSource: result.coverSource,
      storyline: this.normalizeTextValue(result.storyline),
      summary: this.normalizeTextValue(result.summary),
      gameType: this.normalizeGameType(result.gameType),
      hltbMainHours: this.normalizeCompletionHours(result.hltbMainHours),
      hltbMainExtraHours: this.normalizeCompletionHours(result.hltbMainExtraHours),
      hltbCompletionistHours: this.normalizeCompletionHours(result.hltbCompletionistHours),
      hltbMatchGameId: this.normalizeHltbGameId(result.hltbMatchGameId),
      hltbMatchUrl: this.normalizeHltbUrl(result.hltbMatchUrl),
      hltbMatchQueryTitle: this.normalizeLookupQueryTitle(result.hltbMatchQueryTitle),
      hltbMatchQueryReleaseYear: this.normalizeLookupQueryReleaseYear(
        result.hltbMatchQueryReleaseYear
      ),
      hltbMatchQueryPlatform: this.normalizeLookupQueryPlatform(result.hltbMatchQueryPlatform),
      hltbMatchLocked: this.normalizeMatchLock(result.hltbMatchLocked),
      hltbFetchedAt: this.normalizeFetchedAt(result.hltbFetchedAt),
      reviewScore: this.normalizeReviewScore(result.reviewScore ?? result.metacriticScore),
      reviewUrl: this.normalizeMetacriticUrl(incomingReviewUrl),
      reviewSource: this.normalizeReviewSource(
        result.reviewSource,
        incomingReviewScore,
        incomingReviewUrl
      ),
      mobyScore: this.normalizeMobyScore(result.mobyScore),
      mobygamesGameId: this.normalizeMobygamesGameId(result.mobygamesGameId),
      reviewMatchQueryTitle: this.normalizeLookupQueryTitle(result.reviewMatchQueryTitle),
      reviewMatchQueryReleaseYear: this.normalizeLookupQueryReleaseYear(
        result.reviewMatchQueryReleaseYear
      ),
      reviewMatchQueryPlatform: this.normalizeLookupQueryPlatform(result.reviewMatchQueryPlatform),
      reviewMatchPlatformIgdbId: this.normalizeLookupQueryPlatformIgdbId(
        result.reviewMatchPlatformIgdbId
      ),
      reviewMatchMobygamesGameId: this.normalizeMobygamesGameId(result.reviewMatchMobygamesGameId),
      reviewMatchLocked: this.normalizeMatchLock(result.reviewMatchLocked),
      reviewFetchedAt: this.normalizeFetchedAt(result.reviewFetchedAt),
      metacriticScore: this.normalizeMetacriticScore(incomingMetacriticScore),
      metacriticUrl: this.normalizeMetacriticUrl(incomingMetacriticUrl),
      similarGameIgdbIds: this.normalizeGameIdList(result.similarGameIgdbIds),
      collections: this.normalizeTextList(result.collections),
      collectionIds: this.resolveCollectionIds(result.collectionIds, undefined),
      developers: this.normalizeTextList(result.developers),
      franchises: this.normalizeTextList(result.franchises),
      genres: this.normalizeTextList(result.genres),
      themes: this.normalizeTextList(result.themes),
      themeIds: this.normalizePositiveIntegerList(result.themeIds),
      keywords: this.normalizeTextList(result.keywords),
      keywordIds: this.normalizePositiveIntegerList(result.keywordIds),
      websites: this.normalizeWebsites(result.websites),
      ...(normalizedSteamAppId !== null ? { steamAppId: normalizedSteamAppId } : {}),
      priceSource: this.normalizePriceSource(result.priceSource),
      priceFetchedAt: this.normalizeFetchedAt(result.priceFetchedAt),
      priceAmount: this.normalizePriceAmount(result.priceAmount),
      priceCurrency: this.normalizePriceCurrency(result.priceCurrency),
      priceRegularAmount: this.normalizePriceAmount(result.priceRegularAmount),
      priceDiscountPercent: this.normalizePriceDiscountPercent(result.priceDiscountPercent),
      priceIsFree: this.normalizePriceIsFree(result.priceIsFree),
      priceUrl: this.normalizePriceUrl(result.priceUrl),
      psPricesMatchLocked: this.normalizeMatchLock(result.psPricesMatchLocked),
      screenshots: normalizeGameScreenshots(result.screenshots, { maxItems: 20 }),
      videos: normalizeGameVideos(result.videos, { maxItems: 5 }),
      publishers: this.normalizeTextList(result.publishers),
      platform: normalizedPlatformName,
      platformIgdbId: normalizedPlatformIgdbId,
      customPlatform: null,
      customPlatformIgdbId: null,
      tagIds: [],
      notes: null,
      releaseDate: result.releaseDate,
      releaseYear: result.releaseYear,
      status: null,
      rating: null,
      // No priority key: the server reads a null as a clear, and another device may have set one.
      listType: targetList,
      enteredCollectionAt: targetList === 'collection' ? now : null,
      createdAt: now,
      updatedAt: now,
    };

    return this.withOutboxTransaction(['games'], () =>
      this.engine.addGame(created).then((id) => {
        const createdGame: GameEntry = { ...created, id };
        return this.queueGameUpsert(createdGame).then(() => createdGame);
      })
    );
  }

  async moveToList(
    igdbGameId: string,
    platformIgdbId: number,
    targetList: ListType
  ): Promise<void> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return;
    }

    const existingId = existing.id;

    const now = new Date().toISOString();
    const enteredCollectionAt =
      existing.listType === targetList
        ? existing.enteredCollectionAt
        : targetList === 'collection'
          ? now
          : null;
    await this.withOutboxTransaction(['games'], () =>
      this.engine
        .updateGame(existingId, {
          listType: targetList,
          enteredCollectionAt,
          updatedAt: now,
        })
        .then(() => this.exists(igdbGameId, platformIgdbId))
        .then((updated) => (updated ? this.queueGameUpsert(updated) : Promise.resolve()))
    );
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
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }
    const existingId = existing.id;

    const changes: Partial<GameEntry> = {};

    if (timestamps.createdAt !== undefined && timestamps.createdAt !== existing.createdAt) {
      changes.createdAt = timestamps.createdAt;
    }

    if (timestamps.updatedAt !== undefined && timestamps.updatedAt !== existing.updatedAt) {
      changes.updatedAt = timestamps.updatedAt;
    }

    if (
      timestamps.enteredCollectionAt !== undefined &&
      timestamps.enteredCollectionAt !== existing.enteredCollectionAt
    ) {
      changes.enteredCollectionAt = timestamps.enteredCollectionAt;
    }

    if (
      timestamps.completedAt !== undefined &&
      timestamps.completedAt !== (existing.completedAt ?? null)
    ) {
      changes.completedAt = timestamps.completedAt;
    }

    if (Object.keys(changes).length === 0) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      ...changes,
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.updateGame(existingId, changes).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async remove(igdbGameId: string, platformIgdbId: number): Promise<void> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return;
    }

    const existingId = existing.id;

    await this.withOutboxTransaction(['games'], () =>
      this.engine
        .deleteGame(existingId)
        .then(() => this.queueGameDelete(igdbGameId, platformIgdbId))
    );
  }

  async exists(igdbGameId: string, platformIgdbId: number): Promise<GameEntry | undefined> {
    const normalizedGameId = typeof igdbGameId === 'string' ? igdbGameId.trim() : '';

    if (normalizedGameId.length === 0) {
      return undefined;
    }

    if (
      typeof platformIgdbId !== 'number' ||
      !Number.isInteger(platformIgdbId) ||
      platformIgdbId <= 0
    ) {
      return undefined;
    }

    return this.engine.getGameByIdentity(normalizedGameId, platformIgdbId);
  }

  async updateCover(
    igdbGameId: string,
    platformIgdbId: number,
    coverUrl: string | null,
    coverSource: CoverSource
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      coverUrl,
      coverSource,
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGameStatus(
    igdbGameId: string,
    platformIgdbId: number,
    status: GameStatus | null
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const now = new Date().toISOString();
    const nextStatus = this.normalizeStatus(status);
    const updated: GameEntry = {
      ...existing,
      status: nextStatus,
      completedAt: resolveCompletedAt(existing, nextStatus, now),
      updatedAt: now,
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGameRating(
    igdbGameId: string,
    platformIgdbId: number,
    rating: GameRating | null
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      rating: this.normalizeRating(rating),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGamePriority(
    igdbGameId: string,
    platformIgdbId: number,
    priority: GamePriority | null
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      priority: normalizeGamePriority(priority),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  /**
   * Adds and removes tags, keeping the game's other tags. Resolves to whether anything was
   * written: false for a game that already matches or no longer exists.
   *
   * Reads and writes in one transaction, so a sync pull can't change the game's tags or delete
   * an added tag in between.
   */
  async updateGameTags(
    igdbGameId: string,
    platformIgdbId: number,
    changes: TagChanges
  ): Promise<boolean> {
    const written = await this.engine.runInTransaction(['games', 'tags', 'outbox'], async () => {
      const existing = await this.exists(igdbGameId, platformIgdbId);

      if (existing?.id === undefined) {
        return false;
      }

      const knownTagIds = new Set((await this.listTags()).map((tag) => tag.id));
      const currentTagIds = this.normalizeTagIds(existing.tagIds);
      const nextTagIds = this.normalizeTagIds([
        ...currentTagIds.filter((tagId) => !changes.removeTagIds.includes(tagId)),
        ...changes.addTagIds.filter((tagId) => knownTagIds.has(tagId)),
      ]);
      const isUnchanged =
        nextTagIds.length === currentTagIds.length &&
        nextTagIds.every((tagId) => currentTagIds.includes(tagId));

      if (isUnchanged) {
        return false;
      }

      const updated: GameEntry = {
        ...existing,
        tagIds: nextTagIds,
        updatedAt: new Date().toISOString(),
      };
      await this.engine.putGame(updated);
      await this.queueGameUpsert(updated);
      return true;
    });

    if (written) {
      this.requestSyncNow();
    }

    return written;
  }

  async setGameTags(
    igdbGameId: string,
    platformIgdbId: number,
    tagIds: number[]
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      tagIds: this.normalizeTagIds(tagIds),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGameNotes(
    igdbGameId: string,
    platformIgdbId: number,
    notes: string | null
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      notes: this.normalizeNotes(notes),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGameCopy(
    igdbGameId: string,
    platformIgdbId: number,
    locationId: string,
    present: boolean,
    addedAt?: string
  ): Promise<GameEntry | undefined> {
    // Read and write in one transaction, so a sync pull can't change the copies in between.
    return this.withOutboxTransaction(['games'], async () => {
      const existing = await this.exists(igdbGameId, platformIgdbId);

      if (existing?.id === undefined) {
        return undefined;
      }

      const current = normalizeGameCopies(existing.copies);
      const hasCopy = current.some((copy) => copy.locationId === locationId);

      if (hasCopy === present) {
        return existing;
      }

      const updated: GameEntry = {
        ...existing,
        copies: present
          ? [...current, { locationId, addedAt: addedAt ?? new Date().toISOString() }]
          : current.filter((copy) => copy.locationId !== locationId),
        updatedAt: new Date().toISOString(),
      };
      await this.engine.putGame(updated);
      await this.queueGameUpsert(updated);
      return updated;
    });
  }

  async setGameCustomCover(
    igdbGameId: string,
    platformIgdbId: number,
    customCoverUrl: string | null
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      customCoverUrl: this.normalizeCustomCoverUrl(customCoverUrl),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async promoteLegacyCoverToCustomCover(
    igdbGameId: string,
    platformIgdbId: number,
    coverUrl: string,
    coverSource: CoverSource
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const updated: GameEntry = {
      ...existing,
      coverUrl,
      coverSource,
      customCoverUrl: this.normalizeCustomCoverUrl(coverUrl),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async setGameCustomMetadata(
    igdbGameId: string,
    platformIgdbId: number,
    customizations: {
      title?: string | null;
      platform?: { name: string; igdbId: number } | null;
    }
  ): Promise<GameEntry | undefined> {
    const existing = await this.exists(igdbGameId, platformIgdbId);

    if (existing?.id === undefined) {
      return undefined;
    }

    const nextCustomTitle =
      customizations.title === undefined
        ? this.normalizeCustomTitle(existing.customTitle, existing.title)
        : this.normalizeCustomTitle(customizations.title, existing.title);
    const nextCustomPlatformName =
      customizations.platform === undefined
        ? this.normalizeCustomPlatformName(
            existing.customPlatform,
            existing.platform,
            existing.platformIgdbId,
            existing.platformIgdbId
          )
        : this.normalizeCustomPlatformName(
            customizations.platform?.name ?? null,
            existing.platform,
            customizations.platform?.igdbId ?? null,
            existing.platformIgdbId
          );
    const nextCustomPlatformIgdbId =
      customizations.platform === undefined
        ? this.normalizeCustomPlatformIgdbId(
            existing.customPlatformIgdbId,
            existing.customPlatform,
            existing.platform,
            existing.platformIgdbId
          )
        : this.normalizeCustomPlatformIgdbId(
            customizations.platform?.igdbId ?? null,
            customizations.platform?.name ?? null,
            existing.platform,
            existing.platformIgdbId
          );

    const updated: GameEntry = {
      ...existing,
      customTitle: nextCustomTitle,
      customPlatform: nextCustomPlatformName,
      customPlatformIgdbId: nextCustomPlatformIgdbId,
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['games'], () =>
      this.engine.putGame(updated).then(() => this.queueGameUpsert(updated))
    );
    return updated;
  }

  async listTags(): Promise<Tag[]> {
    return this.engine.listTagsSortedByName();
  }

  async upsertTag(tag: { id?: number; name: string; color: string }): Promise<Tag> {
    const normalizedName = tag.name.trim();
    const now = new Date().toISOString();
    const existingByName = await this.engine.getTagByNameIgnoreCase(normalizedName);

    if (existingByName?.id !== undefined && existingByName.id !== tag.id) {
      const updatedByName: Tag = {
        ...existingByName,
        color: tag.color,
        updatedAt: now,
      };

      await this.withOutboxTransaction(['tags'], () =>
        this.engine.putTag(updatedByName).then(() => this.queueTagUpsert(updatedByName))
      );
      return updatedByName;
    }

    if (tag.id !== undefined) {
      const existingById = await this.engine.getTag(tag.id);

      if (existingById) {
        const updatedById: Tag = {
          ...existingById,
          name: normalizedName,
          color: tag.color,
          updatedAt: now,
        };

        await this.withOutboxTransaction(['tags'], () =>
          this.engine.putTag(updatedById).then(() => this.queueTagUpsert(updatedById))
        );
        return updatedById;
      }
    }

    const created: Tag = {
      name: normalizedName,
      color: tag.color,
      createdAt: now,
      updatedAt: now,
    };
    return this.withOutboxTransaction(['tags'], () =>
      this.engine.addTag(created).then((createdId) => {
        const createdTag: Tag = { ...created, id: createdId };
        return this.queueTagUpsert(createdTag).then(() => createdTag);
      })
    );
  }

  async deleteTag(tagId: number): Promise<void> {
    await this.withOutboxTransaction(['tags', 'games'], async () => {
      await this.engine.deleteTag(tagId);
      await this.queueTagDelete(tagId);

      const games = await this.engine.listAllGames();
      const now = new Date().toISOString();

      for (const game of games) {
        const currentTagIds = this.normalizeTagIds(game.tagIds);
        const nextTagIds = currentTagIds.filter((id) => id !== tagId);

        if (nextTagIds.length === currentTagIds.length || game.id === undefined) {
          continue;
        }

        await this.engine.updateGame(game.id, {
          tagIds: nextTagIds,
          updatedAt: now,
        });

        await this.queueGameUpsert({
          ...game,
          tagIds: nextTagIds,
          updatedAt: now,
        });
      }
    });
  }

  async listViews(listType: ListType): Promise<GameListView[]> {
    return this.engine.listViewsByTypeSortedByName(listType);
  }

  async getView(viewId: number): Promise<GameListView | undefined> {
    return this.engine.getView(viewId);
  }

  async createView(view: {
    name: string;
    listType: ListType;
    filters: GameListFilters;
    groupBy: GameGroupByField;
  }): Promise<GameListView> {
    const now = new Date().toISOString();
    const created: GameListView = {
      name: this.normalizeViewName(view.name),
      listType: view.listType,
      filters: this.normalizeViewFilters(view.filters, view.listType),
      groupBy: this.normalizeGroupBy(view.groupBy),
      createdAt: now,
      updatedAt: now,
    };
    return this.withOutboxTransaction(['views'], () =>
      this.engine.addView(created).then((createdId) => {
        const stored = { ...created, id: createdId };
        return this.queueViewUpsert(stored).then(() => stored);
      })
    );
  }

  async updateView(
    viewId: number,
    updates: { name?: string; filters?: GameListFilters; groupBy?: GameGroupByField }
  ): Promise<GameListView | undefined> {
    const existing = await this.engine.getView(viewId);

    if (!existing) {
      return undefined;
    }

    const updated: GameListView = {
      ...existing,
      name: updates.name !== undefined ? this.normalizeViewName(updates.name) : existing.name,
      filters:
        updates.filters !== undefined
          ? this.normalizeViewFilters(updates.filters, existing.listType)
          : this.normalizeViewFilters(existing.filters, existing.listType),
      groupBy:
        updates.groupBy !== undefined
          ? this.normalizeGroupBy(updates.groupBy)
          : this.normalizeGroupBy(existing.groupBy),
      updatedAt: new Date().toISOString(),
    };

    await this.withOutboxTransaction(['views'], () =>
      this.engine.putView(updated).then(() => this.queueViewUpsert(updated))
    );
    return updated;
  }

  async deleteView(viewId: number): Promise<void> {
    await this.withOutboxTransaction(['views'], () =>
      this.engine.deleteView(viewId).then(() => this.queueViewDelete(viewId))
    );
  }

  private async withOutboxTransaction<T>(
    scope: ReadonlyArray<StorageScope>,
    action: () => Promise<T>
  ): Promise<T> {
    if (!this.outboxWriter) {
      return action();
    }

    return this.engine
      .runInTransaction([...scope, 'outbox'], () => action())
      .then((result) => {
        this.requestSyncNow();
        return result;
      });
  }

  private queueGameUpsert(game: GameEntry): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'game',
      operation: 'upsert',
      payload: game,
    });
  }

  private queueGameDelete(igdbGameId: string, platformIgdbId: number): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'game',
      operation: 'delete',
      payload: { igdbGameId, platformIgdbId },
    });
  }

  private queueTagUpsert(tag: Tag): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'tag',
      operation: 'upsert',
      payload: tag,
    });
  }

  private queueTagDelete(id: number): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'tag',
      operation: 'delete',
      payload: { id },
    });
  }

  private queueViewUpsert(view: GameListView): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'view',
      operation: 'upsert',
      payload: view,
    });
  }

  private queueViewDelete(id: number): Promise<void> {
    if (!this.outboxWriter) {
      return Promise.resolve();
    }

    return this.enqueueOutboxEntry({
      entityType: 'view',
      operation: 'delete',
      payload: { id },
    });
  }

  private enqueueOutboxEntry(request: {
    entityType: OutboxEntry['entityType'];
    operation: OutboxEntry['operation'];
    payload: OutboxEntry['payload'];
  }): Promise<void> {
    const entry = buildOutboxEntry(request, () => this.generateOperationId());

    return this.engine.putOutboxEntry(entry).then(() => {
      try {
        this.outboxWriter?.onOutboxEntryEnqueued?.(entry);
      } catch {
        // Keep outbox persistence resilient if optional observability hook fails.
      }
    });
  }

  private requestSyncNow(): void {
    if (!this.outboxWriter?.syncNow) {
      return;
    }

    try {
      void this.outboxWriter.syncNow().catch(() => undefined);
    } catch {
      // Keep sync trigger best-effort and non-fatal.
    }
  }

  private generateOperationId(): string {
    return generateOperationId();
  }

  private normalizeTagIds(tagIds: number[] | undefined): number[] {
    if (!Array.isArray(tagIds)) {
      return [];
    }

    return [
      ...new Set(tagIds.filter((id) => Number.isInteger(id) && id > 0).map((id) => Math.trunc(id))),
    ];
  }

  private normalizeTextList(values: string[] | undefined): string[] {
    if (!Array.isArray(values)) {
      return [];
    }

    return [
      ...new Set(
        values
          .map((value) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value) => value.length > 0)
      ),
    ];
  }

  private normalizeGameIdList(values: string[] | undefined): string[] {
    if (!Array.isArray(values)) {
      return [];
    }

    return [
      ...new Set(
        values
          .map((value) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value) => /^\d+$/.test(value))
      ),
    ];
  }

  /**
   * Series ids stay unset until they are known: the server backfills games whose payload has no
   * `collectionIds` array, so an invented `[]` pushed from here would stop that backfill, or
   * overwrite ids the server already filled in.
   */
  private resolveCollectionIds(
    incoming: number[] | null | undefined,
    existing: number[] | null | undefined
  ): number[] | undefined {
    if (Array.isArray(incoming)) {
      return this.normalizePositiveIntegerList(incoming);
    }

    return Array.isArray(existing) ? this.normalizePositiveIntegerList(existing) : undefined;
  }

  private normalizePositiveIntegerList(values: number[] | undefined): number[] {
    if (!Array.isArray(values)) {
      return [];
    }

    return [...new Set(values.filter((value) => Number.isInteger(value) && value > 0))];
  }

  private normalizeWebsites(values: GameWebsite[] | undefined): GameWebsite[] {
    if (!Array.isArray(values)) {
      return [];
    }

    const normalized: GameWebsite[] = [];
    const seen = new Set<string>();

    for (const entry of values) {
      const provider = this.normalizeWebsiteProvider(entry.provider);
      const url = sanitizeExternalHttpUrlString(entry.url);
      if (url === null) {
        continue;
      }

      const dedupeKey = url;
      if (seen.has(dedupeKey)) {
        continue;
      }

      seen.add(dedupeKey);
      normalized.push({
        provider,
        providerLabel:
          provider !== null
            ? this.normalizeWebsiteProviderLabel(entry.providerLabel, provider)
            : this.normalizeLookupQueryTitle(entry.providerLabel),
        url,
        typeId: this.normalizeLookupQueryPlatformIgdbId(entry.typeId),
        typeName: this.normalizeLookupQueryTitle(entry.typeName),
        trusted: this.normalizeMatchLock(entry.trusted),
      });
    }

    return normalized;
  }

  private normalizeCompletionHours(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private normalizeMetacriticScore(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return null;
    }

    const normalized = Math.round(value);

    if (!Number.isInteger(normalized) || normalized <= 0 || normalized > 100) {
      return null;
    }

    return normalized;
  }

  private normalizeReviewScore(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private normalizeExternalUrl(value: string | null | undefined): string | null {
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

  private normalizeMetacriticUrl(value: string | null | undefined): string | null {
    return this.normalizeExternalUrl(value);
  }

  private normalizeReviewSource(
    value: GameCatalogResult['reviewSource'] | undefined,
    _score: number | null | undefined,
    url: string | null | undefined
  ): GameEntry['reviewSource'] {
    if (value === 'metacritic' || value === 'mobygames') {
      return value;
    }

    const normalizedUrl = this.normalizeMetacriticUrl(url);
    if (normalizedUrl !== null) {
      const detected = detectReviewSourceFromUrl(normalizedUrl);
      if (detected !== null) {
        return detected;
      }
    }

    return null;
  }

  private normalizeMobyScore(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 10) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private normalizeMobygamesGameId(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }

    return value;
  }

  private normalizeHltbGameId(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }

    return value;
  }

  private normalizeHltbUrl(value: string | null | undefined): string | null {
    return this.normalizeExternalUrl(value);
  }

  private normalizeLookupQueryTitle(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
  }

  private normalizeLookupQueryPlatform(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
  }

  private normalizeLookupQueryReleaseYear(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }
    return value;
  }

  private normalizeLookupQueryPlatformIgdbId(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }
    return value;
  }

  private normalizeMatchLock(value: boolean | null | undefined): boolean | null {
    return typeof value === 'boolean' ? value : null;
  }

  private normalizeSteamAppId(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }

    return value;
  }

  private normalizeWebsiteProvider(value: unknown): GameWebsite['provider'] | null {
    return value === 'steam' ||
      value === 'playstation' ||
      value === 'xbox' ||
      value === 'nintendo' ||
      value === 'epic' ||
      value === 'gog' ||
      value === 'itch' ||
      value === 'apple' ||
      value === 'android' ||
      value === 'amazon' ||
      value === 'oculus' ||
      value === 'gamejolt' ||
      value === 'kartridge' ||
      value === 'utomik' ||
      value === 'unknown'
      ? value
      : null;
  }

  private normalizeWebsiteProviderLabel(
    value: string | null | undefined,
    provider: Exclude<GameWebsite['provider'], null>
  ): string {
    const normalized = typeof value === 'string' ? value.trim() : '';
    if (normalized.length > 0) {
      return normalized;
    }

    switch (provider) {
      case 'steam':
        return 'Steam';
      case 'playstation':
        return 'PlayStation';
      case 'xbox':
        return 'Xbox';
      case 'nintendo':
        return 'Nintendo';
      case 'epic':
        return 'Epic Games Store';
      case 'gog':
        return 'GOG';
      case 'itch':
        return 'itch.io';
      case 'apple':
        return 'Apple App Store';
      case 'android':
        return 'Google Play';
      case 'amazon':
        return 'Amazon';
      case 'oculus':
        return 'Meta Quest';
      case 'gamejolt':
        return 'Game Jolt';
      case 'kartridge':
        return 'Kartridge';
      case 'utomik':
        return 'Utomik';
      default:
        return 'Unknown Store';
    }
  }

  private normalizePriceSource(
    value: GameCatalogResult['priceSource'] | undefined
  ): GameEntry['priceSource'] {
    return value === 'steam_store' || value === 'playstation_store' || value === 'nintendo_eshop'
      ? value
      : null;
  }

  private normalizeFetchedAt(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
  }

  private normalizePriceAmount(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return null;
    }

    return Math.round(value * 100) / 100;
  }

  private normalizePriceCurrency(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return /^[A-Z]{3}$/.test(normalized) ? normalized : null;
  }

  private normalizePriceDiscountPercent(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
      return null;
    }

    return Math.round(value * 100) / 100;
  }

  private normalizePriceIsFree(value: boolean | null | undefined): boolean | null {
    return typeof value === 'boolean' ? value : null;
  }

  private normalizePriceUrl(value: string | null | undefined): string | null {
    return this.normalizeExternalUrl(value);
  }

  private normalizeGameType(value: unknown): GameEntry['gameType'] {
    if (
      value === 'main_game' ||
      value === 'dlc_addon' ||
      value === 'expansion' ||
      value === 'bundle' ||
      value === 'standalone_expansion' ||
      value === 'mod' ||
      value === 'episode' ||
      value === 'season' ||
      value === 'remake' ||
      value === 'remaster' ||
      value === 'expanded_game' ||
      value === 'port' ||
      value === 'fork' ||
      value === 'pack' ||
      value === 'update'
    ) {
      return value;
    }

    return null;
  }

  private resolveGameType(
    incoming: GameCatalogResult['gameType'] | undefined,
    existing: GameEntry['gameType'] | undefined
  ): GameEntry['gameType'] {
    if (incoming === undefined) {
      return this.normalizeGameType(existing);
    }

    return this.normalizeGameType(incoming);
  }

  private resolveCompletionHours(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeCompletionHours(existing);
    }

    return this.normalizeCompletionHours(incoming);
  }

  private resolveMetacriticScore(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeMetacriticScore(existing);
    }

    return this.normalizeMetacriticScore(incoming);
  }

  private resolveReviewScore(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeReviewScore(existing);
    }

    return this.normalizeReviewScore(incoming);
  }

  private resolveMetacriticUrl(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizeMetacriticUrl(existing);
    }

    return this.normalizeMetacriticUrl(incoming);
  }

  private resolveReviewSource(
    incoming: GameCatalogResult['reviewSource'] | undefined,
    existing: GameEntry['reviewSource'] | undefined,
    incomingScore: number | null | undefined,
    incomingUrl: string | null | undefined,
    existingScore: number | null | undefined,
    existingUrl: string | null | undefined
  ): GameEntry['reviewSource'] {
    if (incoming === undefined) {
      return this.normalizeReviewSource(existing, existingScore, existingUrl);
    }

    return this.normalizeReviewSource(incoming, incomingScore, incomingUrl);
  }

  private resolveMobyScore(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeMobyScore(existing);
    }

    return this.normalizeMobyScore(incoming);
  }

  private resolveMobygamesGameId(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeMobygamesGameId(existing);
    }

    return this.normalizeMobygamesGameId(incoming);
  }

  private resolveHltbGameId(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeHltbGameId(existing);
    }

    return this.normalizeHltbGameId(incoming);
  }

  private resolveHltbUrl(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizeHltbUrl(existing);
    }

    return this.normalizeHltbUrl(incoming);
  }

  private resolveLookupQueryTitle(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizeLookupQueryTitle(existing);
    }
    return this.normalizeLookupQueryTitle(incoming);
  }

  private resolveLookupQueryPlatform(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizeLookupQueryPlatform(existing);
    }
    return this.normalizeLookupQueryPlatform(incoming);
  }

  private resolveLookupQueryReleaseYear(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeLookupQueryReleaseYear(existing);
    }
    return this.normalizeLookupQueryReleaseYear(incoming);
  }

  private resolveLookupQueryPlatformIgdbId(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeLookupQueryPlatformIgdbId(existing);
    }
    return this.normalizeLookupQueryPlatformIgdbId(incoming);
  }

  private resolveMatchLock(
    incoming: boolean | null | undefined,
    existing: boolean | null | undefined
  ): boolean | null {
    if (incoming === undefined) {
      return this.normalizeMatchLock(existing);
    }
    return this.normalizeMatchLock(incoming);
  }

  private resolveSteamAppId(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizeSteamAppId(existing);
    }

    return this.normalizeSteamAppId(incoming);
  }

  private resolvePriceSource(
    incoming: GameCatalogResult['priceSource'] | undefined,
    existing: GameEntry['priceSource'] | undefined
  ): GameEntry['priceSource'] {
    if (incoming === undefined) {
      return this.normalizePriceSource(existing);
    }
    return this.normalizePriceSource(incoming);
  }

  private resolveFetchedAt(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizeFetchedAt(existing);
    }
    return this.normalizeFetchedAt(incoming);
  }

  private resolvePriceAmount(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizePriceAmount(existing);
    }
    return this.normalizePriceAmount(incoming);
  }

  private resolvePriceCurrency(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizePriceCurrency(existing);
    }
    return this.normalizePriceCurrency(incoming);
  }

  private resolvePriceDiscountPercent(
    incoming: number | null | undefined,
    existing: number | null | undefined
  ): number | null {
    if (incoming === undefined) {
      return this.normalizePriceDiscountPercent(existing);
    }
    return this.normalizePriceDiscountPercent(incoming);
  }

  private resolvePriceIsFree(
    incoming: boolean | null | undefined,
    existing: boolean | null | undefined
  ): boolean | null {
    if (incoming === undefined) {
      return this.normalizePriceIsFree(existing);
    }
    return this.normalizePriceIsFree(incoming);
  }

  private resolvePriceUrl(
    incoming: string | null | undefined,
    existing: string | null | undefined
  ): string | null {
    if (incoming === undefined) {
      return this.normalizePriceUrl(existing);
    }
    return this.normalizePriceUrl(incoming);
  }

  private resolveGameIdList(
    incoming: string[] | undefined,
    existing: string[] | undefined
  ): string[] {
    if (incoming === undefined) {
      return this.normalizeGameIdList(existing);
    }

    return this.normalizeGameIdList(incoming);
  }

  private normalizeStatus(value: GameStatus | null | undefined): GameStatus | null {
    if (
      value === 'completed' ||
      value === 'dropped' ||
      value === 'playing' ||
      value === 'paused' ||
      value === 'replay' ||
      value === 'wantToPlay'
    ) {
      return value;
    }

    return null;
  }

  private normalizeRating(value: GameRating | null | undefined): GameRating | null {
    if (value !== null && value !== undefined && GAME_RATING_VALUES.includes(value)) {
      return value;
    }

    return null;
  }

  private normalizeGameId(value: string): string {
    const normalized = value.trim();

    if (normalized.length === 0) {
      throw new Error('IGDB game id is required.');
    }

    return normalized;
  }

  private normalizePlatformIgdbId(value: number | null | undefined): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new Error('IGDB platform id is required.');
    }

    return value;
  }

  private normalizePlatformName(value: string | null | undefined): string {
    const normalized = typeof value === 'string' ? value.trim() : '';

    if (normalized.length === 0) {
      throw new Error('Platform is required.');
    }

    return normalized;
  }

  private normalizeTextValue(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 0 ? normalized : null;
  }

  private normalizeCustomCoverUrl(value: string | null | undefined): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';

    if (normalized.length === 0) {
      return null;
    }

    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(normalized)) {
      return normalized;
    }

    if (/^(https?:\/\/|\/\/)/i.test(normalized)) {
      return sanitizeExternalHttpUrlString(normalized);
    }

    return null;
  }

  private normalizeNotes(value: string | null | undefined): string | null {
    return this.htmlSanitizer.sanitizeNotesOrNull(value);
  }

  private normalizeCustomTitle(
    value: string | null | undefined,
    defaultTitle: string
  ): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';

    if (normalized.length === 0) {
      return null;
    }

    return normalized === defaultTitle ? null : normalized;
  }

  private normalizeCustomPlatformName(
    value: string | null | undefined,
    defaultPlatformName: string,
    candidatePlatformId: number | null | undefined,
    defaultPlatformIgdbId: number
  ): string | null {
    const normalized = typeof value === 'string' ? value.trim() : '';
    const normalizedCandidateId = this.normalizeOptionalPlatformIgdbId(candidatePlatformId);

    if (normalized.length === 0 || normalizedCandidateId === null) {
      return null;
    }

    return normalized === defaultPlatformName && normalizedCandidateId === defaultPlatformIgdbId
      ? null
      : normalized;
  }

  private normalizeCustomPlatformIgdbId(
    value: number | null | undefined,
    candidatePlatformName: string | null | undefined,
    defaultPlatformName: string,
    defaultPlatformIgdbId: number
  ): number | null {
    const normalizedId = this.normalizeOptionalPlatformIgdbId(value);
    const normalizedName =
      typeof candidatePlatformName === 'string' ? candidatePlatformName.trim() : '';

    if (normalizedId === null || normalizedName.length === 0) {
      return null;
    }

    if (normalizedId === defaultPlatformIgdbId && normalizedName === defaultPlatformName) {
      return null;
    }

    return normalizedId;
  }

  private normalizeOptionalPlatformIgdbId(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      return null;
    }

    return value;
  }

  private resolveCustomTitle(
    existingCustomTitle: string | null | undefined,
    incomingTitle: string
  ): string | null {
    return this.normalizeCustomTitle(existingCustomTitle, incomingTitle);
  }

  private resolveCustomPlatformName(
    existingCustomPlatformName: string | null | undefined,
    existingCustomPlatformIgdbId: number | null | undefined,
    incomingPlatformName: string,
    incomingPlatformIgdbId: number
  ): string | null {
    return this.normalizeCustomPlatformName(
      existingCustomPlatformName,
      incomingPlatformName,
      existingCustomPlatformIgdbId,
      incomingPlatformIgdbId
    );
  }

  private resolveCustomPlatformIgdbId(
    existingCustomPlatformIgdbId: number | null | undefined,
    existingCustomPlatformName: string | null | undefined,
    incomingPlatformName: string,
    incomingPlatformIgdbId: number
  ): number | null {
    return this.normalizeCustomPlatformIgdbId(
      existingCustomPlatformIgdbId,
      existingCustomPlatformName,
      incomingPlatformName,
      incomingPlatformIgdbId
    );
  }

  private normalizeViewName(value: string): string {
    const normalized = value.trim();

    if (normalized.length === 0) {
      throw new Error('View name is required.');
    }

    return normalized;
  }

  private normalizeGroupBy(value: GameGroupByField | null | undefined): GameGroupByField {
    if (
      value === 'none' ||
      value === 'platform' ||
      value === 'developer' ||
      value === 'franchise' ||
      value === 'collection' ||
      value === 'tag' ||
      value === 'genre' ||
      value === 'publisher' ||
      value === 'releaseYear' ||
      value === 'priority'
    ) {
      return value;
    }

    return 'none';
  }

  private normalizeViewFilters(
    value: GameListFilters | null | undefined,
    listType: ListType
  ): GameListFilters {
    const source = value ?? DEFAULT_GAME_LIST_FILTERS;
    const sortField = this.normalizeViewSortField(source.sortField, listType);
    const sortDirection = source.sortDirection === 'desc' ? 'desc' : 'asc';
    const platform = normalizeStringList(source.platform);
    const collections = normalizeStringList(source.collections);
    const developers = normalizeStringList(source.developers);
    const franchises = normalizeStringList(source.franchises);
    const publishers = normalizeStringList(source.publishers);
    const gameTypes = normalizeGameTypeList(source.gameTypes);
    const genres = normalizeStringList(source.genres);
    const statuses = normalizeGameStatusFilterList(source.statuses);
    const tags = normalizeStringList(source.tags);
    const excludedPlatform = normalizeStringList(source.excludedPlatform);
    const excludedGenres = normalizeStringList(source.excludedGenres);
    const excludedStatuses = normalizeGameStatusFilterList(source.excludedStatuses).filter(
      (status) => status !== 'none'
    );
    const excludedTags = normalizeStringList(source.excludedTags).filter(
      (tag) => tag !== '__none__'
    );
    const excludedGameTypes = normalizeGameTypeList(source.excludedGameTypes);
    const excludedCompatibility = normalizeCompatibilityFilterList(source.excludedCompatibility);
    const ratings = normalizeGameRatingFilterList(source.ratings);
    const priorities = normalizeGamePriorityFilterList(source.priorities);
    const compatibility = normalizeCompatibilityFilterList(source.compatibility);
    const hltbMainHoursMin = normalizeNonNegativeNumber(source.hltbMainHoursMin);
    const hltbMainHoursMax = normalizeNonNegativeNumber(source.hltbMainHoursMax);
    const releaseDateFrom =
      typeof source.releaseDateFrom === 'string' && source.releaseDateFrom.length >= 10
        ? source.releaseDateFrom.slice(0, 10)
        : null;
    const releaseDateTo =
      typeof source.releaseDateTo === 'string' && source.releaseDateTo.length >= 10
        ? source.releaseDateTo.slice(0, 10)
        : null;

    return {
      sortField,
      sortDirection,
      platform,
      collections,
      developers,
      franchises,
      publishers,
      gameTypes,
      genres,
      statuses,
      tags,
      excludedPlatform,
      excludedGenres,
      excludedStatuses,
      excludedTags,
      excludedGameTypes,
      excludedCompatibility,
      ratings,
      priorities,
      compatibility,
      hltbMainHoursMin:
        hltbMainHoursMin !== null &&
        hltbMainHoursMax !== null &&
        hltbMainHoursMin > hltbMainHoursMax
          ? hltbMainHoursMax
          : hltbMainHoursMin,
      hltbMainHoursMax:
        hltbMainHoursMin !== null &&
        hltbMainHoursMax !== null &&
        hltbMainHoursMin > hltbMainHoursMax
          ? hltbMainHoursMin
          : hltbMainHoursMax,
      releaseDateFrom,
      releaseDateTo,
      discounted: listType === 'wishlist' && normalizeBooleanFilter(source.discounted),
      releaseStatus:
        listType === 'wishlist' ? normalizeReleaseStatusFilter(source.releaseStatus) : 'all',
      copyStatus: listType === 'collection' ? normalizeCopyStatusFilter(source.copyStatus) : 'all',
      copyLocations: listType === 'collection' ? normalizeStringList(source.copyLocations) : [],
    };
  }

  private normalizeViewSortField(
    value: GameListFilters['sortField'] | null | undefined,
    listType: ListType | null | undefined
  ): GameListFilters['sortField'] {
    if (
      value === 'title' ||
      value === 'releaseDate' ||
      value === 'createdAt' ||
      value === 'hltb' ||
      (value === 'tas' && isTasFeatureEnabled()) ||
      (value === 'ptas' && isTasFeatureEnabled() && listType === 'wishlist') ||
      (value === 'price' && listType === 'wishlist') ||
      (value === 'releasingSoon' && listType === 'wishlist') ||
      value === 'review' ||
      value === 'metacritic' ||
      value === 'priority' ||
      value === 'platform'
    ) {
      return value;
    }

    return DEFAULT_GAME_LIST_FILTERS.sortField;
  }
}

/**
 * Completing a game stamps the date; completing it again (after Replay, say) stamps a new one.
 * Replay keeps the date, since the game was finished; any other status clears it.
 */
export function resolveCompletedAt(
  existing: Pick<GameEntry, 'status' | 'completedAt'>,
  nextStatus: GameStatus | null,
  now: string
): string | null {
  if (nextStatus === 'completed') {
    return existing.status === 'completed' ? (existing.completedAt ?? null) : now;
  }
  return nextStatus === 'replay' ? (existing.completedAt ?? null) : null;
}
