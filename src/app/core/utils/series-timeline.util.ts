import { hasCountedCopy } from '../data/game-copies';
import type { GameEntry, GameStatus } from '../models/game.models';
import type {
  SeriesCatalog,
  SeriesGameCategory,
  SeriesList,
  SeriesListGameOverride,
  SeriesPlatform,
  SeriesTimeline,
  SeriesTimelineEntry,
  SeriesTimelineEntryState,
  SeriesTimelineStatus,
} from '../models/series.models';

/** What the timeline needs from the library for one game, across all its platform entries. */
export interface SeriesLibraryGameInfo {
  statuses: GameStatus[];
  inCollection: boolean;
  /** True when a Collection entry has a copy that counts (see docs/game-copies.md). */
  hasCopy: boolean;
  inWishlist: boolean;
}

/**
 * When a game is in the library on several platforms with different statuses, the timeline shows
 * the most advanced one.
 */
const STATUS_PRECEDENCE: readonly GameStatus[] = [
  'completed',
  // Replaying means the game was finished before, so it counts as finished.
  'replay',
  'playing',
  'paused',
  'dropped',
  'wantToPlay',
];

const MAIN_GAME_TYPES = new Set(['main_game', 'standalone_expansion']);
const REMAKE_GAME_TYPES = new Set(['remake']);
// Expanded games (Golden, Royal, director's cuts) follow the remasters setting.
const REMASTER_GAME_TYPES = new Set(['remaster', 'expanded_game']);
// Games that never came out: IGDB labels most of them main games, so the type can't hide them.
const CANCELLED_RELEASE_STATUSES = new Set(['cancelled', 'rumored']);
// IGDB platforms for side releases a series timeline usually skips: Web browser, Legacy Mobile
// Device (feature phones), iOS, Android, N-Gage, Satellaview, e-Reader and Plug & Play.
const MOBILE_PLATFORM_IGDB_IDS = new Set([82, 55, 39, 34, 42, 306, 510, 377]);

/** Whether every platform the game came out on is a mobile, browser or similar one. */
export function isMobileOnlySeriesGame(platforms: readonly SeriesPlatform[]): boolean {
  return (
    platforms.length > 0 &&
    platforms.every(
      (platform) => platform.igdbId !== null && MOBILE_PLATFORM_IGDB_IDS.has(platform.igdbId)
    )
  );
}

export function indexLibraryForSeries(
  games: ReadonlyArray<
    Pick<
      GameEntry,
      | 'igdbGameId'
      | 'status'
      | 'listType'
      | 'copies'
      | 'sourceCopies'
      | 'platformIgdbId'
      | 'customPlatformIgdbId'
    >
  >,
  manualOnlyPlatformIgdbIds: readonly number[]
): Map<string, SeriesLibraryGameInfo> {
  const index = new Map<string, SeriesLibraryGameInfo>();

  for (const game of games) {
    const info = index.get(game.igdbGameId) ?? {
      statuses: [],
      inCollection: false,
      hasCopy: false,
      inWishlist: false,
    };
    if (game.status) {
      info.statuses.push(game.status);
    }
    if (game.listType === 'collection') {
      info.inCollection = true;
      // A copy on any of the game's Collection platforms counts.
      info.hasCopy ||= hasCountedCopy(game, manualOnlyPlatformIgdbIds);
    } else {
      info.inWishlist = true;
    }
    index.set(game.igdbGameId, info);
  }

  return index;
}

export function pickLibraryStatus(statuses: readonly GameStatus[]): GameStatus | null {
  for (const status of STATUS_PRECEDENCE) {
    if (statuses.includes(status)) {
      return status;
    }
  }
  return null;
}

export function categorizeSeriesGame(
  gameType: string | null,
  versionParentIgdbId: string | null = null,
  releaseStatus: string | null = null
): SeriesGameCategory {
  if (releaseStatus !== null && CANCELLED_RELEASE_STATUSES.has(releaseStatus)) {
    return 'cancelled';
  }
  // Editions and versions (GOTY, Deluxe, ...) of another game are never their own timeline slot.
  if (versionParentIgdbId !== null) {
    return 'other';
  }
  if (gameType === null || MAIN_GAME_TYPES.has(gameType)) {
    return 'main';
  }
  if (REMAKE_GAME_TYPES.has(gameType)) {
    return 'remake';
  }
  if (REMASTER_GAME_TYPES.has(gameType)) {
    return 'remaster';
  }
  return 'other';
}

