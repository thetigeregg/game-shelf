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
/** Synced setting: JSON object of igdbGameId → the platformIgdbId the user picked as primary. */
export const PRIMARY_PLATFORMS_SETTING_KEY = 'game-shelf:multi-platform:primary';

/** The user's multi-platform choices (docs/multi-platform-games.md). */
export interface GroupingChoices {
  ungroupedGameIds: ReadonlySet<string>;
  primaryPlatforms: ReadonlyMap<string, number>;
}

export const NO_GROUPING_CHOICES: GroupingChoices = {
  ungroupedGameIds: new Set(),
  primaryPlatforms: new Map(),
};

const FINISHED = new Set<NormalizedGameRecord['status']>(['completed', 'dropped']);

function parseJson(value: string | null): unknown {
  if (value === null) {
    return null;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** Reads the two stored settings; anything missing or malformed counts as no choice. */
export function parseGroupingChoices(
  ungrouped: string | null,
  primary: string | null
): GroupingChoices {
  const ungroupedIds = parseJson(ungrouped);
  const primaryByGame = parseJson(primary);
  return {
    ungroupedGameIds: new Set(
      Array.isArray(ungroupedIds)
        ? ungroupedIds.filter((id): id is string => typeof id === 'string').map((id) => id.trim())
        : []
    ),
    primaryPlatforms: new Map(
      typeof primaryByGame === 'object' && primaryByGame !== null && !Array.isArray(primaryByGame)
        ? Object.entries(primaryByGame)
            .filter((entry): entry is [string, number] => Number.isInteger(entry[1]))
            .map(([id, platformIgdbId]) => [id.trim(), platformIgdbId])
        : []
    ),
  };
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
 * platform (docs/multi-platform-games.md). Want to Play on a platform still counts, and so do a
 * platform the user picked as primary (the version to play next) and games they don't group.
 */
export function selectCandidates(
  games: NormalizedGameRecord[],
  target: RecommendationTarget,
  choices: GroupingChoices = NO_GROUPING_CHOICES
): NormalizedGameRecord[] {
  if (target === 'BACKLOG') {
    const finishedGameIds = collectFinishedGameIds(games, choices.ungroupedGameIds);

    return games.filter((game) => {
      if (game.listType !== 'collection') {
        return false;
      }

      if (BACKLOG_EXCLUDED.has(game.status)) {
        return false;
      }

      if (
        game.status === null &&
        finishedGameIds.has(game.igdbGameId) &&
        choices.primaryPlatforms.get(game.igdbGameId) !== game.platformIgdbId
      ) {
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
