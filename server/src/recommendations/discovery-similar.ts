import { TasteSignalModel } from './signal.js';
import { NormalizedGameRecord } from './types.js';

export interface SimilarDiscoverySeed {
  igdbGameId: string;
  /** Summed taste signal of the liked library games whose IGDB list names it. */
  weight: number;
}

/** Enough to cover a typical library's liked games without flooding the pool. */
export const SIMILAR_DISCOVERY_MAX_IDS = 250;

/**
 * Games IGDB lists as similar to the user's liked library games, strongest
 * first: the "similar" discovery source. Popular and recent feeds know nothing
 * about the user; these are chosen from their own favourites.
 */
export function buildSimilarDiscoverySeeds(params: {
  games: NormalizedGameRecord[];
  signalModel: TasteSignalModel;
  /** Games the user owns, wishlisted, finished or dropped. */
  excludedGameIds: Set<string>;
  maxIds?: number;
}): SimilarDiscoverySeed[] {
  const { games, signalModel, excludedGameIds } = params;
  const maxIds = Math.max(0, params.maxIds ?? SIMILAR_DISCOVERY_MAX_IDS);

  // One signal per liked IGDB game: platform copies average.
  const likedById = new Map<string, { signalSum: number; count: number; similar: Set<string> }>();
  for (const game of games) {
    if (game.listType !== 'collection') {
      continue;
    }

    const signal = signalModel.signalOf(game);
    if (signal === null) {
      continue;
    }

    const existing = likedById.get(game.igdbGameId) ?? {
      signalSum: 0,
      count: 0,
      similar: new Set<string>(),
    };
    existing.signalSum += signal;
    existing.count += 1;
    for (const id of game.similarGameIgdbIds) {
      existing.similar.add(id);
    }
    likedById.set(game.igdbGameId, existing);
  }

  const weightById = new Map<string, number>();
  // Fixed order and rounding: row order must not change weights or near-ties.
  const likedInOrder = [...likedById].sort(([left], [right]) => compareNumericIds(left, right));
  for (const [likedId, liked] of likedInOrder) {
    const signal = liked.signalSum / liked.count;
    if (signal <= 0) {
      continue;
    }

    for (const similarId of liked.similar) {
      if (similarId === likedId || excludedGameIds.has(similarId)) {
        continue;
      }
      weightById.set(similarId, (weightById.get(similarId) ?? 0) + signal);
    }
  }

  return [...weightById.entries()]
    .map(([igdbGameId, weight]) => ({ igdbGameId, weight: Math.round(weight * 10000) / 10000 }))
    .sort(
      (left, right) =>
        right.weight - left.weight || compareNumericIds(left.igdbGameId, right.igdbGameId)
    )
    .slice(0, maxIds);
}

function compareNumericIds(left: string, right: string): number {
  return left.length - right.length || left.localeCompare(right, 'en');
}