interface TimelineCandidate {
  igdbGameId: string;
  title: string;
  coverUrl: string | null;
  releaseDate: string | null;
  category: SeriesGameCategory;
  /** The category by type alone, used when a cancelled game is in the library or has a status. */
  typeCategory: SeriesGameCategory;
  gameType: string | null;
  edition: boolean;
  platforms: SeriesPlatform[];
  releaseStatus: string | null;
  added: boolean;
  inCatalog: boolean;
}

export function buildSeriesTimeline(params: {
  list: SeriesList;
  /** IGDB's games for the series; null for a custom list or while it loads. */
  catalog: SeriesCatalog | null;
  library: ReadonlyMap<string, SeriesLibraryGameInfo>;
  timelineStatuses: ReadonlyMap<string, SeriesTimelineStatus>;
  now: Date;
}): SeriesTimeline {
  const { list, catalog, library, timelineStatuses, now } = params;
  const overrides = new Map<string, SeriesListGameOverride>(
    list.games.map((override) => [override.igdbGameId, override])
  );

  const candidates = new Map<string, TimelineCandidate>();
  for (const game of catalog?.games ?? []) {
    candidates.set(game.igdbGameId, {
      igdbGameId: game.igdbGameId,
      title: game.title,
      coverUrl: game.coverUrl,
      releaseDate: game.releaseDate,
      category: categorizeSeriesGame(game.gameType, game.versionParentIgdbId, game.releaseStatus),
      typeCategory: categorizeSeriesGame(game.gameType, game.versionParentIgdbId),
      gameType: game.gameType,
      edition: game.versionParentIgdbId !== null,
      platforms: game.platforms,
      releaseStatus: game.releaseStatus,
      added: Boolean(overrides.get(game.igdbGameId)?.added),
      inCatalog: true,
    });
  }
  for (const override of list.games) {
    if (override.added && !candidates.has(override.igdbGameId)) {
      candidates.set(override.igdbGameId, {
        igdbGameId: override.igdbGameId,
        title: override.added.title,
        coverUrl: override.added.coverUrl,
        releaseDate: override.added.releaseDate,
        category: categorizeSeriesGame(override.added.gameType),
        typeCategory: categorizeSeriesGame(override.added.gameType),
        gameType: override.added.gameType,
        edition: false,
        platforms: override.added.platforms,
        releaseStatus: null,
        added: true,
        inCatalog: false,
      });
    }
  }

  const ordered = orderCandidates([...candidates.values()], list.manualOrder);
  const nowMs = now.getTime();

  const entries: SeriesTimelineEntry[] = ordered.map((candidate) => {
    const override = overrides.get(candidate.igdbGameId);
    const libraryInfo = library.get(candidate.igdbGameId);
    const libraryStatus = libraryInfo ? pickLibraryStatus(libraryInfo.statuses) : null;
    const timelineStatus = timelineStatuses.get(candidate.igdbGameId)?.status ?? null;
    const status = libraryStatus ?? timelineStatus;
    // IGDB's release status can be wrong: a game the user has or has played is never hidden as
    // cancelled.
    const inLibrary = (libraryInfo?.inCollection ?? false) || (libraryInfo?.inWishlist ?? false);
    const category =
      candidate.category === 'cancelled' && (inLibrary || status !== null)
        ? candidate.typeCategory
        : candidate.category;
    // Like cancelled: a game the user has or has played is never hidden for its platforms.
    const mobileOnly = !inLibrary && status === null && isMobileOnlySeriesGame(candidate.platforms);
    const visible = resolveVisibility(
      list,
      { category, added: candidate.added, mobileOnly },
      override
    );

    return {
      igdbGameId: candidate.igdbGameId,
      title: candidate.title,
      coverUrl: candidate.coverUrl,
      releaseDate: candidate.releaseDate,
      category,
      gameType: candidate.gameType,
      edition: candidate.edition,
      platforms: candidate.platforms,
      mobileOnly,
      releaseStatus: candidate.releaseStatus,
      visible,
      hiddenBy: visible ? null : override?.visibility === 'hide' ? 'user' : 'rules',
      added: candidate.added,
      inCatalog: candidate.inCatalog,
      status,
      statusSource:
        libraryStatus !== null ? 'library' : timelineStatus !== null ? 'timeline' : null,
      inCollection: libraryInfo?.inCollection ?? false,
      hasCopy: libraryInfo?.hasCopy ?? false,
      inWishlist: libraryInfo?.inWishlist ?? false,
      state: resolveState({
        status,
        releaseMs: parseReleaseMs(candidate.releaseDate),
        // Undated games are usually unannounced, but not one the user added or owns.
        assumeReleased: candidate.added || (libraryInfo?.inCollection ?? false),
        nowMs,
      }),
    };
  });

  let nextUp: SeriesTimelineEntry | null = null;
  let totalCount = 0;
  let finishedCount = 0;

  for (const entry of entries) {
    if (!entry.visible || entry.state === 'upcoming') {
      continue;
    }
    totalCount += 1;
    if (entry.state === 'completed' || entry.state === 'dropped') {
      finishedCount += 1;
    }
    if (nextUp === null && entry.state === 'notPlayed') {
      entry.state = 'nextUp';
      nextUp = entry;
    }
  }

  return { entries, totalCount, finishedCount, nextUp };
}

