export type ListType = 'collection' | 'wishlist';
export type GameRowReleaseDateDisplay = 'year' | 'monthYear' | 'fullDate';
export type CoverSource = 'thegamesdb' | 'igdb' | 'none';
export type GameStatus = 'completed' | 'dropped' | 'playing' | 'paused' | 'replay' | 'wantToPlay';
export type GameStatusFilterOption = GameStatus | 'none';
export const GAME_RATING_VALUES = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] as const;
export type GameRating = (typeof GAME_RATING_VALUES)[number];
export function isGameRating(value: unknown): value is GameRating {
  return typeof value === 'number' && GAME_RATING_VALUES.includes(value as GameRating);
}
export type GameRatingFilterOption = GameRating | 'none';
/** Highest first. */
export const GAME_PRIORITY_VALUES = ['high', 'medium', 'low'] as const;
export type GamePriority = (typeof GAME_PRIORITY_VALUES)[number];
export type GamePriorityFilterOption = GamePriority | 'none';
export type CompatibilityStatus = 'perfect' | 'playable' | 'incomplete';
export type CompatibilityFilterOption = CompatibilityStatus | 'guaranteed';
export type GameType =
  | 'main_game'
  | 'dlc_addon'
  | 'expansion'
  | 'bundle'
  | 'standalone_expansion'
  | 'mod'
  | 'episode'
  | 'season'
  | 'remake'
  | 'remaster'
  | 'expanded_game'
  | 'port'
  | 'fork'
  | 'pack'
  | 'update';
export type ReviewSource = 'metacritic' | 'mobygames';
export type PriceSource = 'steam_store' | 'playstation_store' | 'nintendo_eshop';
export type GameWebsiteProvider =
  | 'steam'
  | 'playstation'
  | 'xbox'
  | 'nintendo'
  | 'epic'
  | 'gog'
  | 'itch'
  | 'apple'
  | 'android'
  | 'amazon'
  | 'oculus'
  | 'gamejolt'
  | 'kartridge'
  | 'utomik'
  | 'unknown';

export interface GameWebsite {
  provider: GameWebsiteProvider | null;
  providerLabel: string | null;
  url: string;
  typeId: number | null;
  typeName: string | null;
  trusted: boolean | null;
}

export interface GameCatalogPlatformOption {
  id: number | null;
  name: string;
}

export interface Tag {
  id?: number;
  name: string;
  color: string;
  createdAt: string;
  updatedAt: string;
}

/** Tags in neither list stay as they are. */
export interface TagChanges {
  addTagIds: readonly number[];
  removeTagIds: readonly number[];
}

export interface TagSummary extends Tag {
  gameCount: number;
}

export interface GameTag {
  id: number;
  name: string;
  color: string;
}

export interface GameScreenshot {
  id: number | null;
  imageId: string;
  url: string;
  width: number | null;
  height: number | null;
}

export interface GameVideo {
  id: number | null;
  name: string | null;
  videoId: string;
  url: string;
}

