import type { GameEntry } from '../core/models/game.models';
import type { SeriesSummary } from '../core/models/series.models';

/** IGDB returns at most this many series per lookup. */
export const SERIES_SUGGESTION_LIMIT = 500;

export interface SeriesSuggestion extends SeriesSummary {
  /** Distinct games of the series in Collection or Wishlist. */
  libraryGameCount: number;
}

/**
 * Series ids of Collection and Wishlist games, most library games first, without the ones already
 * tracked. A game on several platforms counts once.
 */
export function countLibrarySeries(
  games: ReadonlyArray<Pick<GameEntry, 'igdbGameId' | 'collectionIds'>>,
  trackedCollectionIds: ReadonlySet<number>
): Array<{ igdbCollectionId: number; libraryGameCount: number }> {
  const gamesBySeries = new Map<number, Set<string>>();
  for (const game of games) {
    for (const igdbCollectionId of game.collectionIds ?? []) {
      if (trackedCollectionIds.has(igdbCollectionId)) {
        continue;
      }
      const seriesGames = gamesBySeries.get(igdbCollectionId) ?? new Set<string>();
      seriesGames.add(game.igdbGameId);
      gamesBySeries.set(igdbCollectionId, seriesGames);
    }
  }

  return [...gamesBySeries.entries()]
    .map(([igdbCollectionId, seriesGames]) => ({
      igdbCollectionId,
      libraryGameCount: seriesGames.size,
    }))
    .sort(
      (left, right) =>
        right.libraryGameCount - left.libraryGameCount ||
        left.igdbCollectionId - right.igdbCollectionId
    )
    .slice(0, SERIES_SUGGESTION_LIMIT);
}

/** Adds IGDB's names to the counts, keeping the count order; series IGDB didn't return are dropped. */
export function mergeSeriesSuggestions(
  counts: ReadonlyArray<{ igdbCollectionId: number; libraryGameCount: number }>,
  summaries: readonly SeriesSummary[]
): SeriesSuggestion[] {
  const summariesById = new Map(summaries.map((summary) => [summary.igdbCollectionId, summary]));
  return counts.flatMap((count) => {
    const summary = summariesById.get(count.igdbCollectionId);
    return summary ? [{ ...summary, libraryGameCount: count.libraryGameCount }] : [];
  });
}