function resolveVisibility(
  list: SeriesList,
  game: Pick<SeriesTimelineEntry, 'category' | 'added' | 'mobileOnly'>,
  override: SeriesListGameOverride | undefined
): boolean {
  if (override?.visibility) {
    return override.visibility === 'show';
  }
  return isSeriesGameVisibleByRules(list, game);
}

/** Whether the list's rules show a game when the user has not shown or hidden it themselves. */
export function isSeriesGameVisibleByRules(
  list: Pick<SeriesList, 'showRemakes' | 'showRemasters' | 'showMobileGames'>,
  game: Pick<SeriesTimelineEntry, 'category' | 'added' | 'mobileOnly'>
): boolean {
  // A game the user added by hand is shown whatever its type.
  if (game.added) {
    return true;
  }
  if (game.mobileOnly && !list.showMobileGames) {
    return false;
  }

  switch (game.category) {
    case 'main':
      return true;
    case 'remake':
      return list.showRemakes;
    case 'remaster':
      return list.showRemasters;
    default:
      return false;
  }
}

function resolveState(params: {
  status: GameStatus | null;
  releaseMs: number | null;
  assumeReleased: boolean;
  nowMs: number;
}): SeriesTimelineEntryState {
  const { status, releaseMs } = params;
  if (status === 'completed' || status === 'replay') {
    return 'completed';
  }
  if (status === 'dropped') {
    return 'dropped';
  }
  if (status === 'playing') {
    return 'playing';
  }
  // Paused and want-to-play fall through: a paused game is the one to resume next.
  if (releaseMs === null ? !params.assumeReleased : releaseMs > params.nowMs) {
    return 'upcoming';
  }
  return 'notPlayed';
}

function parseReleaseMs(releaseDate: string | null): number | null {
  const releaseMs = releaseDate ? Date.parse(releaseDate) : Number.NaN;
  return Number.isFinite(releaseMs) ? releaseMs : null;
}

function compareByRelease(left: TimelineCandidate, right: TimelineCandidate): number {
  const leftMs = parseReleaseMs(left.releaseDate);
  const rightMs = parseReleaseMs(right.releaseDate);
  if (leftMs !== rightMs) {
    if (leftMs === null) {
      return 1;
    }
    if (rightMs === null) {
      return -1;
    }
    return leftMs - rightMs;
  }
  return Number(left.igdbGameId) - Number(right.igdbGameId);
}

/**
 * Release order, or the user's order when they set one. Games missing from the user's order (new
 * in the series since) go before the first ordered game released after them, or at the end.
 */
function orderCandidates(
  candidates: TimelineCandidate[],
  manualOrder: string[] | null
): TimelineCandidate[] {
  const byRelease = [...candidates].sort(compareByRelease);
  if (manualOrder === null) {
    return byRelease;
  }

  const byId = new Map(candidates.map((candidate) => [candidate.igdbGameId, candidate]));
  const ordered: TimelineCandidate[] = [];
  const placed = new Set<string>();
  for (const igdbGameId of manualOrder) {
    const candidate = byId.get(igdbGameId);
    if (candidate && !placed.has(igdbGameId)) {
      ordered.push(candidate);
      placed.add(igdbGameId);
    }
  }

  for (const candidate of byRelease) {
    if (placed.has(candidate.igdbGameId)) {
      continue;
    }
    const candidateMs = parseReleaseMs(candidate.releaseDate);
    const insertAt =
      candidateMs === null
        ? -1
        : ordered.findIndex((existing) => {
            const existingMs = parseReleaseMs(existing.releaseDate);
            return existingMs !== null && existingMs > candidateMs;
          });
    if (insertAt === -1) {
      ordered.push(candidate);
    } else {
      ordered.splice(insertAt, 0, candidate);
    }
    placed.add(candidate.igdbGameId);
  }

  return ordered;
}
