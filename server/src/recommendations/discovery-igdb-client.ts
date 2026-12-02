import {
  createProviderLimiter,
  type ProviderLimiter,
  ProviderThrottleError,
} from '../provider-rate-limit.js';
import { resolveOutboundRateLimit } from '../rate-limit.js';
import {
  deriveSteamAppIdFromWebsites,
  normalizeIgdbWebsites,
} from '../../../shared/igdb-websites-normalization.mjs';
import type { DiscoverySource } from './types.js';

interface TokenCache {
  accessToken: string;
  expiresAtMs: number;
}

/**
 * IGDB game types Discovery accepts, the same rule as the popularity lists:
 * main games, plus remakes and remasters (games of their own even though IGDB
 * gives them the original as a parent). Ports, DLC, bundles and editions stay out.
 */
interface GameTypeFilter {
  allowedIds: number[];
  /** Allowed types that may have a parent game. */
  parentAllowedIds: number[];
}

interface GameTypeCache {
  filter: GameTypeFilter;
  expiresAtMs: number;
}

interface SourceNameCache {
  values: ReadonlyMap<number, string>;
  expiresAtMs: number;
}

export interface DiscoveryIgdbClientOptions {
  twitchClientId: string;
  twitchClientSecret: string;
  requestTimeoutMs: number;
  maxRequestsPerSecond: number;
  fetchImpl?: typeof fetch;
  limiter?: ProviderLimiter;
}

export interface DiscoveryCandidateRecord {
  igdbGameId: string;
  platformIgdbId: number;
  payload: Record<string, unknown>;
  source: DiscoverySource;
  sourceScore: number;
}

interface RawIgdbGame {
  id?: number;
  name?: string;
  summary?: string;
  storyline?: string;
  first_release_date?: number;
  platforms?: Array<{ id?: number; name?: string }>;
  genres?: Array<{ name?: string }>;
  themes?: Array<{ name?: string }>;
  keywords?: Array<{ name?: string }>;
  collections?: Array<{ name?: string }>;
  franchises?: Array<{ name?: string }>;
  involved_companies?: Array<{
    developer?: boolean;
    publisher?: boolean;
    company?: { name?: string };
  }>;
  total_rating_count?: number;
  aggregated_rating_count?: number;
  websites?: unknown;
  similar_games?: unknown;
}

interface RawGameType {
  id?: number;
  type?: string;
}

interface GamesChunkParams {
  source: DiscoverySource;
  offset: number;
  limit: number;
  gameTypes: GameTypeFilter;
  /** Only for the "similar" source: the IGDB ids to fetch and their seed weights. */
  ids?: number[];
  scoreById?: Map<string, number>;
}

const IGDB_PAGE_SIZE = 500;
const GAME_TYPES_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SOURCE_NAME_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const RECENT_MAX_FUTURE_DAYS = 365;
const RECENT_MIN_RATING_COUNT = 25;

export class DiscoveryIgdbClient {
  private readonly fetchImpl: typeof fetch;
  private readonly limiter: ProviderLimiter;
  private tokenCache: TokenCache | null = null;
  private gameTypeCache: GameTypeCache | null = null;
  private websiteTypeCache: SourceNameCache | null = null;

  constructor(private readonly options: DiscoveryIgdbClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.limiter =
      options.limiter ??
      createProviderLimiter(
        'igdb_discovery',
        {
          ...resolveOutboundRateLimit('igdb_discovery'),
          requestsPerSecond: options.maxRequestsPerSecond,
        },
        { now: () => Date.now() }
      );
  }

  async fetchDiscoveryCandidates(params: {
    poolSize: number;
    preferredPlatformIds: number[];
  }): Promise<DiscoveryCandidateRecord[]> {
    const targetSize = Math.max(1, params.poolSize);
    const gameTypes = await this.getGameTypeFilter();
    const [popularGames, recentGames] = await Promise.all([
      this.fetchBySource('popular', targetSize, gameTypes),
      this.fetchBySource('recent', targetSize, gameTypes),
    ]);

    const merged = [...popularGames, ...recentGames];
    const deduped = new Map<string, DiscoveryCandidateRecord>();
    const preferredSet = new Set(params.preferredPlatformIds);

    for (const item of merged) {
      if (
        preferredSet.size > 0 &&
        !preferredSet.has(item.platformIgdbId) &&
        deduped.size >= Math.ceil(targetSize / 3)
      ) {
        continue;
      }

      const key = `${item.igdbGameId}::${String(item.platformIgdbId)}`;
      const existing = deduped.get(key);
      if (!existing || item.sourceScore > existing.sourceScore) {
        deduped.set(key, item);
      }
    }

    return [...deduped.values()].sort(compareCandidates).slice(0, targetSize);
  }

