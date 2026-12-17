import { isGameRating, type GameEntry } from '../models/game.models';

/**
 * Multi-platform grouping (docs/multi-platform-games.md): Collection rows that share an
 * `igdbGameId` show as one card. Rows stay rows; this only decides how they're combined.
 */

/** The fields grouping reads; a full `GameEntry` satisfies it. */
export type GroupableGame = Pick<
  GameEntry,
  'igdbGameId' | 'platformIgdbId' | 'listType' | 'status' | 'createdAt' | 'releaseDate'
>;

export interface GamePlatformGroupSettings {
  /** igdbGameId → the platformIgdbId the user picked as primary. */
  primaryPlatforms: Readonly<Record<string, number>>;
  /** Games the user chose not to group. */
  ungroupedGameIds: readonly string[];
}

export const EMPTY_PLATFORM_GROUP_SETTINGS: GamePlatformGroupSettings = {
  primaryPlatforms: {},
  ungroupedGameIds: [],
};

export interface GamePlatformGroup<T extends GroupableGame = GameEntry> {
  /** Stable card key: the igdbGameId for a group, `igdbGameId::platformIgdbId` for a lone row. */
  key: string;
  igdbGameId: string;
  /** Primary first, then the rest by date added. Never empty. */
  rows: T[];
  primary: T;
  /** Whether the primary came from the user's choice rather than the default rule. */
  primaryChosen: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeGameId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizePrimaryPlatforms(value: unknown): Record<string, number> {
  if (!isRecord(value)) {
    return {};
  }
  const normalized: Record<string, number> = {};
  for (const [rawId, rawPlatform] of Object.entries(value)) {
    const gameId = normalizeGameId(rawId);
    if (gameId && typeof rawPlatform === 'number' && Number.isInteger(rawPlatform)) {
      if (rawPlatform > 0) {
        normalized[gameId] = rawPlatform;
      }
    }
  }
  return normalized;
}

export function normalizeUngroupedGameIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids = new Set<string>();
  for (const entry of value) {
    const gameId = normalizeGameId(entry);
    if (gameId) {
      ids.add(gameId);
    }
  }
  return [...ids].sort();
}

export function gameRowKey(game: Pick<GroupableGame, 'igdbGameId' | 'platformIgdbId'>): string {
  return `${game.igdbGameId}::${String(game.platformIgdbId)}`;
}

/** 0: a status other than Dropped, 1: no status, 2: Dropped. */
function primaryTier(game: GroupableGame): number {
  if (game.status === 'dropped') {
    return 2;
  }
  return game.status ? 0 : 1;
}

function compareByDateAdded(left: GroupableGame, right: GroupableGame): number {
  const leftTime = Date.parse(left.createdAt);
  const rightTime = Date.parse(right.createdAt);
  const leftValid = Number.isFinite(leftTime);
  const rightValid = Number.isFinite(rightTime);
  if (leftValid && rightValid && leftTime !== rightTime) {
    return leftTime - rightTime;
  }
  if (leftValid !== rightValid) {
    return leftValid ? -1 : 1;
  }
  return left.platformIgdbId - right.platformIgdbId;
}

/**
 * The default primary when the user hasn't picked one: a row with a status other than Dropped,
 * else a row with no status, else a Dropped row; ties go to the row added first.
 */
export function defaultPrimaryRow<T extends GroupableGame>(rows: readonly T[]): T {
  if (rows.length === 0) {
    throw new Error('defaultPrimaryRow needs at least one row.');
  }
  return [...rows].sort(
    (left, right) => primaryTier(left) - primaryTier(right) || compareByDateAdded(left, right)
  )[0];
}

/** The user's pick when it still matches a row, otherwise the default rule. */
export function resolvePrimaryRow<T extends GroupableGame>(
  rows: readonly T[],
  primaryPlatforms: Readonly<Record<string, number>>
): { primary: T; chosen: boolean } {
  const chosenPlatform = rows.length > 0 ? primaryPlatforms[rows[0].igdbGameId] : undefined;
  const chosen =
    chosenPlatform === undefined
      ? undefined
      : rows.find((row) => row.platformIgdbId === chosenPlatform);
  return chosen
    ? { primary: chosen, chosen: true }
    : { primary: defaultPrimaryRow(rows), chosen: false };
}

function buildGroup<T extends GroupableGame>(
  key: string,
  rows: T[],
  settings: GamePlatformGroupSettings
): GamePlatformGroup<T> {
  const { primary, chosen } = resolvePrimaryRow(rows, settings.primaryPlatforms);
  const others = rows.filter((row) => row !== primary).sort(compareByDateAdded);
  return {
    key,
    igdbGameId: primary.igdbGameId,
    rows: [primary, ...others],
    primary,
    primaryChosen: chosen,
  };
}

