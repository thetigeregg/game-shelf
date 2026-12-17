import { NormalizedGameRecord, RecommendationTarget } from './types.js';

const BACKLOG_ALLOWED = new Set<NormalizedGameRecord['status']>([null, 'wantToPlay']);
const BACKLOG_EXCLUDED = new Set<NormalizedGameRecord['status']>([
  'completed',
  'dropped',
  'playing',
  'paused',
  'replay',
]);
const WISHLIST_EXCLUDED = new Set<NormalizedGameRecord['status']>(['completed', 'dropped']);
const DISCOVERY_EXCLUDED = new Set<NormalizedGameRecord['status']>([
  'completed',
  'dropped',
  'playing',
  'paused',
  'replay',
]);

/** Synced setting: JSON array of igdbGameIds the user chose not to group across platforms. */
export const UNGROUPED_GAMES_SETTING_KEY = 'game-shelf:multi-platform:ungrouped';

const FINISHED = new Set<NormalizedGameRecord['status']>(['completed', 'dropped']);

export function parseUngroupedGameIds(value: string | null): ReadonlySet<string> {
  if (value === null) {
    return new Set();
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string').map((id) => id.trim())
        : []
    );
  } catch {
    return new Set();
  }
}

/** Grouped Collection games completed or dropped on at least one platform. */
function collectFinishedGameIds(
  games: NormalizedGameRecord[],
  ungroupedGameIds: ReadonlySet<string>
): Set<string> {
  return new Set(
    games
      .filter(
        (game) =>
          game.listType === 'collection' &&
          FINISHED.has(game.status) &&
          !ungroupedGameIds.has(game.igdbGameId)
      )
      .map((game) => game.igdbGameId)
  );
}

/**
 * BACKLOG leaves out a platform with no status when the game is completed or dropped on another
 * platform (docs/multi-platform-games.md). Want to Play on a platform still counts, and so do
 * games the user chose not to group.
 */
export function selectCandidates(
  games: NormalizedGameRecord[],
  target: RecommendationTarget,
  ungroupedGameIds: ReadonlySet<string> = new Set()
): NormalizedGameRecord[] {
  if (target === 'BACKLOG') {
    const finishedGameIds = collectFinishedGameIds(games, ungroupedGameIds);

    return games.filter((game) => {
      if (game.listType !== 'collection') {
        return false;
      }

      if (BACKLOG_EXCLUDED.has(game.status)) {
        return false;
      }

      if (game.status === null && finishedGameIds.has(game.igdbGameId)) {
        return false;
      }

      return BACKLOG_ALLOWED.has(game.status);
    });
  }

  if (target === 'DISCOVERY') {
    return games.filter((game) => {
      if (game.listType !== 'discovery') {
        return false;
      }

      return !DISCOVERY_EXCLUDED.has(game.status);
    });
  }

  return games.filter((game) => {
    if (game.listType !== 'wishlist') {
      return false;
    }

    return !WISHLIST_EXCLUDED.has(game.status);
  });
}
