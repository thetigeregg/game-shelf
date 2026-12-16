import { InjectionToken } from '@angular/core';
import {
  CoverSource,
  GameCatalogResult,
  GameEntry,
  GameGroupByField,
  GameListFilters,
  GameListView,
  GamePriority,
  GameRating,
  GameStatus,
  ListType,
  Tag,
  TagChanges,
} from '../models/game.models';

export interface GameRepository {
  listByType(listType: ListType): Promise<GameEntry[]>;
  listAll(): Promise<GameEntry[]>;
  upsertFromCatalog(result: GameCatalogResult, targetList: ListType): Promise<GameEntry>;
  moveToList(igdbGameId: string, platformIgdbId: number, targetList: ListType): Promise<void>;
  setGameTimestamps(
    igdbGameId: string,
    platformIgdbId: number,
    timestamps: {
      createdAt?: string;
      updatedAt?: string;
      enteredCollectionAt?: string | null;
      completedAt?: string | null;
    }
  ): Promise<GameEntry | undefined>;
  remove(igdbGameId: string, platformIgdbId: number): Promise<void>;
  exists(igdbGameId: string, platformIgdbId: number): Promise<GameEntry | undefined>;
  updateCover(
    igdbGameId: string,
    platformIgdbId: number,
    coverUrl: string | null,
    coverSource: CoverSource
  ): Promise<GameEntry | undefined>;
  setGameStatus(
    igdbGameId: string,
    platformIgdbId: number,
    status: GameStatus | null
  ): Promise<GameEntry | undefined>;
  setGameRating(
    igdbGameId: string,
    platformIgdbId: number,
    rating: GameRating | null
  ): Promise<GameEntry | undefined>;
  setGamePriority(
    igdbGameId: string,
    platformIgdbId: number,
    priority: GamePriority | null
  ): Promise<GameEntry | undefined>;
  updateGameTags(igdbGameId: string, platformIgdbId: number, changes: TagChanges): Promise<boolean>;
  setGameTags(
    igdbGameId: string,
    platformIgdbId: number,
    tagIds: number[]
  ): Promise<GameEntry | undefined>;
  setGameNotes(
    igdbGameId: string,
    platformIgdbId: number,
    notes: string | null
  ): Promise<GameEntry | undefined>;
  /**
   * Adds (`present: true`) or removes the manual copy at a location. Resolves to the game as
   * stored afterwards, or undefined if it no longer exists. A new copy is dated `addedAt`
   * (default now), so a rematch can carry copies over with their original dates.
   */
  setGameCopy(
    igdbGameId: string,
    platformIgdbId: number,
    locationId: string,
    present: boolean,
    addedAt?: string
  ): Promise<GameEntry | undefined>;
  setGameCustomCover(
    igdbGameId: string,
    platformIgdbId: number,
    customCoverUrl: string | null
  ): Promise<GameEntry | undefined>;
  promoteLegacyCoverToCustomCover(
    igdbGameId: string,
    platformIgdbId: number,
    coverUrl: string,
    coverSource: CoverSource
  ): Promise<GameEntry | undefined>;
  setGameCustomMetadata(
    igdbGameId: string,
    platformIgdbId: number,
    customizations: {
      title?: string | null;
      platform?: { name: string; igdbId: number } | null;
    }
  ): Promise<GameEntry | undefined>;
  listTags(): Promise<Tag[]>;
  upsertTag(tag: { id?: number; name: string; color: string }): Promise<Tag>;
  deleteTag(tagId: number): Promise<void>;
  listViews(listType: ListType): Promise<GameListView[]>;
  getView(viewId: number): Promise<GameListView | undefined>;
  createView(view: {
    name: string;
    listType: ListType;
    filters: GameListFilters;
    groupBy: GameGroupByField;
  }): Promise<GameListView>;
  updateView(
    viewId: number,
    updates: { name?: string; filters?: GameListFilters; groupBy?: GameGroupByField }
  ): Promise<GameListView | undefined>;
  deleteView(viewId: number): Promise<void>;
}

export const GAME_REPOSITORY = new InjectionToken<GameRepository>('GAME_REPOSITORY');