export interface GameCatalogResult {
  igdbGameId: string;
  title: string;
  coverUrl: string | null;
  coverSource: CoverSource;
  storyline?: string | null;
  summary?: string | null;
  gameType?: GameType | null;
  hltbMainHours?: number | null;
  hltbMainExtraHours?: number | null;
  hltbCompletionistHours?: number | null;
  hltbMatchGameId?: number | null;
  hltbMatchUrl?: string | null;
  hltbMatchQueryTitle?: string | null;
  hltbMatchQueryReleaseYear?: number | null;
  hltbMatchQueryPlatform?: string | null;
  hltbMatchLocked?: boolean | null;
  /** When HLTB's times were read (the cache entry's date), null when unknown. */
  hltbFetchedAt?: string | null;
  reviewScore?: number | null;
  reviewUrl?: string | null;
  reviewSource?: ReviewSource | null;
  mobyScore?: number | null;
  mobygamesGameId?: number | null;
  reviewMatchQueryTitle?: string | null;
  reviewMatchQueryReleaseYear?: number | null;
  reviewMatchQueryPlatform?: string | null;
  reviewMatchPlatformIgdbId?: number | null;
  reviewMatchMobygamesGameId?: number | null;
  reviewMatchLocked?: boolean | null;
  /** When the review score was read (the cache entry's date), null when unknown. */
  reviewFetchedAt?: string | null;
  metacriticScore?: number | null;
  metacriticUrl?: string | null;
  similarGameIgdbIds?: string[];
  collections?: string[];
  /**
   * IGDB series ids. Built separately from `collections`, so don't pair the two by index.
   * Unset until known: the server backfills games without this array.
   */
  collectionIds?: number[];
  developers?: string[];
  franchises?: string[];
  genres?: string[];
  themes?: string[];
  themeIds?: number[];
  keywords?: string[];
  keywordIds?: number[];
  websites?: GameWebsite[];
  steamAppId?: number | null;
  priceSource?: PriceSource | null;
  priceFetchedAt?: string | null;
  priceAmount?: number | null;
  priceCurrency?: string | null;
  priceRegularAmount?: number | null;
  priceDiscountPercent?: number | null;
  priceIsFree?: boolean | null;
  priceUrl?: string | null;
  psPricesMatchLocked?: boolean | null;
  screenshots?: GameScreenshot[];
  videos?: GameVideo[];
  publishers?: string[];
  platforms: string[];
  platformOptions?: GameCatalogPlatformOption[];
  platform: string | null;
  platformIgdbId?: number | null;
  releaseDate: string | null;
  releaseYear: number | null;
}

export type RecommendationTarget = 'BACKLOG' | 'WISHLIST' | 'DISCOVERY';
export type RecommendationRuntimeMode = 'NEUTRAL' | 'SHORT' | 'LONG';
export type RecommendationLaneKey =
  'overall' | 'hiddenGems' | 'exploration' | 'blended' | 'popular' | 'recent';

export interface RecommendationScoreComponents {
  taste: number;
  novelty: number;
  runtimeFit: number;
  criticBoost: number;
  recencyBoost: number;
  semantic: number;
  exploration: number;
  diversityPenalty: number;
  repeatPenalty: number;
  /** Boost from games IGDB lists as similar to ones the user rated. */
  igdbSimilar: number;
}

export interface RecommendationExplanationBullet {
  type:
    | 'taste'
    | 'novelty'
    | 'runtime'
    | 'critic'
    | 'recency'
    | 'semantic'
    | 'exploration'
    | 'diversity'
    | 'repeat'
    | 'similar';
  label: string;
  evidence: string[];
  delta: number;
}

export interface RecommendationExplanation {
  headline: string;
  bullets: RecommendationExplanationBullet[];
  matchedTokens: {
    genres: string[];
    developers: string[];
    publishers: string[];
    franchises: string[];
    collections: string[];
    themes: string[];
    keywords: string[];
  };
}

export interface RecommendationItem {
  rank: number;
  igdbGameId: string;
  platformIgdbId: number;
  scoreTotal: number;
  scoreComponents: RecommendationScoreComponents;
  explanations: RecommendationExplanation;
}

export interface RecommendationTopResponse {
  target: RecommendationTarget;
  runtimeMode: RecommendationRuntimeMode;
  runId: number;
  generatedAt: string;
  items: RecommendationItem[];
}

export interface RecommendationLanesResponse {
  target: RecommendationTarget;
  runtimeMode: RecommendationRuntimeMode;
  runId: number;
  generatedAt: string;
  lane: RecommendationLaneKey;
  items: RecommendationItem[];
  page: {
    offset: number;
    limit: number;
    hasMore: boolean;
    nextOffset: number | null;
  };
}

export interface RecommendationRebuildResponse {
  target: RecommendationTarget;
  runId: number;
  status: 'QUEUED' | 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'LOCKED' | 'BACKOFF_SKIPPED';
  reusedRunId?: number | null;
}

export interface RecommendationSimilarityReasons {
  summary: string;
  structuredSimilarity: number;
  semanticSimilarity: number;
  blendedSimilarity: number;
  sharedTokens: {
    genres: string[];
    developers: string[];
    publishers: string[];
    franchises: string[];
    collections: string[];
    themes: string[];
    keywords: string[];
  };
}

