import { RECOMMENDATION_RUNTIME_MODES } from './runtime.js';
import {
  RankedRecommendationItem,
  RecommendationHistoryEntry,
  RecommendationLaneCollection,
  RecommendationRuntimeMode,
  RecommendationTarget,
} from './types.js';

export function buildHistoryKey(igdbGameId: string, platformIgdbId: number): string {
  return `${igdbGameId.trim()}::${String(platformIgdbId)}`;
}

export function computeRepeatPenalty(recommendationCount: number, step: number): number {
  const count = Number.isFinite(recommendationCount) ? Math.max(0, recommendationCount) : 0;
  const boundedStep = Number.isFinite(step) ? Math.max(0, step) : 0;
  if (count === 0 || boundedStep === 0) {
    return 0;
  }
  return -Math.min(count * boundedStep, 1);
}

export function normalizeHistoryMap(
  map: Map<string, RecommendationHistoryEntry>
): Map<string, RecommendationHistoryEntry> {
  const result = new Map<string, RecommendationHistoryEntry>();

  for (const [key, entry] of map.entries()) {
    result.set(key, {
      recommendationCount: Math.max(0, Math.floor(entry.recommendationCount)),
      lastRecommendedAt: entry.lastRecommendedAt,
    });
  }

  return result;
}

/**
 * Repeat-penalty timing is measured in rebuild intervals
 * (RECOMMENDATIONS_DAILY_STALE_HOURS), so the penalty follows the same curve
 * however often recommendations rebuild: a game's count halves every 7
 * rebuilds it rests. How soon a repeatedly shown game reaches the full -1
 * depends on RECOMMENDATIONS_REPEAT_PENALTY_STEP (about the 7th rebuild at the
 * default 0.2). With fixed days, weekly rebuilds left it stuck around -0.1.
 */
export const RECOMMENDATION_HISTORY_HALF_LIFE_REBUILDS = 7;
/** Counts at most once per this share of an interval, so manual rebuilds don't stack. */
const RECOMMENDATION_HISTORY_MIN_INCREMENT_SHARE = 20 / 24;
export const DEFAULT_REBUILD_INTERVAL_HOURS = 24;

export interface RepeatHistoryTiming {
  halfLifeHours: number;
  minIncrementHours: number;
}

export function repeatHistoryTiming(rebuildIntervalHours: number): RepeatHistoryTiming {
  const interval =
    Number.isFinite(rebuildIntervalHours) && rebuildIntervalHours > 0
      ? rebuildIntervalHours
      : DEFAULT_REBUILD_INTERVAL_HOURS;
  return {
    halfLifeHours: interval * RECOMMENDATION_HISTORY_HALF_LIFE_REBUILDS,
    minIncrementHours: interval * RECOMMENDATION_HISTORY_MIN_INCREMENT_SHARE,
  };
}

/**
 * The recorded count, faded by time since the game was last recommended, so a
 * game that has rested a while can come back instead of carrying its penalty
 * forever.
 */
export function decayRecommendationCount(
  recommendationCount: number,
  lastRecommendedAt: string,
  nowMs: number,
  halfLifeHours = repeatHistoryTiming(DEFAULT_REBUILD_INTERVAL_HOURS).halfLifeHours
): number {
  const count = Number.isFinite(recommendationCount) ? Math.max(0, recommendationCount) : 0;
  const lastMs = Date.parse(lastRecommendedAt);

  if (count === 0 || !Number.isFinite(lastMs) || !(halfLifeHours > 0)) {
    return count;
  }

  const ageHours = Math.max(0, (nowMs - lastMs) / (60 * 60 * 1000));
  return count * Math.pow(0.5, ageHours / halfLifeHours);
}

export interface RecommendationHistoryUpdate {
  target: RecommendationTarget;
  runtimeMode: RecommendationRuntimeMode;
  igdbGameId: string;
  platformIgdbId: number;
}

/**
 * One history entry per game actually shown: the first page of every lane, per
 * runtime mode. Recording the whole top 200 penalized every candidate equally
 * within a week, while recording only the top of the overall list let Hidden
 * Gems and Exploration (which reach deep into the ranking) repeat unpenalized.
 */
export function buildDisplayedHistoryUpdates(
  target: RecommendationTarget,
  lanesByMode: Record<RecommendationRuntimeMode, RecommendationLaneCollection>
): RecommendationHistoryUpdate[] {
  const updates: RecommendationHistoryUpdate[] = [];

  for (const mode of RECOMMENDATION_RUNTIME_MODES) {
    const seen = new Set<string>();
    const lanes = lanesByMode[mode];
    const displayed: RankedRecommendationItem[][] = [
      lanes.overall,
      lanes.hiddenGems,
      lanes.exploration,
      lanes.blended,
      lanes.popular,
      lanes.recent,
    ];
    for (const lane of displayed) {
      for (const item of lane) {
        const key = buildHistoryKey(item.igdbGameId, item.platformIgdbId);
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        updates.push({
          target,
          runtimeMode: mode,
          igdbGameId: item.igdbGameId,
          platformIgdbId: item.platformIgdbId,
        });
      }
    }
  }

  return updates;
}
