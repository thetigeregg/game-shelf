import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type {
  CatalogGame,
  SimilarGameItem,
  RecommendationTarget,
  RuntimeMode,
  TopRecommendationsResult,
} from './api-client.js';
import type { LibraryEntry } from './library-store.js';
import {
  findByTitle,
  isLibraryGame,
  recentActivity,
  searchLibrary,
  toDetails,
  toSummary,
} from './library-query.js';

export interface LibrarySource {
  refresh(): Promise<void>;
  allEntries(): LibraryEntry[];
  find(igdbGameId: string, platformIgdbId: number): LibraryEntry | null;
}

export interface RecommendationSource {
  getTopRecommendations(
    target: RecommendationTarget,
    runtimeMode: RuntimeMode,
    limit: number
  ): Promise<TopRecommendationsResult>;
  getCatalogGame(igdbGameId: string): Promise<CatalogGame | null>;
  getSimilarGames(
    igdbGameId: string,
    platformIgdbId: number,
    target: RecommendationTarget,
    limit: number
  ): Promise<SimilarGameItem[]>;
}

interface GameRef {
  igdbGameId: string;
  platformIgdbId: number;
}

/**
 * The game-details route allows 50 requests a minute, shared with the app's Discover page, so
 * lookups are cached across calls, run 4 at a time, and capped per call.
 */
const CATALOG_LOOKUP_CONCURRENCY = 4;
const CATALOG_LOOKUPS_PER_CALL = 20;
const CATALOG_FOUND_TTL_MS = 24 * 60 * 60 * 1000;
const CATALOG_MISSING_TTL_MS = 60 * 60 * 1000;
const CATALOG_SUMMARY_MAX_CHARS = 300;

const SERVER_INSTRUCTIONS = [
  "Read-only access to the user's Game Shelf: their video game library (Collection), Wishlist, and",
  'the recommendation engine that ranks them.',
  'Ratings are 1–5 stars in half steps and are only given to completed games, so "completed" alone is',
  'not a like or dislike, and many completed favorites are unrated: tags like Favorites and notes',
  'are signals too. Dropped games are a meaningful negative signal.',
  'Each platform of a game is its own entry, and the user usually rates only one of them: that',
  "rating normally stands for the whole game. Before calling a game unrated, check the title's",
  'other platforms with search_library. minRating checks each entry alone, so to combine it with a',
  'status or platform, search by rating first, then look up those titles.',
  'hltbMainHours is HowLongToBeat main-story length. "owned" means a copy the user can play.',
  'completedAt is when the user finished the game. The app only started recording it in December',
  '2026, so most completed games have none: a missing date says nothing about when or whether',
  'it was finished.',
  'For "games like X" questions, call get_similar_games for X. For open "what should I play next"',
  'questions, start with get_recent_activity and get_recommendations.',
  "The engine's results are candidates, not the answer: it only sees metadata and ratings.",
  'Judge them with your own knowledge of the games and of what the user enjoys, search the library',
  'yourself with search_library when the engine misses something, and say so when you disagree.',
  'Only recommend games the tools returned; never guess a title for an id.',
].join(' ');

const statusSchema = z.enum([
  'completed',
  'dropped',
  'playing',
  'paused',
  'replay',
  'wantToPlay',
  'none',
]);