  async fetchDiscoveryCandidatesBySource(params: {
    source: 'popular' | 'recent';
    poolSize: number;
    preferredPlatformIds: number[];
  }): Promise<DiscoveryCandidateRecord[]> {
    const targetSize = Math.max(1, params.poolSize);
    const gameTypes = await this.getGameTypeFilter();
    const rows = await this.fetchBySource(params.source, targetSize, gameTypes);
    const preferredSet = new Set(params.preferredPlatformIds);

    if (preferredSet.size === 0) {
      return [...rows].sort(compareCandidates).slice(0, targetSize);
    }

    const preferred = rows.filter((entry) => preferredSet.has(entry.platformIgdbId));
    const other = rows.filter((entry) => !preferredSet.has(entry.platformIgdbId));
    return [...preferred, ...other].sort(compareCandidates).slice(0, targetSize);
  }

  /**
   * Fetches specific IGDB games (the "similar" source), one row per game: the
   * first platform the user owns games on, else IGDB's first platform. The
   * ranking dedupes by game anyway, and fewer rows keeps enrichment cheap.
   */
  async fetchDiscoveryCandidatesByIds(params: {
    seeds: Array<{ igdbGameId: string; weight: number }>;
    preferredPlatformIds: number[];
  }): Promise<DiscoveryCandidateRecord[]> {
    const scoreById = new Map<string, number>();
    for (const seed of params.seeds) {
      if (/^\d+$/.test(seed.igdbGameId)) {
        scoreById.set(seed.igdbGameId, seed.weight);
      }
    }
    if (scoreById.size === 0) {
      return [];
    }

    const gameTypes = await this.getGameTypeFilter();
    const ids = [...scoreById.keys()].map(Number);
    const rows: DiscoveryCandidateRecord[] = [];
    for (let offset = 0; offset < ids.length; offset += IGDB_PAGE_SIZE) {
      const chunk = ids.slice(offset, offset + IGDB_PAGE_SIZE);
      rows.push(
        ...(await this.fetchGamesChunk({
          source: 'similar',
          offset: 0,
          limit: chunk.length,
          gameTypes,
          ids: chunk,
          scoreById,
        }))
      );
    }

    const preferredSet = new Set(params.preferredPlatformIds);
    const byGame = new Map<string, DiscoveryCandidateRecord>();
    for (const row of rows) {
      const existing = byGame.get(row.igdbGameId);
      if (
        !existing ||
        (!preferredSet.has(existing.platformIgdbId) && preferredSet.has(row.platformIgdbId))
      ) {
        byGame.set(row.igdbGameId, row);
      }
    }

    return [...byGame.values()].sort(compareCandidates);
  }

  private async fetchBySource(
    source: 'popular' | 'recent',
    desired: number,
    gameTypes: GameTypeFilter
  ): Promise<DiscoveryCandidateRecord[]> {
    const candidates: DiscoveryCandidateRecord[] = [];
    let offset = 0;

    while (candidates.length < desired) {
      const chunk = await this.fetchGamesChunk({
        source,
        offset,
        limit: Math.min(IGDB_PAGE_SIZE, desired),
        gameTypes,
      });
      if (chunk.length === 0) {
        break;
      }

      candidates.push(...chunk);
      offset += IGDB_PAGE_SIZE;

      if (chunk.length < IGDB_PAGE_SIZE) {
        break;
      }
    }

    return candidates;
  }

