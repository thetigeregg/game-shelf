import type { GameStatus, LibraryEntry, LibraryGame } from './library-store.js';

export type ListFilter = 'collection' | 'wishlist' | 'any';
export type StatusFilter = GameStatus | 'none';
export type SortKey =
  'title' | 'rating' | 'hltb' | 'releaseYear' | 'recentlyChanged' | 'recentlyCompleted';

export interface LibraryFilter {
  query?: string;
  list?: ListFilter;
  statuses?: StatusFilter[];
  platform?: string;
  genre?: string;
  tag?: string;
  minRating?: number;
  maxHltbHours?: number;
  owned?: boolean;
  sort?: SortKey;
  limit?: number;
}

export interface GameSummary {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  platform: string;
  list: string;
  status: GameStatus | null;
  completedAt: string | null;
  rating: number | null;
  priority: string | null;
  releaseYear: number | null;
  genres: string[];
  tags: string[];
  hltbMainHours: number | null;
  criticScore: number | null;
  owned: boolean;
}

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const SUMMARY_MAX_CHARS = 1200;
const KEYWORD_LIMIT = 20;

export function isLibraryGame(game: LibraryGame): boolean {
  return game.listType === 'collection' || game.listType === 'wishlist';
}

export function isOwned(game: LibraryGame): boolean {
  return game.owned;
}

export function toSummary(game: LibraryGame): GameSummary {
  return {
    igdbGameId: game.igdbGameId,
    platformIgdbId: game.platformIgdbId,
    title: game.title,
    platform: game.platform,
    list: game.listType,
    status: game.status,
    completedAt: game.completedAt,
    rating: game.rating,
    priority: game.priority,
    releaseYear: game.releaseYear,
    genres: game.genres,
    tags: game.tagNames,
    hltbMainHours: game.hltbMainHours,
    criticScore: game.criticScore,
    owned: isOwned(game),
  };
}

export function searchLibrary(
  entries: LibraryEntry[],
  filter: LibraryFilter
): {
  total: number;
  returned: number;
  games: (GameSummary & { lastChangedAt: string | null })[];
} {
  const query = normalizeTitle(filter.query);
  const platform = normalize(filter.platform);
  const genre = normalize(filter.genre);
  const tag = normalize(filter.tag);
  const list = filter.list ?? 'any';
  const statuses = filter.statuses && filter.statuses.length > 0 ? new Set(filter.statuses) : null;

  const matches = entries.filter(({ game }) => {
    if (!isLibraryGame(game)) {
      return false;
    }
    if (list !== 'any' && game.listType !== list) {
      return false;
    }
    if (statuses && !statuses.has(game.status ?? 'none')) {
      return false;
    }
    if (query && !normalizeTitle(game.title).includes(query)) {
      return false;
    }
    if (platform && !normalize(game.platform).includes(platform)) {
      return false;
    }
    if (genre && !game.genres.some((value) => normalize(value).includes(genre))) {
      return false;
    }
    if (tag && !game.tagNames.some((value) => normalize(value) === tag)) {
      return false;
    }
    if (filter.minRating !== undefined && (game.rating ?? 0) < filter.minRating) {
      return false;
    }
    if (
      filter.maxHltbHours !== undefined &&
      (game.hltbMainHours === null || game.hltbMainHours > filter.maxHltbHours)
    ) {
      return false;
    }
    if (filter.owned !== undefined && isOwned(game) !== filter.owned) {
      return false;
    }
    return true;
  });

  const sorted = [...matches].sort(comparator(filter.sort ?? 'title'));
  const limit = clampLimit(filter.limit);
  const page = sorted.slice(0, limit);

  return {
    total: matches.length,
    returned: page.length,
    games: page.map((entry) => ({
      ...toSummary(entry.game),
      lastChangedAt: lastChangedAt(entry),
    })),
  };
}

export function findByTitle(entries: LibraryEntry[], title: string): LibraryEntry[] {
  const query = normalizeTitle(title);
  if (!query) {
    return [];
  }
  const candidates = entries.filter(({ game }) => isLibraryGame(game));
  const exact = candidates.filter(({ game }) => normalizeTitle(game.title) === query);
  if (exact.length > 0) {
    return exact;
  }
  return candidates.filter(({ game }) => normalizeTitle(game.title).includes(query));
}