/**
 * Groups rows into cards. Only Collection rows group, and only when the game isn't ungrouped;
 * every other row is a group of one. Groups keep the order of each one's first row in `games`.
 */
export function groupGamesByPlatform<T extends GroupableGame>(
  games: readonly T[],
  settings: GamePlatformGroupSettings = EMPTY_PLATFORM_GROUP_SETTINGS
): GamePlatformGroup<T>[] {
  const ungrouped = new Set(settings.ungroupedGameIds);
  const buckets = new Map<string, T[]>();

  for (const game of games) {
    const groups = game.listType === 'collection' && !ungrouped.has(game.igdbGameId);
    const key = groups ? game.igdbGameId : gameRowKey(game);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(game);
    } else {
      buckets.set(key, [game]);
    }
  }

  return [...buckets.entries()].map(([key, rows]) =>
    buildGroup(rows.length > 1 ? key : gameRowKey(rows[0]), rows, settings)
  );
}

/**
 * The row a card shows: the primary when it's among `visibleRows` (the rows that matched the
 * filters), otherwise the first visible row by the default rule. Null when nothing is visible.
 */
export function displayedRow<T extends GroupableGame>(
  group: GamePlatformGroup<T>,
  visibleRows: readonly T[] = group.rows
): T | null {
  if (visibleRows.length === 0) {
    return null;
  }
  return visibleRows.includes(group.primary) ? group.primary : defaultPrimaryRow(visibleRows);
}

/** The earliest release date across the rows, as stored (ISO date), or null when none has one. */
export function earliestReleaseDate(rows: readonly GroupableGame[]): string | null {
  let earliest: { value: string; time: number } | null = null;
  for (const row of rows) {
    const value = row.releaseDate;
    if (typeof value !== 'string') {
      continue;
    }
    const time = Date.parse(value);
    if (Number.isFinite(time) && (earliest === null || time < earliest.time)) {
      earliest = { value, time };
    }
  }
  return earliest?.value ?? null;
}

/**
 * The row whose rating `game` borrows: null when it has its own rating, or no other row of its
 * group has one. The primary comes first, then the rest in group order. Only for grouped rows.
 */
export function findRatingSource(
  game: GameEntry,
  group: Pick<GamePlatformGroup, 'rows' | 'primary'>
): GameEntry | null {
  if (isGameRating(game.rating)) {
    return null;
  }
  const ownKey = gameRowKey(game);
  return (
    [group.primary, ...group.rows].find(
      (row) => isGameRating(row.rating) && gameRowKey(row) !== ownKey
    ) ?? null
  );
}

/** Whether another row of the group borrows `game`'s rating. */
export function lendsRating(
  game: GameEntry,
  group: Pick<GamePlatformGroup, 'rows' | 'primary'>
): boolean {
  const ownKey = gameRowKey(game);
  return group.rows.some((row) => {
    const source = findRatingSource(row, group);
    return source !== null && gameRowKey(source) === ownKey;
  });
}

/** How Long to Beat fields, copied together so one platform's times stay together. */
const HLTB_FIELDS = ['hltbMainHours', 'hltbMainExtraHours', 'hltbCompletionistHours'] as const;
function hasAnyValue(game: GameEntry, fields: readonly (keyof GameEntry)[]): boolean {
  return fields.some((field) => game[field] !== null && game[field] !== undefined);
}

function hasReviewScore(game: GameEntry): boolean {
  return hasAnyValue(game, ['reviewScore', 'metacriticScore']);
}

/**
 * The shown row with How Long to Beat and review score filled from another platform when it has
 * none: the primary first, then the rest in group order. Returns `shown` itself when nothing is
 * missing or no other platform has a value. Each set is copied whole, from a single platform.
 */
export function withMetricsFallback(
  shown: GameEntry,
  group: GamePlatformGroup,
  options: { fillHltb?: boolean } = {}
): GameEntry {
  const candidates = [group.primary, ...group.rows].filter((row) => row !== shown);
  const hltbSource =
    options.fillHltb === false || hasAnyValue(shown, HLTB_FIELDS)
      ? null
      : candidates.find((row) => hasAnyValue(row, HLTB_FIELDS));
  const reviewSource = hasReviewScore(shown) ? null : candidates.find(hasReviewScore);

  if (!hltbSource && !reviewSource) {
    return shown;
  }

  const filled: GameEntry = { ...shown };
  if (hltbSource) {
    for (const field of HLTB_FIELDS) {
      filled[field] = hltbSource[field];
    }
  }
  if (reviewSource) {
    filled.reviewScore = reviewSource.reviewScore;
    filled.reviewSource = reviewSource.reviewSource;
    filled.reviewUrl = reviewSource.reviewUrl;
    filled.mobyScore = reviewSource.mobyScore;
    filled.metacriticScore = reviewSource.metacriticScore;
    filled.metacriticUrl = reviewSource.metacriticUrl;
  }
  return filled;
}