export interface RecommendationSimilarItem {
  igdbGameId: string;
  platformIgdbId: number;
  similarity: number;
  reasons: RecommendationSimilarityReasons;
}

export interface RecommendationSimilarResponse {
  runtimeMode: RecommendationRuntimeMode;
  source: {
    igdbGameId: string;
    platformIgdbId: number;
  };
  items: RecommendationSimilarItem[];
  page: {
    offset: number;
    limit: number;
    hasMore: boolean;
    nextOffset: number | null;
  };
}

export type PopularityFeedType = 'trending' | 'upcoming' | 'recent';

export interface PopularityFeedPlatformOption {
  id: number;
  name: string;
}

export interface PopularityFeedItem {
  id: string;
  platformIgdbId: number;
  name: string;
  coverUrl: string | null;
  rating: number | null;
  popularityScore: number;
  firstReleaseDate: number | null;
  platforms: PopularityFeedPlatformOption[];
}

export interface PopularityFeedResponse {
  items: PopularityFeedItem[];
  page: {
    offset: number;
    limit: number;
    hasMore: boolean;
    nextOffset: number | null;
  };
}

export interface GameEntry {
  id?: number;
  igdbGameId: string;
  title: string;
  notes?: string | null;
  customTitle?: string | null;
  coverUrl: string | null;
  customCoverUrl?: string | null;
  coverSource: CoverSource;
  storyline?: string | null;
  summary?: string | null;
  gameType?: GameType | null;
  hltbMainHours?: number | null;
  hltbMainExtraHours?: number | null;
  hltbCompletionistHours?: number | null;
  hltbMatchGameId?: number | null;
  hltbMatchUrl?: string | null;
  hltbMatchQueryTitle?: string | null;
  hltbMatchQueryReleaseYear?: number | null;
  hltbMatchQueryPlatform?: string | null;
  hltbMatchLocked?: boolean | null;
  /** When HLTB's times were read (the cache entry's date), null when unknown. */
  hltbFetchedAt?: string | null;
  reviewScore?: number | null;
  reviewUrl?: string | null;
  reviewSource?: ReviewSource | null;
  mobyScore?: number | null;
  mobygamesGameId?: number | null;
  reviewMatchQueryTitle?: string | null;
  reviewMatchQueryReleaseYear?: number | null;
  reviewMatchQueryPlatform?: string | null;
  reviewMatchPlatformIgdbId?: number | null;
  reviewMatchMobygamesGameId?: number | null;
  reviewMatchLocked?: boolean | null;
  /** When the review score was read (the cache entry's date), null when unknown. */
  reviewFetchedAt?: string | null;
  metacriticScore?: number | null;
  metacriticUrl?: string | null;
  similarGameIgdbIds?: string[];
  collections?: string[];
  /**
   * IGDB series ids. Built separately from `collections`, so don't pair the two by index.
   * Unset until known: the server backfills games without this array.
   */
  collectionIds?: number[];
  developers?: string[];
  franchises?: string[];
  genres?: string[];
  themes?: string[];
  themeIds?: number[];
  keywords?: string[];
  keywordIds?: number[];
  websites?: GameWebsite[];
  steamAppId?: number | null;
  priceSource?: PriceSource | null;
  priceFetchedAt?: string | null;
  priceAmount?: number | null;
  priceCurrency?: string | null;
  priceRegularAmount?: number | null;
  priceDiscountPercent?: number | null;
  priceIsFree?: boolean | null;
  priceUrl?: string | null;
  psPricesMatchLocked?: boolean | null;
  screenshots?: GameScreenshot[];
  videos?: GameVideo[];
  publishers?: string[];
  platform: string;
  platformIgdbId: number;
  customPlatform?: string | null;
  customPlatformIgdbId?: number | null;
  tagIds?: number[];
  tags?: GameTag[];
  releaseDate: string | null;
  releaseYear: number | null;
  status?: GameStatus | null;
  rating?: GameRating | null;
  priority?: GamePriority | null;
  compatStatus?: CompatibilityStatus | null;
  /** Manual copies (real hardware, console libraries). Client-owned, synced like tags. */
  copies?: GameCopy[];
  /** Automatic copies from LaunchBox. Server-owned: written by the scan, never pushed. */
  sourceCopies?: SourceCopy[] | null;
  listType: ListType;
  enteredCollectionAt?: string | null;
  /**
   * When the game was last marked completed. Kept through Replay, cleared by any other status,
   * and editable on the game page. Null for completions older than this field.
   */
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A manual copy at one of the user's copy locations (one per location). */
export interface GameCopy {
  locationId: string;
  addedAt: string;
}

export type SourceCopyKind = 'nas' | 'pc' | 'store';
export type SourceCopyStatus = 'present' | 'installed' | 'owned' | 'unverified' | 'fileMissing';

/** A matched LaunchBox entry, written by the server's LaunchBox scan. */
export interface SourceCopy {
  source: 'launchbox';
  entryId: string;
  title: string;
  kind: SourceCopyKind;
  label: string;
  status: SourceCopyStatus;
  /** The file's name only; absent for store links and copies written before it was added. */
  fileName?: string;
}

export type CopyLocationKind = 'hardware' | 'consoleLibrary' | 'other';

/** A place manual copies live, from the synced copy-locations setting. */
export interface CopyLocation {
  id: string;
  name: string;
  kind: CopyLocationKind;
  /** Platforms this location can hold; matched by platform group. */
  platformIgdbIds: number[];
}

export interface HltbCompletionTimes {
  hltbMainHours: number | null;
  hltbMainExtraHours: number | null;
  hltbCompletionistHours: number | null;
  hltbGameId?: number | null;
  hltbUrl?: string | null;
  /** When HLTB was read: the server cache entry's date, or the fetch time on a miss. */
  fetchedAt?: string | null;
}

export interface HltbMatchCandidate extends HltbCompletionTimes {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  imageUrl?: string | null;
  isRecommended?: boolean;
}

export interface MetacriticScoreResult {
  metacriticScore: number | null;
  metacriticUrl: string | null;
}

export interface MetacriticMatchCandidate extends MetacriticScoreResult {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  metacriticPlatforms?: string[] | null;
  imageUrl?: string | null;
  isRecommended?: boolean;
}

export interface ReviewScoreResult {
  reviewScore: number | null;
  reviewUrl: string | null;
  reviewSource: ReviewSource | null;
  mobyScore?: number | null;
  mobygamesGameId?: number | null;
  /** When the score was read: the server cache entry's date, or the fetch time on a miss. */
  fetchedAt?: string | null;
  // Compatibility aliases for legacy call sites.
  metacriticScore?: number | null;
  metacriticUrl?: string | null;
}

export interface ReviewMatchCandidate extends ReviewScoreResult {
  title: string;
  releaseYear: number | null;
  platform: string | null;
  metacriticPlatforms?: string[] | null;
  imageUrl?: string | null;
  isRecommended?: boolean;
}

export interface PriceMatchCandidate {
  title: string;
  amount: number | null;
  currency: string | null;
  regularAmount: number | null;
  discountPercent: number | null;
  isFree: boolean | null;
  url: string | null;
  score: number | null;
  source?: PriceSource;
  isRecommended?: boolean;
  imageUrl?: string | null;
}

export interface ManualCandidate {
  platformIgdbId: number;
  fileName: string;
  relativePath: string;
  score: number;
  url: string;
}

export interface ManualResolveResult {
  status: 'matched' | 'none';
  bestMatch?: (ManualCandidate & { source: 'override' | 'fuzzy' }) | null;
  candidates: ManualCandidate[];
  unavailable?: boolean;
  reason?: string | null;
}

export interface ManualOverrideEntry {
  relativePath: string;
  updatedAt: string;
}

export type ManualOverrideMap = Record<string, ManualOverrideEntry>;

export interface RomCandidate {
  platformIgdbId: number;
  fileName: string;
  relativePath: string;
  score: number;
  url: string;
}

export interface RomResolveResult {
  status: 'matched' | 'none';
  bestMatch?: (RomCandidate & { source: 'override' | 'fuzzy' }) | null;
  candidates: RomCandidate[];
  unavailable?: boolean;
  reason?: string | null;
}

export interface RomOverrideEntry {
  relativePath: string;
  updatedAt: string;
}

export type RomOverrideMap = Record<string, RomOverrideEntry>;

export type SyncEntityType = 'game' | 'tag' | 'view' | 'setting';
export type SyncOperationType = 'upsert' | 'delete';

export interface ClientSyncOperation {
  opId: string;
  entityType: SyncEntityType;
  operation: SyncOperationType;
  payload: unknown;
  clientTimestamp: string;
}

export interface SyncChangeEvent {
  eventId: string;
  entityType: SyncEntityType;
  operation: SyncOperationType;
  payload: unknown;
  serverTimestamp: string;
}

export interface SyncPushResult {
  opId: string;
  status: 'applied' | 'duplicate' | 'failed';
  message?: string;
  normalizedPayload?: unknown;
}

export type GameSortField =
  | 'title'
  | 'releaseDate'
  | 'releasingSoon'
  | 'createdAt'
  | 'hltb'
  | 'tas'
  | 'ptas'
  | 'price'
  | 'review'
  | 'metacritic'
  | 'priority'
  | 'platform';
export type SortDirection = 'asc' | 'desc';
export type GameGroupByField =
  | 'none'
  | 'platform'
  | 'developer'
  | 'franchise'
  | 'collection'
  | 'tag'
  | 'genre'
  | 'publisher'
  | 'releaseYear'
  | 'priority';

export interface GameListFilters {
  sortField: GameSortField;
  sortDirection: SortDirection;
  platform: string[];
  collections: string[];
  developers: string[];
  franchises: string[];
  publishers: string[];
  gameTypes: GameType[];
  genres: string[];
  statuses: GameStatusFilterOption[];
  tags: string[];
  excludedPlatform: string[];
  excludedGenres: string[];
  excludedStatuses: GameStatusFilterOption[];
  excludedTags: string[];
  excludedGameTypes: GameType[];
  excludedCompatibility: CompatibilityFilterOption[];
  ratings: GameRatingFilterOption[];
  priorities: GamePriorityFilterOption[];
  compatibility: CompatibilityFilterOption[];
  hltbMainHoursMin: number | null;
  hltbMainHoursMax: number | null;
  releaseDateFrom: string | null;
  releaseDateTo: string | null;
  discounted: boolean;
  releaseStatus: ReleaseStatusFilterOption;
  /** Collection only: games with a copy that counts, or with none. */
  copyStatus: CopyStatusFilterOption;
  /**
   * Collection only: games with a copy at any of these. Manual location ids, or `auto:<kind>` for
   * automatic copies that count (see COPY_SOURCE_FILTER_OPTIONS).
   */
  copyLocations: string[];
}

export type ReleaseStatusFilterOption = 'all' | 'released' | 'unreleased';
export type CopyStatusFilterOption = 'all' | 'hasCopy' | 'noCopy';

export const DEFAULT_GAME_LIST_FILTERS: GameListFilters = {
  sortField: 'title',
  sortDirection: 'asc',
  platform: [],
  collections: [],
  developers: [],
  franchises: [],
  publishers: [],
  gameTypes: [],
  genres: [],
  statuses: [],
  tags: [],
  excludedPlatform: [],
  excludedGenres: [],
  excludedStatuses: [],
  excludedTags: [],
  excludedGameTypes: [],
  excludedCompatibility: [],
  ratings: [],
  priorities: [],
  compatibility: [],
  hltbMainHoursMin: null,
  hltbMainHoursMax: null,
  releaseDateFrom: null,
  releaseDateTo: null,
  discounted: false,
  releaseStatus: 'all',
  copyStatus: 'all',
  copyLocations: [],
};

export interface GameListView {
  id?: number;
  name: string;
  listType: ListType;
  filters: GameListFilters;
  groupBy: GameGroupByField;
  createdAt: string;
  updatedAt: string;
}