export function toDetails(entry: LibraryEntry): Record<string, unknown> {
  const { game } = entry;
  return {
    ...toSummary(game),
    lastChangedAt: lastChangedAt(entry),
    gameType: game.gameType,
    releaseDate: game.releaseDate,
    summary: truncate(game.summary, SUMMARY_MAX_CHARS),
    notes: game.notes,
    themes: game.themes,
    keywords: game.keywords.slice(0, KEYWORD_LIMIT),
    developers: game.developers,
    publishers: game.publishers,
    franchises: game.franchises,
    series: game.series,
    hltb: {
      mainHours: game.hltbMainHours,
      mainExtraHours: game.hltbMainExtraHours,
      completionistHours: game.hltbCompletionistHours,
    },
    emulationCompat: game.compatStatus,
    copies: {
      manualCount: game.manualCopyCount,
      launchbox: game.sourceCopies,
    },
    enteredCollectionAt: game.enteredCollectionAt,
  };
}

/**
 * When the game last changed: its status change seen in the sync log, else the app's last edit
 * time (updatedAt). The sync log is compacted, so for most games only the last edit is known.
 */
export function lastChangedAt(entry: LibraryEntry): string | null {
  return entry.statusChangedAt ?? entry.game.updatedAt;
}

export function recentActivity(
  entries: LibraryEntry[],
  limit: number | undefined
): {
  inProgress: GameSummary[];
  recentChanges: (GameSummary & { changedAt: string })[];
} {
  const library = entries.filter(({ game }) => isLibraryGame(game));
  const inProgress = library
    .filter(
      ({ game }) =>
        game.status === 'playing' || game.status === 'paused' || game.status === 'replay'
    )
    .sort(comparator('recentlyChanged'))
    .map(({ game }) => toSummary(game));

  const recentChanges = library
    .flatMap((entry) => {
      const changedAt = lastChangedAt(entry);
      return entry.game.status !== null && changedAt !== null
        ? [{ ...toSummary(entry.game), changedAt }]
        : [];
    })
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
    .slice(0, clampLimit(limit ?? 20));

  return { inProgress, recentChanges };
}

function comparator(sort: SortKey): (a: LibraryEntry, b: LibraryEntry) => number {
  const byTitle = (a: LibraryEntry, b: LibraryEntry): number =>
    a.game.title.localeCompare(b.game.title);
  switch (sort) {
    case 'rating':
      return (a, b) => (b.game.rating ?? -1) - (a.game.rating ?? -1) || byTitle(a, b);
    case 'hltb':
      return (a, b) =>
        (a.game.hltbMainHours ?? Number.POSITIVE_INFINITY) -
          (b.game.hltbMainHours ?? Number.POSITIVE_INFINITY) || byTitle(a, b);
    case 'releaseYear':
      return (a, b) => (b.game.releaseYear ?? 0) - (a.game.releaseYear ?? 0) || byTitle(a, b);
    case 'recentlyChanged':
      return (a, b) =>
        (lastChangedAt(b) ?? '').localeCompare(lastChangedAt(a) ?? '') || byTitle(a, b);
    case 'recentlyCompleted':
      // Undated games last.
      return (a, b) =>
        (b.game.completedAt ?? '').localeCompare(a.game.completedAt ?? '') || byTitle(a, b);
    case 'title':
      return byTitle;
  }
}

export function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit) || limit < 1) {
    return DEFAULT_LIMIT;
  }
  return Math.min(Math.floor(limit), MAX_LIMIT);
}

function normalize(value: string | undefined | null): string {
  return (value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/**
 * Titles compare by letters and digits only, so "428 Shibuya Scramble" finds "428: Shibuya
 * Scramble" and "Steins Gate" finds "Steins;Gate".
 */
function normalizeTitle(value: string | undefined | null): string {
  return normalize(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

function truncate(value: string | null, max: number): string | null {
  if (value === null || value.length <= max) {
    return value;
  }
  return `${value.slice(0, max - 1)}…`;
}
