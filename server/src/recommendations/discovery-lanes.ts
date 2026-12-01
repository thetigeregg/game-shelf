import { RankedRecommendationItem, RecommendationLaneCollection } from './types.js';

/** Most of Blended that similar games may take, at any point down the list. */
export const SIMILAR_BLENDED_SHARE = 0.2;
export const MAX_GAMES_PER_SERIES = 2;

/**
 * Discovery lanes. Popular and Recent come from their own rankings, so another
 * source can't starve them, and borrow from each other before anything else.
 * Blended merges the feeds and the similar games by score, each ranked without
 * the other: variety penalties against similar games that Blended then leaves
 * out would misplace feed games. Similar games get a share of every prefix,
 * because they outscore the feeds and a total cap would still let them fill
 * the first page.
 */
export function buildDiscoveryRecommendationLanes(params: {
  /** Everything except the similar source, ranked together. */
  feedItems: RankedRecommendationItem[];
  similarItems: RankedRecommendationItem[];
  /** Each feed's candidates ranked on their own. */
  popularItems: RankedRecommendationItem[];
  recentItems: RankedRecommendationItem[];
  laneLimit: number;
  /** Franchise and collection keys; games sharing any of them are one series. */
  seriesOf: (item: RankedRecommendationItem) => string[];
}): RecommendationLaneCollection {
  const { feedItems, similarItems, popularItems, recentItems, seriesOf } = params;
  const laneLimit = Math.max(1, params.laneLimit);
  const similar = new Set(similarItems);
  const merged = [...feedItems, ...similarItems].sort(
    (left, right) => right.scoreTotal - left.scoreTotal
  );
  const blended = fillLane({
    tiers: [merged],
    laneLimit,
    seriesOf,
    isSimilar: (item) => similar.has(item),
  });
  // Last resorts, so a thin feed never leaves an empty lane.
  const spare = [feedItems, similarItems];
  const popular = fillLane({ tiers: [popularItems, recentItems, ...spare], laneLimit, seriesOf });
  const recent = fillLane({ tiers: [recentItems, popularItems, ...spare], laneLimit, seriesOf });

  return { overall: blended, hiddenGems: popular, exploration: recent, blended, popular, recent };
}

/**
 * Fills a lane from each tier in turn. The limits only give way when there is
 * nothing else left to show: first the similar share, then the series limit.
 */
function fillLane(params: {
  tiers: RankedRecommendationItem[][];
  laneLimit: number;
  seriesOf: (item: RankedRecommendationItem) => string[];
  isSimilar?: (item: RankedRecommendationItem) => boolean;
}): RankedRecommendationItem[] {
  const { tiers, laneLimit, seriesOf, isSimilar = () => false } = params;
  const lane: RankedRecommendationItem[] = [];
  const seen = new Set<string>();
  const seriesCounts = new Map<string, number>();
  let similarCount = 0;

  const fits = (item: RankedRecommendationItem, limitSeries: boolean, limitSimilar: boolean) =>
    !seen.has(item.igdbGameId) &&
    (!limitSeries ||
      seriesOf(item).every((key) => (seriesCounts.get(key) ?? 0) < MAX_GAMES_PER_SERIES)) &&
    (!limitSimilar ||
      !isSimilar(item) ||
      similarCount < Math.ceil((lane.length + 1) * SIMILAR_BLENDED_SHARE));

  const take = (tier: RankedRecommendationItem[], limitSeries: boolean, limitSimilar: boolean) => {
    while (lane.length < laneLimit) {
      // From the top each time: a similar game passed over earlier fits again later.
      const next = tier.find((item) => fits(item, limitSeries, limitSimilar));
      if (!next) {
        return;
      }
      lane.push(next);
      seen.add(next.igdbGameId);
      similarCount += isSimilar(next) ? 1 : 0;
      for (const key of new Set(seriesOf(next))) {
        seriesCounts.set(key, (seriesCounts.get(key) ?? 0) + 1);
      }
    }
  };

  for (const [limitSeries, limitSimilar] of [
    [true, true],
    [true, false],
    [false, false],
  ]) {
    for (const tier of tiers) {
      take(tier, limitSeries, limitSimilar);
    }
  }

  return lane;
}
