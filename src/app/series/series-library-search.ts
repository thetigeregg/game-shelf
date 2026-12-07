import type {
  GameCatalogPlatformOption,
  GameCatalogResult,
  GameEntry,
} from '../core/models/game.models';

/** Browsing the whole library lists at most this many games; a search narrows it down. */
export const SERIES_LIBRARY_RESULT_LIMIT = 100;

export interface SeriesLibrarySearchResult {
  items: GameCatalogResult[];
  /** Matches before the limit, so the modal can say how many were left out. */
  total: number;
}

export type SeriesLibrarySearchGame = Pick<
  GameEntry,
  | 'igdbGameId'
  | 'title'
  | 'customTitle'
  | 'coverUrl'
  | 'coverSource'
  | 'gameType'
  | 'platform'
  | 'platformIgdbId'
  | 'releaseDate'
  | 'releaseYear'
>;

/**
 * Collection and Wishlist games whose title (or the user's own title for it) contains the query,
 * one result per game with every platform the user has it on, sorted by title. An empty query
 * lists them all. Games in `excludedGameIds` are left out.
 */
export function searchSeriesLibrary(
  games: readonly SeriesLibrarySearchGame[],
  query: string,
  excludedGameIds: ReadonlySet<string>
): SeriesLibrarySearchResult {
  const normalizedQuery = normalizeForSearch(query);
  const entriesByGame = new Map<string, SeriesLibrarySearchGame[]>();
  for (const game of games) {
    if (excludedGameIds.has(game.igdbGameId)) {
      continue;
    }
    const entries = entriesByGame.get(game.igdbGameId);
    if (entries) {
      entries.push(game);
    } else {
      entriesByGame.set(game.igdbGameId, [game]);
    }
  }

  const matches: GameCatalogResult[] = [];
  for (const entries of entriesByGame.values()) {
    // Each entry can carry its own custom title, so any of them can match.
    const matchesQuery =
      normalizedQuery.length === 0 ||
      entries.some((entry) =>
        [entry.title, entry.customTitle].some((title) =>
          normalizeForSearch(title).includes(normalizedQuery)
        )
      );
    if (matchesQuery) {
      matches.push(toCatalogResult(entries));
    }
  }

  matches.sort((left, right) => compareTitles(left.title, right.title));
  return { items: matches.slice(0, SERIES_LIBRARY_RESULT_LIMIT), total: matches.length };
}

function toCatalogResult(entries: readonly SeriesLibrarySearchGame[]): GameCatalogResult {
  const [first] = entries;
  const platformOptions: GameCatalogPlatformOption[] = [];
  for (const entry of entries) {
    if (!platformOptions.some((known) => known.id === entry.platformIgdbId)) {
      platformOptions.push({ id: entry.platformIgdbId, name: entry.platform });
    }
  }
  return {
    igdbGameId: first.igdbGameId,
    title: first.title,
    coverUrl: first.coverUrl,
    coverSource: first.coverSource,
    gameType: first.gameType ?? null,
    platforms: platformOptions.map((option) => option.name),
    platformOptions,
    platform: null,
    releaseDate: first.releaseDate,
    releaseYear: first.releaseYear,
  };
}

/** Lowercase, accents and extra spaces removed, for "contains" matching. */
export function normalizeForSearch(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Like the library list: "The" and "A" don't count toward the order. */
function compareTitles(left: string, right: string): number {
  const strip = (title: string): string => title.trim().replace(/^(?:the|a)\s+/i, '');
  return (
    strip(left).localeCompare(strip(right), undefined, { sensitivity: 'base' }) ||
    left.localeCompare(right, undefined, { sensitivity: 'base' })
  );
}
