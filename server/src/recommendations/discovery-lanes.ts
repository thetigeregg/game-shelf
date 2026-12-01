import {
  DiscoverySource,
  RankedRecommendationItem,
  RecommendationLaneCollection,
} from './types.js';

/** Most of Blended that similar games may take, at any point down the list. */
export const SIMILAR_BLENDED_SHARE = 0.2;
export const MAX_GAMES_PER_SERIES = 2;

/**
 * Discovery lanes. Popular and Recent come from their own rankings, so another
 * source can't starve them, and only borrow from each other. Blended mixes all
 * sources but holds similar games to a share of every prefix: they outscore
 * the feeds, so a total cap alone would still fill the first page with them.
 */
export function buildDiscoveryRecommendationLanes(params: {
  /** All candidates ranked together. */
  items: RankedRecommendationItem[];
  /** Each feed's candidates ranked on their own. */
  popularItems: RankedRecommendationItem[];
  recentItems: RankedRecommendationItem[];
  laneLimit: number;
  sourceOf: (item: RankedRecommendationItem) => DiscoverySource | undefined;
  /** Franchise and collection keys; games sharing any of them are one series. */
  seriesOf: (item: RankedRecommendationItem) => string[];
}): RecommendationLaneCollection {
  const { items, popularItems, recentItems, sourceOf, seriesOf } = params;
  const laneLimit = Math.max(1, params.laneLimit);
  const isSimilar = (item: RankedRecommendationItem): boolean => sourceOf(item) === 'similar';
  // Feed games the combined ranking cut off can still fill Blended.
  const feedItems = [...popularItems, ...recentItems].sort(
    (left, right) => right.scoreTotal - left.scoreTotal
  );
  const blended = fillLane({ tiers: [[...items, ...feedItems]], laneLimit, seriesOf, isSimilar });
  const popular = fillLane({ tiers: [popularItems, recentItems], laneLimit, seriesOf });
  const recent = fillLane({ tiers: [recentItems, popularItems], laneLimit, seriesOf });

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

  for (const [limitSeries, limitSimilar] of [
    [true, true],
    [true, false],
    [false, false],
  ]) {
    for (const tier of tiers) {
      while (lane.length < laneLimit) {
        // From the top each time: a similar game passed over earlier fits again later.
        const next = tier.find((item) => fits(item, limitSeries, limitSimilar));
        if (!next) {
          break;
        }
        lane.push(next);
        seen.add(next.igdbGameId);
        similarCount += isSimilar(next) ? 1 : 0;
        for (const key of new Set(seriesOf(next))) {
          seriesCounts.set(key, (seriesCounts.get(key) ?? 0) + 1);
        }
      }
    }
  }

  return lane;
}
