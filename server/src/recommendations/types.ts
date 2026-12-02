export type RecommendationTarget = 'BACKLOG' | 'WISHLIST' | 'DISCOVERY';
export type RecommendationRunStatus = 'RUNNING' | 'SUCCESS' | 'FAILED';
export type RecommendationRunTrigger = 'manual' | 'scheduler' | 'stale-read';
export type RecommendationRebuildQueueReason = 'missing' | 'stale' | 'forced';
export type RecommendationRuntimeMode = 'NEUTRAL' | 'SHORT' | 'LONG';
export type RecommendationLaneKey =
  'overall' | 'hiddenGems' | 'exploration' | 'blended' | 'popular' | 'recent';

export type GameStatus = 'completed' | 'dropped' | 'playing' | 'paused' | 'replay' | 'wantToPlay';
export const DISCOVERY_RECOMMENDATION_ALLOWED_STATUSES: ReadonlyArray<GameStatus | ''> = [
  '',
  'wantToPlay',
];

export type TokenFamily =
  'genres' | 'developers' | 'publishers' | 'franchises' | 'collections' | 'themes' | 'keywords';

/** Where a discovery-pool game came from: IGDB's popular or recent feeds, or games similar to the user's favorites. */
export type DiscoverySource = 'popular' | 'recent' | 'similar';

export interface NormalizedGameRecord {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  listType: 'collection' | 'wishlist' | 'discovery';
  discoverySource?: DiscoverySource | null;
  /** Every source that currently holds this row; discoverySource is the first. */
  discoverySources?: DiscoverySource[];
  status: GameStatus | null;
  rating: number | null;
  createdAt: string | null;
  updatedAt: string | null;
  releaseYear: number | null;
  runtimeHours: number | null;
  summary: string | null;
  storyline: string | null;
  reviewScore: number | null;
  reviewSource: 'metacritic' | 'mobygames' | null;
  metacriticScore: number | null;
  mobyScore: number | null;
  genres: string[];
  themes: string[];
  keywords: string[];
  /** IGDB ids of the games IGDB lists as similar to this one. */
  similarGameIgdbIds: string[];
  developers: string[];
  publishers: string[];
  franchises: string[];
  collections: string[];
}

export interface TokenEntry {
  family: TokenFamily;
  key: string;
  label: string;
}

export interface PreferenceWeight {
  family: TokenFamily;
  key: string;
  label: string;
  sum: number;
  count: number;
  weight: number;
}

export interface PreferenceProfile {
  /** Games with a rating; status-only games feed the weights but not this count. */
  ratedGameCount: number;
  weights: Map<string, PreferenceWeight>;
}

export interface TasteMatch {
  family: TokenFamily;
  key: string;
  label: string;
  delta: number;
}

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
  /** Rated games IGDB lists as similar (either direction), weighted by their signal. */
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

export interface RankedRecommendationItem {
  igdbGameId: string;
  platformIgdbId: number;
  rank: number;
  scoreTotal: number;
  scoreComponents: RecommendationScoreComponents;
  explanations: RecommendationExplanation;
}

export interface RecommendationLaneCollection {
  overall: RankedRecommendationItem[];
  hiddenGems: RankedRecommendationItem[];
  exploration: RankedRecommendationItem[];
  blended: RankedRecommendationItem[];
  popular: RankedRecommendationItem[];
  recent: RankedRecommendationItem[];
}

export interface RecommendationPageInfo {
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export interface RecommendationRunSummary {
  id: number;
  target: RecommendationTarget;
  status: RecommendationRunStatus;
  settingsHash: string;
  inputHash: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface SimilarityReasons {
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

export interface SimilarityEdge {
  sourceIgdbGameId: string;
  sourcePlatformIgdbId: number;
  similarIgdbGameId: string;
  similarPlatformIgdbId: number;
  similarity: number;
  reasons: SimilarityReasons;
}

export interface RebuildResult {
  target: RecommendationTarget;
  runId: number;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  reusedRunId?: number;
}

export interface RecommendationRebuildJob {
  id: number;
  target: RecommendationTarget;
  force: boolean;
  triggeredBy: RecommendationRunTrigger;
  reason: RecommendationRebuildQueueReason;
}

export interface TunedRecommendationWeights {
  tasteWeight: number;
  semanticWeight: number;
  criticWeight: number;
  runtimeWeight: number;
  igdbSimilarWeight: number;
}

export interface RecommendationHistoryEntry {
  recommendationCount: number;
  lastRecommendedAt: string;
}

export interface StoredGameEmbedding {
  igdbGameId: string;
  platformIgdbId: number;
  embedding: number[];
  embeddingModel: string;
  sourceHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface GameEmbeddingUpsertInput {
  igdbGameId: string;
  platformIgdbId: number;
  embedding: number[];
  embeddingModel: string;
  sourceHash: string;
}

/** The discovery sources a game row belongs to, for rows written before discoverySources existed too. */
export function discoverySourcesOf(
  game: Pick<NormalizedGameRecord, 'discoverySource' | 'discoverySources'>
): DiscoverySource[] {
  if (game.discoverySources && game.discoverySources.length > 0) {
    return game.discoverySources;
  }
  return game.discoverySource ? [game.discoverySource] : [];
}