  private async fetchGamesChunk(params: GamesChunkParams): Promise<DiscoveryCandidateRecord[]> {
    const token = await this.getAccessToken();
    const websiteTypeNames = await this.getWebsiteTypeNames(token);
    const lease = await this.limiter.acquire();
    const body = buildGamesQuery({
      source: params.source,
      offset: params.offset,
      limit: params.limit,
      gameTypes: params.gameTypes,
      ids: params.ids,
    });
    let response: Response;
    try {
      response = await this.fetchWithTimeout('https://api.igdb.com/v4/games', {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body,
      });
    } finally {
      lease.release();
    }

    if (!response.ok) {
      if (response.status === 429) {
        this.limiter.consumeRateLimitHeaders(response.headers);
        throw new ProviderThrottleError({
          policyName: 'igdb_discovery',
          source: 'upstream_429',
          retryAfterSeconds: this.limiter.getCooldownRemainingSeconds(),
          message: 'IGDB discovery request throttled',
        });
      }
      const errorBody = await safeReadText(response);
      throw new Error(
        `IGDB discovery fetch failed (${params.source}) with status ${String(response.status)}${errorBody ? `: ${errorBody.slice(0, 280)}` : ''}`
      );
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      return [];
    }

    const rows: DiscoveryCandidateRecord[] = [];

    for (const raw of payload as RawIgdbGame[]) {
      const igdbGameId = parsePositiveInteger(raw.id);
      if (!igdbGameId) {
        continue;
      }

      const platforms = normalizePlatforms(raw.platforms);
      if (platforms.length === 0) {
        continue;
      }

      const releaseYear = normalizeReleaseYear(raw.first_release_date);
      const title = normalizeText(raw.name);
      if (!title) {
        continue;
      }

      const score =
        params.source === 'similar'
          ? (params.scoreById?.get(String(igdbGameId)) ?? 0)
          : computeSourceScore(raw, params.source);
      const developers = normalizeCompanies(raw.involved_companies, 'developer');
      const publishers = normalizeCompanies(raw.involved_companies, 'publisher');
      const websites = normalizeIgdbWebsites(
        {
          websites: raw.websites,
        },
        {
          websiteTypeNames,
        }
      );
      const steamAppId = deriveSteamAppIdFromWebsites(websites);
      const payloadBase: Record<string, unknown> = {
        igdbGameId: String(igdbGameId),
        title,
        summary: normalizeText(raw.summary),
        storyline: normalizeText(raw.storyline),
        releaseYear,
        genres: normalizeNamedList(raw.genres),
        themes: normalizeNamedList(raw.themes),
        keywords: normalizeNamedList(raw.keywords),
        collections: normalizeNamedList(raw.collections),
        franchises: normalizeNamedList(raw.franchises),
        developers,
        publishers,
        similarGameIgdbIds: normalizeIdList(raw.similar_games),
        reviewScore: null,
        metacriticScore: null,
        mobyScore: null,
        reviewSource: null,
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
        status: null,
        rating: null,
        listType: 'discovery',
        websites,
        steamAppId,
      };

      for (const platform of platforms) {
        rows.push({
          igdbGameId: String(igdbGameId),
          platformIgdbId: platform.id,
          payload: {
            ...payloadBase,
            platformIgdbId: platform.id,
            platform: platform.name,
            platforms: [platform.name],
            platformOptions: [{ id: platform.id, name: platform.name }],
          },
          source: params.source,
          sourceScore: score,
        });
      }
    }

    return rows;
  }

