import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type {
  CatalogGame,
  RecommendationItem,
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
}

/** Catalog lookups in flight at once; the game-details route allows 50 requests a minute. */
const CATALOG_LOOKUP_CONCURRENCY = 4;
const CATALOG_SUMMARY_MAX_CHARS = 300;

const SERVER_INSTRUCTIONS = [
  "Read-only access to the user's Game Shelf: their video game library (Collection), Wishlist, and",
  'the recommendation engine that ranks them.',
  'Ratings are 1–5 stars in half steps and are only given to completed games, so "completed" alone is',
  'not a like or dislike; dropped games are a meaningful negative signal.',
  'hltbMainHours is HowLongToBeat main-story length. "owned" means a known copy (LaunchBox or manual).',
  'Start with get_recent_activity and get_recommendations for "what should I play next" questions,',
  'then use get_game for details.',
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
  recommendations: RecommendationSource
): McpServer {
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
        sort: z.enum(['title', 'rating', 'hltb', 'releaseYear', 'recentlyChanged']).optional(),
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
        items: await describeRecommendations(result.items, library, recommendations),
      });
    }
  );

  return server;
}

/**
 * Library games come from the synced library. Games outside it (Discovery, mostly) aren't in
 * the sync log, so their details come from the cached game-details endpoint instead.
 */
async function describeRecommendations(
  items: RecommendationItem[],
  library: LibrarySource,
  recommendations: RecommendationSource
): Promise<Record<string, unknown>[]> {
  const missing = [
    ...new Set(
      items
        .filter((item) => !library.find(item.igdbGameId, item.platformIgdbId))
        .map((item) => item.igdbGameId)
    ),
  ];
  const catalog = new Map<string, CatalogGame | null>();
  for (let start = 0; start < missing.length; start += CATALOG_LOOKUP_CONCURRENCY) {
    const batch = missing.slice(start, start + CATALOG_LOOKUP_CONCURRENCY);
    const results = await Promise.all(
      batch.map((id) => recommendations.getCatalogGame(id).catch(() => null))
    );
    batch.forEach((id, index) => catalog.set(id, results[index] ?? null));
  }

  return items.map((item) => {
    const entry = library.find(item.igdbGameId, item.platformIgdbId);
    const details = entry
      ? toSummary(entry.game)
      : describeCatalogGame(item, catalog.get(item.igdbGameId) ?? null);
    return {
      rank: item.rank,
      score: Math.round(item.scoreTotal * 1000) / 1000,
      ...details,
      why: item.explanations.headline,
      reasons: item.explanations.bullets.map((bullet) =>
        bullet.evidence.length > 0 ? `${bullet.label}: ${bullet.evidence.join(', ')}` : bullet.label
      ),
    };
  });
}

function describeCatalogGame(
  item: RecommendationItem,
  game: CatalogGame | null
): Record<string, unknown> {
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