export function createGameShelfServer(
  library: LibrarySource,
  recommendations: RecommendationSource,
  now: () => number = Date.now
): McpServer {
  const catalog = new CatalogCache(recommendations, now);
  const server = new McpServer(
    { name: 'game-shelf', version: '0.1.0' },
    { instructions: SERVER_INSTRUCTIONS }
  );
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'get_library_overview',
    {
      title: 'Library overview',
      description: 'Counts of games by list, status and platform, plus rating stats.',
      annotations: readOnly,
    },
    async () => {
      await library.refresh();
      return json(overview(library.allEntries()));
    }
  );

  server.registerTool(
    'search_library',
    {
      title: 'Search library',
      description:
        'Find games in the Collection and Wishlist. All filters are optional and combine with AND. ' +
        'Text filters are case- and accent-insensitive substring matches (tag is an exact name).',
      inputSchema: {
        query: z.string().optional().describe('Part of the title'),
        list: z.enum(['collection', 'wishlist', 'any']).optional().describe('Default any'),
        statuses: z.array(statusSchema).optional().describe('"none" means no status set'),
        platform: z.string().optional(),
        genre: z.string().optional(),
        tag: z.string().optional(),
        minRating: z.number().min(0).max(5).optional(),
        maxHltbHours: z.number().positive().optional().describe('Excludes games without HLTB data'),
        owned: z.boolean().optional(),
        sort: z
          .enum(['title', 'rating', 'hltb', 'releaseYear', 'recentlyChanged', 'recentlyCompleted'])
          .optional()
          .describe('recentlyCompleted: newest completedAt first, undated games last'),
        limit: z.number().int().min(1).max(200).optional().describe('Default 50'),
      },
      annotations: readOnly,
    },
    async (args) => {
      await library.refresh();
      return json(searchLibrary(library.allEntries(), args));
    }
  );

  server.registerTool(
    'get_game',
    {
      title: 'Game details',
      description:
        'Full details for one library game: summary, genres, themes, series, HLTB times, notes, ' +
        'copies. Pass igdbGameId and platformIgdbId, or a title.',
      inputSchema: {
        igdbGameId: z.string().optional(),
        platformIgdbId: z.number().int().optional(),
        title: z.string().optional(),
      },
      annotations: readOnly,
    },
    async ({ igdbGameId, platformIgdbId, title }) => {
      await library.refresh();
      if (igdbGameId && platformIgdbId !== undefined) {
        const entry = library.find(igdbGameId, platformIgdbId);
        return entry ? json(toDetails(entry)) : error('No game with that id and platform.');
      }
      if (title) {
        const matches = findByTitle(library.allEntries(), title);
        if (matches.length === 1 && matches[0]) {
          return json(toDetails(matches[0]));
        }
        if (matches.length === 0) {
          return error(`No library game matches "${title}".`);
        }
        return json({
          message: 'Several games match; call again with igdbGameId and platformIgdbId.',
          matches: matches.slice(0, 15).map(({ game }) => toSummary(game)),
        });
      }
      return error('Pass igdbGameId and platformIgdbId, or a title.');
    }
  );

  server.registerTool(
    'get_recent_activity',
    {
      title: 'Recent activity',
      description:
        'Games in progress (playing, paused, replay) and the games with a status that changed most ' +
        'recently, such as ones just completed or dropped. changedAt is approximate: the status ' +
        'change time when known, otherwise when the game was last edited in the app.',
      inputSchema: {
        limit: z.number().int().min(1).max(200).optional().describe('Recent changes; default 20'),
      },
      annotations: readOnly,
    },
    async ({ limit }) => {
      await library.refresh();
      return json(recentActivity(library.allEntries(), limit));
    }
  );

  server.registerTool(
    'get_recommendations',
    {
      title: 'Recommendations',
      description:
        "The recommendation engine's ranking, as shown on the Discover page. BACKLOG ranks unplayed " +
        'Collection games, WISHLIST ranks the Wishlist, DISCOVERY ranks games not in the library. ' +
        'runtimeMode SHORT or LONG favors shorter or longer games.',
      inputSchema: {
        target: z.enum(['BACKLOG', 'WISHLIST', 'DISCOVERY']).optional().describe('Default BACKLOG'),
        runtimeMode: z.enum(['NEUTRAL', 'SHORT', 'LONG']).optional().describe('Default NEUTRAL'),
        limit: z.number().int().min(1).max(50).optional().describe('Default 20'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ target, runtimeMode, limit }) => {
      const [result] = await Promise.all([
        recommendations.getTopRecommendations(
          target ?? 'BACKLOG',
          runtimeMode ?? 'NEUTRAL',
          limit ?? 20
        ),
        library.refresh(),
      ]);
      if (result.status === 'QUEUED') {
        return json({ status: 'QUEUED', message: result.message });
      }
      return json({
        target: result.target,
        runtimeMode: result.runtimeMode,
        generatedAt: result.generatedAt,
        items: await describeGames(result.items, library, catalog).then((details) =>
          result.items.map((item, index) => ({
            rank: item.rank,
            score: Math.round(item.scoreTotal * 1000) / 1000,
            ...details[index],
            why: item.explanations.headline,
            reasons: item.explanations.bullets.map((bullet) =>
              bullet.evidence.length > 0
                ? `${bullet.label}: ${bullet.evidence.join(', ')}`
                : bullet.label
            ),
          }))
        ),
      });
    }
  );

  server.registerTool(
    'get_similar_games',
    {
      title: 'Similar games',
      description:
        'The engine\'s "More like this" for one library game: games scored by shared genres, ' +
        'themes, keywords, series, developers and description similarity. Use it for ' +
        '"games like X" questions. Pass igdbGameId and platformIgdbId, or a title. BACKLOG ' +
        '(default) searches unplayed Collection games, WISHLIST the Wishlist, DISCOVERY games ' +
        'not in the library. Results come from the last recommendation rebuild.',
      inputSchema: {
        igdbGameId: z.string().optional(),
        platformIgdbId: z.number().int().optional(),
        title: z.string().optional(),
        target: z.enum(['BACKLOG', 'WISHLIST', 'DISCOVERY']).optional().describe('Default BACKLOG'),
        limit: z.number().int().min(1).max(50).optional().describe('Default 15'),
      },
      annotations: readOnly,
    },
    async ({ igdbGameId, platformIgdbId, title, target, limit }) => {
      await library.refresh();
      let source: LibraryEntry | null = null;
      if (igdbGameId && platformIgdbId !== undefined) {
        source = library.find(igdbGameId, platformIgdbId);
      } else if (title) {
        const matches = findByTitle(library.allEntries(), title);
        if (matches.length > 1) {
          return json({
            message: 'Several games match; call again with igdbGameId and platformIgdbId.',
            matches: matches.slice(0, 15).map(({ game }) => toSummary(game)),
          });
        }
        source = matches[0] ?? null;
      } else {
        return error('Pass igdbGameId and platformIgdbId, or a title.');
      }
      if (!source) {
        return error(
          'No library game matches that title; find it with search_library, then pass its ' +
            'igdbGameId and platformIgdbId. Similar games need a library game.'
        );
      }

      let items: SimilarGameItem[];
      try {
        items = await recommendations.getSimilarGames(
          source.game.igdbGameId,
          source.game.platformIgdbId,
          target ?? 'BACKLOG',
          limit ?? 15
        );
      } catch (cause) {
        return error(
          `Similar games are unavailable right now (${cause instanceof Error ? cause.message : String(cause)}). ` +
            'Use search_library and your own knowledge instead.'
        );
      }
      if (items.length === 0) {
        return json({
          source: toSummary(source.game),
          target: target ?? 'BACKLOG',
          items: [],
          message:
            'The engine has no similar games for this one in that list; it may be newer than ' +
            'the last recommendation rebuild. Use search_library and your own knowledge instead.',
        });
      }
      const details = await describeGames(items, library, catalog);
      return json({
        source: toSummary(source.game),
        target: target ?? 'BACKLOG',
        items: items.map((item, index) => ({
          similarity: Math.round(item.similarity * 1000) / 1000,
          ...details[index],
          why: item.reasons.summary,
          shared: Object.fromEntries(
            Object.entries(item.reasons.sharedTokens).filter(([, tokens]) => tokens.length > 0)
          ),
        })),
      });
    }
  );

  return server;
}