  private async getGameTypeFilter(): Promise<GameTypeFilter> {
    const now = Date.now();

    if (this.gameTypeCache && this.gameTypeCache.expiresAtMs > now) {
      return this.gameTypeCache.filter;
    }

    const token = await this.getAccessToken();
    const lease = await this.limiter.acquire();

    let response: Response;
    try {
      response = await this.fetchWithTimeout('https://api.igdb.com/v4/game_types', {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        // IGDB returns 10 rows unless told otherwise; there are about 15 types.
        body: 'fields id,type; limit 500;',
      });
    } finally {
      lease.release();
    }

    if (!response.ok) {
      if (response.status === 429) {
        this.limiter.consumeRateLimitHeaders(response.headers);
        throw new ProviderThrottleError({
          policyName: 'igdb_discovery',
          source: 'upstream_429',
          retryAfterSeconds: this.limiter.getCooldownRemainingSeconds(),
          message: 'IGDB game_types request throttled',
        });
      }
      const errorBody = await safeReadText(response);
      throw new Error(
        `IGDB game_types fetch failed with status ${String(response.status)}${errorBody ? `: ${errorBody.slice(0, 280)}` : ''}`
      );
    }

    const payload: unknown = await response.json();
    const filter: GameTypeFilter = { allowedIds: [], parentAllowedIds: [] };
    let sawMainGame = false;
    for (const entry of Array.isArray(payload) ? payload : []) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      // "Main Game" is id 0, so ids are checked as non-negative, not positive.
      const id = (entry as RawGameType).id;
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) {
        continue;
      }
      const label = normalizeGameTypeLabel((entry as RawGameType).type);
      if (label === 'main game') {
        sawMainGame = true;
        filter.allowedIds.push(id);
      } else if (label === 'remake' || label === 'remaster') {
        filter.allowedIds.push(id);
        filter.parentAllowedIds.push(id);
      }
    }
    filter.allowedIds.sort((left, right) => left - right);
    filter.parentAllowedIds.sort((left, right) => left - right);
    // Never filter by a partial list: without "Main Game" in it, every
    // ordinary game would be excluded. No filter is the safer failure.
    if (!sawMainGame) {
      filter.allowedIds = [];
      filter.parentAllowedIds = [];
    }

    this.gameTypeCache = {
      filter,
      expiresAtMs: now + GAME_TYPES_CACHE_TTL_MS,
    };

    return filter;
  }

  private async getWebsiteTypeNames(token: string): Promise<ReadonlyMap<number, string>> {
    const cached = this.websiteTypeCache;
    const now = Date.now();
    if (cached && cached.expiresAtMs > now) {
      return cached.values;
    }

    const values = await this.fetchNameMap({
      token,
      url: 'https://api.igdb.com/v4/website_types',
      fields: 'fields id,type; limit 500;',
      valueKey: 'type',
    });
    this.websiteTypeCache = {
      values,
      expiresAtMs: now + SOURCE_NAME_CACHE_TTL_MS,
    };
    return values;
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.tokenCache && this.tokenCache.expiresAtMs > now + 30_000) {
      return this.tokenCache.accessToken;
    }

    const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
    tokenUrl.searchParams.set('client_id', this.options.twitchClientId);
    tokenUrl.searchParams.set('client_secret', this.options.twitchClientSecret);
    tokenUrl.searchParams.set('grant_type', 'client_credentials');

    const response = await this.fetchWithTimeout(tokenUrl.toString(), {
      method: 'POST',
    });
    if (!response.ok) {
      throw new Error(`Twitch token fetch failed with status ${String(response.status)}`);
    }

    const payload = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
    const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : 0;
    if (!accessToken) {
      throw new Error('Twitch token response did not include access_token');
    }

    this.tokenCache = {
      accessToken,
      expiresAtMs: now + Math.max(60_000, Math.trunc(expiresIn * 1000)),
    };

    return accessToken;
  }

  private async fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, this.options.requestTimeoutMs);

    try {
      return await this.fetchImpl(url, {
        ...options,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async fetchNameMap(params: {
    token: string;
    url: string;
    fields: string;
    valueKey: 'name' | 'type';
  }): Promise<ReadonlyMap<number, string>> {
    const lease = await this.limiter.acquire();
    let response: Response;
    try {
      response = await this.fetchWithTimeout(params.url, {
        method: 'POST',
        headers: {
          'Client-ID': this.options.twitchClientId,
          Authorization: `Bearer ${params.token}`,
          'Content-Type': 'text/plain',
        },
        body: params.fields,
      });
    } finally {
      lease.release();
    }

    if (!response.ok) {
      if (response.status === 429) {
        this.limiter.consumeRateLimitHeaders(response.headers);
        throw new ProviderThrottleError({
          policyName: 'igdb_discovery',
          source: 'upstream_429',
          retryAfterSeconds: this.limiter.getCooldownRemainingSeconds(),
          message: 'IGDB discovery source metadata request throttled',
        });
      }
      return new Map();
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      return new Map();
    }

    const values = new Map<number, string>();
    for (const row of payload) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        continue;
      }

      const id = parsePositiveInteger((row as { id?: unknown }).id);
      const value = (row as { name?: unknown; type?: unknown })[params.valueKey];
      if (!id || typeof value !== 'string' || value.trim().length === 0) {
        continue;
      }

      values.set(id, value.trim());
    }

    return values;
  }
}

