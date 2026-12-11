import type { GameStatus } from './game.models';

export interface SeriesPlatform {
  igdbId: number | null;
  name: string;
}

/** One game of an IGDB series, as GET /v1/series/:id returns it. */
export interface SeriesCatalogGame {
  igdbGameId: string;
  title: string;
  coverUrl: string | null;
  releaseDate: string | null;
  releaseYear: number | null;
  /** IGDB game type, normalized (main_game, remake, remaster, expanded_game, port, ...). */
  gameType: string | null;
  /** Set on remakes, remasters, expansions and the like: the game this one is based on. */
  parentGameIgdbId: string | null;
  /** Set on editions and versions of another game (GOTY, Deluxe, ...). */
  versionParentIgdbId: string | null;
  /** Every platform IGDB lists for the game. */
  platforms: SeriesPlatform[];
  /** IGDB release status, normalized (cancelled, rumored, delisted, ...); null when none is set. */
  releaseStatus: string | null;
}

/** A series without its games, from a search or a lookup by ids. */
export interface SeriesSummary {
  igdbCollectionId: number;
  name: string;
  gameCount: number;
}

export interface SeriesCatalog {
  igdbCollectionId: number;
  name: string;
  games: SeriesCatalogGame[];
}

/** What a game the user added by hand needs for the timeline, without fetching it again. */
export interface SeriesGameSnapshot {
  title: string;
  coverUrl: string | null;
  releaseDate: string | null;
  gameType: string | null;
  /** IGDB's platforms for the game; empty in snapshots saved before platforms were kept. */
  platforms: SeriesPlatform[];
}

export type SeriesGameVisibility = 'show' | 'hide';

/** The user's change to one game of a list. */
export interface SeriesListGameOverride {
  igdbGameId: string;
  /** Overrides the list's rules (remakes, remasters, other variants) for this game. */
  visibility: SeriesGameVisibility | null;
  /** Set when the user added a game the IGDB series doesn't list (or the list is custom). */
  added: SeriesGameSnapshot | null;
}

export interface SeriesList {
  /** `igdb:<collection id>` for an IGDB series, `custom:<uuid>` for a list the user built. */
  id: string;
  /** Null for a custom list. */
  igdbCollectionId: number | null;
  /** IGDB's name for the series when it was tracked; empty for a custom list. */
  igdbName: string;
  /** The user's name for the list; for a custom list this is its only name. */
  customName: string | null;
  showRemakes: boolean;
  /** Also covers expanded games (Golden, Royal, director's cuts). */
  showRemasters: boolean;
  /** Shows games released only on mobile, browser and similar platforms (see series-timeline). */
  showMobileGames: boolean;
  /** Game ids in the user's order, or null for release order. */
  manualOrder: string[] | null;
  games: SeriesListGameOverride[];
  /**
   * The IGDB series' games when the user last opened the list; games IGDB adds later are flagged
   * as new. Null until the list is first opened, and always for a custom list.
   */
  seenGameIds: string[] | null;
  createdAt: string;
  updatedAt: string;
}

/** A status the timeline keeps for a game, used when the game has no status in the library. */
export interface SeriesTimelineStatus {
  status: GameStatus;
  updatedAt: string;
}

/** Why a game is hidden when no per-game override applies. */
export type SeriesGameCategory = 'main' | 'remake' | 'remaster' | 'cancelled' | 'other';

export type SeriesTimelineEntryState =
  'completed' | 'dropped' | 'playing' | 'nextUp' | 'notPlayed' | 'upcoming';

export interface SeriesTimelineEntry {
  igdbGameId: string;
  title: string;
  coverUrl: string | null;
  releaseDate: string | null;
  category: SeriesGameCategory;
  /** IGDB game type, normalized; null when unknown. */
  gameType: string | null;
  /** An edition or version of another game (GOTY, Deluxe, Ultimate, ...). */
  edition: boolean;
  /** IGDB's platforms for the game. */
  platforms: SeriesPlatform[];
  /**
   * Released only on mobile, browser and similar platforms, so the list's mobile setting decides
   * whether it shows. False for a game the user has in the library or has given a status.
   */
  mobileOnly: boolean;
  /** IGDB release status, normalized; null when unknown or for games the user added. */
  releaseStatus: string | null;
  /** False for games hidden by the list's rules or by the user; shown only with "Show hidden". */
  visible: boolean;
  /** Why a game is hidden: the user hid it, or the list's rules (see category and gameType). */
  hiddenBy: 'user' | 'rules' | null;
  /** True when the user added this game by hand. */
  added: boolean;
  /** True when IGDB lists the game in the series (false for custom lists and games only added). */
  inCatalog: boolean;
  status: GameStatus | null;
  /** Where `status` came from: the library entry, or the timeline's own status. */
  statusSource: 'library' | 'timeline' | null;
  inCollection: boolean;
  /** True when a Collection entry of the game has a copy that counts (see docs/game-copies.md). */
  hasCopy: boolean;
  inWishlist: boolean;
  state: SeriesTimelineEntryState;
}

export interface SeriesTimeline {
  /** Visible and hidden games, in the list's order. */
  entries: SeriesTimelineEntry[];
  /** Released, visible games: what progress is counted against. */
  totalCount: number;
  /** Released, visible games that are completed, replayed or dropped. */
  finishedCount: number;
  nextUp: SeriesTimelineEntry | null;
}