/** IGDB details for games outside the library, remembered across tool calls. */
class CatalogCache {
  private readonly entries = new Map<string, { game: CatalogGame | null; expiresAt: number }>();

  constructor(
    private readonly source: RecommendationSource,
    private readonly now: () => number
  ) {}

  /** Looks up the ids not cached yet, at most CATALOG_LOOKUPS_PER_CALL of them. */
  async load(ids: readonly string[]): Promise<void> {
    const now = this.now();
    const missing = [...new Set(ids)]
      .filter((id) => {
        const cached = this.entries.get(id);
        return !cached || cached.expiresAt <= now;
      })
      .slice(0, CATALOG_LOOKUPS_PER_CALL);
    for (let start = 0; start < missing.length; start += CATALOG_LOOKUP_CONCURRENCY) {
      const batch = missing.slice(start, start + CATALOG_LOOKUP_CONCURRENCY);
      await Promise.all(
        batch.map(async (id) => {
          try {
            const game = await this.source.getCatalogGame(id);
            const ttl = game ? CATALOG_FOUND_TTL_MS : CATALOG_MISSING_TTL_MS;
            this.entries.set(id, { game, expiresAt: this.now() + ttl });
          } catch {
            // Not cached: a failed lookup (a 429, say) is retried on the next call.
          }
        })
      );
    }
  }