function buildGamesQuery(params: {
  source: DiscoverySource;
  offset: number;
  limit: number;
  gameTypes: GameTypeFilter;
  ids?: number[];
}): string {
  const sortClause =
    params.source === 'popular' ? 'sort total_rating_count desc;' : 'sort first_release_date desc;';
  const recentMaxReleaseUnix =
    Math.floor(Date.now() / 1000) + RECENT_MAX_FUTURE_DAYS * 24 * 60 * 60;
  const { allowedIds, parentAllowedIds } = params.gameTypes;
  // If IGDB's type list could not be read, fall back to no type filter.
  const gameTypeClause = allowedIds.length > 0 ? ` & game_type = (${allowedIds.join(',')})` : '';
  const parentClause =
    parentAllowedIds.length > 0
      ? `(parent_game = null | game_type = (${parentAllowedIds.join(',')}))`
      : 'parent_game = null';
  const sourceWhereClause =
    params.source === 'similar'
      ? `where id = (${(params.ids ?? []).join(',')}) & platforms != null & ${parentClause} & version_parent = null${gameTypeClause};`
      : params.source === 'popular'
        ? `where total_rating_count != null & platforms != null & ${parentClause} & version_parent = null${gameTypeClause};`
        : `where first_release_date != null & first_release_date <= ${String(recentMaxReleaseUnix)} & platforms != null & ${parentClause} & version_parent = null${gameTypeClause} & (total_rating_count >= ${String(RECENT_MIN_RATING_COUNT)} | aggregated_rating_count >= ${String(RECENT_MIN_RATING_COUNT)});`;

  return [
    'fields id,name,summary,storyline,first_release_date,platforms.id,platforms.name,',
    'genres.name,themes.name,keywords.name,collections.name,franchises.name,',
    'involved_companies.company.name,involved_companies.developer,involved_companies.publisher,',
    'total_rating_count,aggregated_rating_count,similar_games,',
    'websites.type,websites.category,websites.url,websites.trusted;',
    sourceWhereClause,
    params.source === 'similar' ? '' : sortClause,
    `limit ${String(params.limit)};`,
    `offset ${String(params.offset)};`,
  ].join(' ');
}

function normalizeGameTypeLabel(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }

  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

async function safeReadText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function parsePositiveInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** IGDB ids from an expanded-or-not id list (`similar_games` comes back as numbers). */
function normalizeIdList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const ids = value
    .map((entry) =>
      parsePositiveInteger(
        entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : entry
      )
    )
    .filter((id): id is number => id !== null)
    .map(String);
  return [...new Set(ids)];
}

function normalizeNamedList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value
        .map((entry) => {
          if (!entry || typeof entry !== 'object') {
            return '';
          }
          const name = (entry as { name?: unknown }).name;
          return typeof name === 'string' ? name.trim() : '';
        })
        .filter((entry) => entry.length > 0)
    ),
  ];
}

function normalizeCompanies(value: unknown, mode: 'developer' | 'publisher'): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value
        .map((entry) => {
          if (!entry || typeof entry !== 'object') {
            return '';
          }
          const company = (entry as { company?: { name?: unknown } }).company;
          const isDeveloper = Boolean((entry as { developer?: unknown }).developer);
          const isPublisher = Boolean((entry as { publisher?: unknown }).publisher);
          if ((mode === 'developer' && !isDeveloper) || (mode === 'publisher' && !isPublisher)) {
            return '';
          }
          const name = company?.name;
          return typeof name === 'string' ? name.trim() : '';
        })
        .filter((entry) => entry.length > 0)
    ),
  ];
}

function normalizePlatforms(value: unknown): Array<{ id: number; name: string }> {
  if (!Array.isArray(value)) {
    return [];
  }

  const rows: Array<{ id: number; name: string }> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const id = parsePositiveInteger((entry as { id?: unknown }).id);
    const name = normalizeText((entry as { name?: unknown }).name);
    if (!id || !name) {
      continue;
    }
    rows.push({ id, name });
  }

  const dedupe = new Map<number, { id: number; name: string }>();
  for (const row of rows) {
    dedupe.set(row.id, row);
  }

  return [...dedupe.values()];
}

function normalizeReleaseYear(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const date = new Date(value * 1000);
  const year = date.getUTCFullYear();
  if (!Number.isInteger(year) || year < 1970 || year > 2200) {
    return null;
  }
  return year;
}

function computeSourceScore(row: RawIgdbGame, source: 'popular' | 'recent'): number {
  if (source === 'recent') {
    const release = typeof row.first_release_date === 'number' ? row.first_release_date : 0;
    return release > 0 ? release : 0;
  }

  const count =
    typeof row.total_rating_count === 'number'
      ? row.total_rating_count
      : typeof row.aggregated_rating_count === 'number'
        ? row.aggregated_rating_count
        : 0;
  return count;
}

function compareCandidates(
  left: DiscoveryCandidateRecord,
  right: DiscoveryCandidateRecord
): number {
  if (left.sourceScore !== right.sourceScore) {
    return right.sourceScore - left.sourceScore;
  }
  if (left.igdbGameId !== right.igdbGameId) {
    return left.igdbGameId.localeCompare(right.igdbGameId, 'en');
  }
  return left.platformIgdbId - right.platformIgdbId;
}
