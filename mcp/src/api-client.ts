import type { McpConfig } from './config.js';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SyncChange {
  eventId: string;
  entityType: string;
  operation: string;
  payload: unknown;
  serverTimestamp: string;
}

export interface SyncPullResponse {
  cursor: string;
  changes: SyncChange[];
}

export type RecommendationTarget = 'BACKLOG' | 'WISHLIST' | 'DISCOVERY';
export type RuntimeMode = 'NEUTRAL' | 'SHORT' | 'LONG';

export interface RecommendationBullet {
  type: string;
  label: string;
  evidence: string[];
  delta: number;
}

export interface RecommendationItem {
  igdbGameId: string;
  platformIgdbId: number;
  rank: number;
  scoreTotal: number;
  explanations: {
    headline: string;
    bullets: RecommendationBullet[];
  };
}

export type TopRecommendationsResult =
  | {
      status: 'READY';
      target: RecommendationTarget;
      runtimeMode: RuntimeMode;
      generatedAt: string | null;
      items: RecommendationItem[];
    }
  | { status: 'QUEUED'; message: string };

export interface SimilarGameItem {
  igdbGameId: string;
  platformIgdbId: number;
  similarity: number;
  reasons: {
    summary: string;
    sharedTokens: Record<string, string[]>;
  };
}

/** IGDB details for a game outside the library, from the cached game-details endpoint. */
export interface CatalogGame {
  igdbGameId: string;
  title: string;
  platforms: { id: number; name: string }[];
  releaseYear: number | null;
  genres: string[];
  themes: string[];
  summary: string | null;
}

const CLIENT_TOKEN_HEADER = 'X-Game-Shelf-Client-Token';

/**
 * Read-only client for the game-shelf API. It never calls sync push or any other write route:
 * sync pull is a POST only because it takes a cursor in the body.
 */
export class GameShelfApiClient {
  private readonly config: McpConfig;
  private readonly fetchImpl: FetchLike;

  constructor(config: McpConfig, fetchImpl: FetchLike = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async pullSync(cursor: string): Promise<SyncPullResponse> {
    const body = await this.request('/v1/sync/pull', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CLIENT_TOKEN_HEADER]: this.config.clientToken,
      },
      body: JSON.stringify({ cursor }),
    });

    if (!isRecord(body) || typeof body['cursor'] !== 'string' || !Array.isArray(body['changes'])) {
      throw new Error('Unexpected sync pull response from the game-shelf API.');
    }

    return { cursor: body['cursor'], changes: body['changes'] as SyncChange[] };
  }

  async getTopRecommendations(
    target: RecommendationTarget,
    runtimeMode: RuntimeMode,
    limit: number
  ): Promise<TopRecommendationsResult> {
    const params = new URLSearchParams({ target, runtimeMode, limit: String(limit) });
    const response = await this.fetchWithTimeout(`/v1/recommendations/top?${params.toString()}`, {
      method: 'GET',
    });

    if (response.status === 202) {
      return {
        status: 'QUEUED',
        message: 'No recommendations are ready yet; the server queued a rebuild. Try again later.',
      };
    }

    const body = await readJson(response);
    if (!isRecord(body) || !Array.isArray(body['items'])) {
      throw new Error('Unexpected recommendations response from the game-shelf API.');
    }

    return {
      status: 'READY',
      target,
      runtimeMode: (body['runtimeMode'] as RuntimeMode | undefined) ?? runtimeMode,
      generatedAt: typeof body['generatedAt'] === 'string' ? body['generatedAt'] : null,
      items: body['items'] as RecommendationItem[],
    };
  }

  /** GET /v1/recommendations/similar/:id: the engine's "More like this" for one game. */
  async getSimilarGames(
    igdbGameId: string,
    platformIgdbId: number,
    target: RecommendationTarget,
    limit: number
  ): Promise<SimilarGameItem[]> {
    const params = new URLSearchParams({
      target,
      platformIgdbId: String(platformIgdbId),
      limit: String(limit),
    });
    const body = await this.request(
      `/v1/recommendations/similar/${encodeURIComponent(igdbGameId)}?${params.toString()}`,
      { method: 'GET' }
    );
    if (!isRecord(body) || !Array.isArray(body['items'])) {
      throw new Error('Unexpected similar games response from the game-shelf API.');
    }
    return body['items'].flatMap((item): SimilarGameItem[] => {
      if (
        !isRecord(item) ||
        typeof item['igdbGameId'] !== 'string' ||
        typeof item['platformIgdbId'] !== 'number' ||
        typeof item['similarity'] !== 'number'
      ) {
        return [];
      }
      const reasons = isRecord(item['reasons']) ? item['reasons'] : {};
      const shared = isRecord(reasons['sharedTokens']) ? reasons['sharedTokens'] : {};
      return [
        {
          igdbGameId: item['igdbGameId'],
          platformIgdbId: item['platformIgdbId'],
          similarity: item['similarity'],
          reasons: {
            summary: typeof reasons['summary'] === 'string' ? reasons['summary'] : '',
            sharedTokens: Object.fromEntries(
              Object.entries(shared).map(([key, tokens]) => [key, readStrings(tokens)])
            ),
          },
        },
      ];
    });
  }

  /** GET /v1/games/:id: the same cached lookup the Discover page uses. Null when not found. */
  async getCatalogGame(igdbGameId: string): Promise<CatalogGame | null> {
    const response = await this.fetchWithTimeout(`/v1/games/${encodeURIComponent(igdbGameId)}`, {
      method: 'GET',
    });
    if (response.status === 404) {
      return null;
    }
    const body = await readJson(response);
    const item = isRecord(body) && isRecord(body['item']) ? body['item'] : null;
    const title = item && typeof item['title'] === 'string' ? item['title'].trim() : '';
    if (!item || !title) {
      return null;
    }
    return {
      igdbGameId,
      title,
      platforms: Array.isArray(item['platformOptions'])
        ? item['platformOptions'].flatMap((option) =>
            isRecord(option) &&
            typeof option['id'] === 'number' &&
            typeof option['name'] === 'string'
              ? [{ id: option['id'], name: option['name'] }]
              : []
          )
        : [],
      releaseYear: typeof item['releaseYear'] === 'number' ? item['releaseYear'] : null,
      genres: readStrings(item['genres']),
      themes: readStrings(item['themes']),
      summary: typeof item['summary'] === 'string' ? item['summary'] : null,
    };
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    return readJson(await this.fetchWithTimeout(path, init));
  }

  private async fetchWithTimeout(path: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(`${this.config.apiBaseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    });
  }
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('The game-shelf API rejected the client token (401).');
    }
    throw new Error(`The game-shelf API returned ${String(response.status)}.`);
  }
  return response.json();
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