  get(id: string): CatalogGame | null {
    return this.entries.get(id)?.game ?? null;
  }
}

/**
 * Library games come from the synced library. Games outside it (Discovery, mostly) aren't in
 * the sync log, so their details come from the cached game-details endpoint instead.
 */
async function describeGames(
  items: readonly GameRef[],
  library: LibrarySource,
  catalog: CatalogCache
): Promise<Record<string, unknown>[]> {
  await catalog.load(
    items
      .filter((item) => !library.find(item.igdbGameId, item.platformIgdbId))
      .map((item) => item.igdbGameId)
  );
  return items.map((item) => {
    const entry = library.find(item.igdbGameId, item.platformIgdbId);
    return entry
      ? { ...toSummary(entry.game) }
      : describeCatalogGame(item, catalog.get(item.igdbGameId));
  });
}

function describeCatalogGame(item: GameRef, game: CatalogGame | null): Record<string, unknown> {
  if (!game) {
    return {
      igdbGameId: item.igdbGameId,
      platformIgdbId: item.platformIgdbId,
      title: null,
      list: 'not in library',
      note: 'Details unavailable; do not guess the title.',
    };
  }
  const summary = game.summary;
  return {
    igdbGameId: item.igdbGameId,
    platformIgdbId: item.platformIgdbId,
    title: game.title,
    platform: game.platforms.find((platform) => platform.id === item.platformIgdbId)?.name ?? null,
    list: 'not in library',
    releaseYear: game.releaseYear,
    genres: game.genres,
    themes: game.themes,
    summary:
      summary !== null && summary.length > CATALOG_SUMMARY_MAX_CHARS
        ? `${summary.slice(0, CATALOG_SUMMARY_MAX_CHARS - 1)}…`
        : summary,
  };
}

export function overview(entries: LibraryEntry[]): Record<string, unknown> {
  const library = entries.filter(({ game }) => isLibraryGame(game));
  const byList: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const byPlatform: Record<string, number> = {};
  const ratings: number[] = [];

  for (const { game } of library) {
    byList[game.listType] = (byList[game.listType] ?? 0) + 1;
    if (game.listType === 'collection') {
      const status = game.status ?? 'none';
      byStatus[status] = (byStatus[status] ?? 0) + 1;
      byPlatform[game.platform] = (byPlatform[game.platform] ?? 0) + 1;
    }
    if (game.rating !== null) {
      ratings.push(game.rating);
    }
  }

  const ratingTotal = ratings.reduce((sum, value) => sum + value, 0);
  return {
    total: library.length,
    byList,
    collectionByStatus: byStatus,
    collectionByPlatform: Object.fromEntries(
      Object.entries(byPlatform).sort(([, a], [, b]) => b - a)
    ),
    ratings: {
      count: ratings.length,
      average: ratings.length > 0 ? Math.round((ratingTotal / ratings.length) * 100) / 100 : null,
    },
  };
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function error(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}
