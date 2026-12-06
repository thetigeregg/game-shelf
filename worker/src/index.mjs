import { IGDB_TO_THEGAMESDB_PLATFORM_ID } from './platform-id-map.mjs';
import {
  normalizeIgdbScreenshotList,
  normalizeIgdbVideoList,
} from '../../shared/igdb-media-normalization.mjs';
import {
  deriveSteamAppIdFromWebsites,
  normalizeIgdbWebsites,
} from '../../shared/igdb-websites-normalization.mjs';
import {
  createProviderLimiter,
  parseRetryAfterSeconds as parseSharedRetryAfterSeconds,
  ProviderThrottleError,
} from '../../shared/provider-rate-limit.mjs';
import { installSingleLineConsole } from '../../shared/single-line-console.mjs';

const TOKEN_EXPIRY_BUFFER_MS = 60_000;
const IGDB_RATE_LIMIT_MIN_COOLDOWN_SECONDS = 20;
const IGDB_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS = 15;
const IGDB_RATE_LIMIT_MAX_COOLDOWN_SECONDS = 60;
const MAX_BOX_ART_RESULTS = 30;
const IGDB_REQUEST_TIMEOUT_DEFAULT_MS = 15_000;
const THEGAMESDB_REQUEST_TIMEOUT_DEFAULT_MS = 15_000;
const THE_GAMES_DB_PREFERRED_COUNTRY_IDS = new Set([50]);
const THE_GAMES_DB_SECONDARY_COUNTRY_ID = 0;
const THE_GAMES_DB_PREFERRED_REGION_IDS = new Set([2]);
const THE_GAMES_DB_SECONDARY_REGION_IDS = new Set([1]);
const IGDB_REFERENCE_DATA_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const IGDB_CATEGORY_REMAKE = 8;
const IGDB_CATEGORY_REMASTER = 9;

const tokenCache = {
  accessToken: null,
  expiresAt: 0,
};
const igdbSearchVariantCache = {
  preferredVariantIndex: 0,
  disabledVariants: new Set(),
};
const igdbPlatformCache = {
  items: null,
  expiresAt: 0,
};
const websiteTypeCache = {
  items: null,
  expiresAt: 0,
};
let localRequestLimiter = null;
let igdbOutboundLimiter = null;

if (process.env.NODE_ENV !== 'test') {
  installSingleLineConsole();
}

export function resetCaches() {
  tokenCache.accessToken = null;
  tokenCache.expiresAt = 0;
  igdbSearchVariantCache.preferredVariantIndex = 0;
  igdbSearchVariantCache.disabledVariants.clear();
  igdbPlatformCache.items = null;
  igdbPlatformCache.expiresAt = 0;
  websiteTypeCache.items = null;
  websiteTypeCache.expiresAt = 0;
  localRequestLimiter?.reset();
  igdbOutboundLimiter?.reset();
  localRequestLimiter = null;
  igdbOutboundLimiter = null;
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

function normalizeSearchQuery(url) {
  return (url.searchParams.get('q') ?? '').trim();
}

function normalizePlatformQuery(url) {
  return (url.searchParams.get('platform') ?? '').trim();
}

function normalizePlatformIgdbIdQuery(url) {
  const raw = (url.searchParams.get('platformIgdbId') ?? '').trim();

  if (!/^\d+$/.test(raw)) {
    return null;
  }

  const parsed = Number.parseInt(raw, 10);

  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

function normalizeLimitQuery(url, fallback) {
  const raw = String(url.searchParams.get('limit') ?? '').trim();

  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);

  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, 1), 100);
}

function normalizeOffsetQuery(url) {
  const raw = String(url.searchParams.get('offset') ?? '').trim();

  if (!raw) {
    return 0;
  }

  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function normalizeGameIdFromPath(pathname) {
  const match = pathname.match(/^\/v1\/games\/(\d+)$/);
  return match ? match[1] : null;
}

function normalizeSeriesIdFromPath(pathname) {
  const match = pathname.match(/^\/v1\/series\/(\d+)$/);
  if (!match) {
    return null;
  }

  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? String(parsed) : null;
}

function resolveTheGamesDbPlatformId(igdbPlatformId) {
  if (!Number.isInteger(igdbPlatformId) || igdbPlatformId <= 0) {
    return null;
  }

  const mapped = IGDB_TO_THEGAMESDB_PLATFORM_ID.get(igdbPlatformId);
  return Number.isInteger(mapped) && mapped > 0 ? mapped : null;
}

function getMappedIgdbPlatformIds() {
  return [...IGDB_TO_THEGAMESDB_PLATFORM_ID.keys()]
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((left, right) => left - right);
}

function isSensitiveUrl(urlString) {
  return urlString.startsWith('https://id.twitch.tv/oauth2/token');
}

function sanitizeUrlForLogs(urlInput) {
  try {
    const parsed = new URL(String(urlInput));
    const sensitiveKeys = ['client_secret', 'apikey', 'client_id'];

    sensitiveKeys.forEach((key) => {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, '***');
      }
    });

    return parsed.toString();
  } catch {
    return String(urlInput);
  }
}

function buildBodyPreview(body) {
  return typeof body === 'string' && body.length > 0 ? body : undefined;
}

function shouldLogHttp(env, requestUrl) {
  if (typeof env.DEBUG_HTTP_LOGS === 'string') {
    return env.DEBUG_HTTP_LOGS.toLowerCase() === 'true';
  }

  const hostname = requestUrl.hostname.toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function createLoggedFetch(fetchImpl, debugHttpEnabled) {
  if (!debugHttpEnabled) {
    return fetchImpl;
  }

  return async (url, options = {}) => {
    const method =
      typeof options?.method === 'string' && options.method.length > 0 ? options.method : 'GET';
    const sanitizedUrl = sanitizeUrlForLogs(url);

    console.info('[http] request', {
      method,
      url: sanitizedUrl,
      body: buildBodyPreview(options?.body),
    });

    const response = await fetchImpl(url, options);
    let responsePreview;

    if (!isSensitiveUrl(String(url))) {
      try {
        responsePreview = await response.clone().text();
      } catch {
        responsePreview = undefined;
      }
    }

    console.info('[http] response', {
      method,
      url: sanitizedUrl,
      status: response.status,
      body: responsePreview,
    });

    return response;
  };
}

function normalizeIgdbReferenceId(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }

  if (typeof value === 'object' && value !== null) {
    const nestedId = value.id;

    if (typeof nestedId === 'number' && Number.isFinite(nestedId)) {
      return String(Math.trunc(nestedId));
    }
  }

  return null;
}

function normalizeIgdbRankScore(game) {
  const candidates = [
    game?.total_rating_count,
    game?.rating_count,
    game?.hypes,
    game?.aggregated_rating_count,
  ];

  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }

  return Number.NEGATIVE_INFINITY;
}

function normalizeGameTypeLabel(gameType) {
  if (typeof gameType === 'string' && gameType.trim().length > 0) {
    return gameType.trim().toLowerCase();
  }

  if (gameType && typeof gameType === 'object') {
    const fromTypeField = typeof gameType.type === 'string' ? gameType.type.trim() : '';

    if (fromTypeField.length > 0) {
      return fromTypeField.toLowerCase();
    }
  }

  return null;
}

function normalizeGameTypeValue(gameType) {
  const normalizedLabel = normalizeGameTypeLabel(gameType);

  if (!normalizedLabel) {
    return null;
  }

  return (
    normalizedLabel
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_]/g, '')
      .trim() || null
  );
}

function isRemakeOrRemaster(gameType, categoryFallback) {
  const normalizedType = normalizeGameTypeLabel(gameType);

  if (normalizedType === 'remake' || normalizedType === 'remaster') {
    return true;
  }

  // Backward-compatible fallback while game_type rollout is validated.
  const normalizedCategory = typeof categoryFallback === 'number' ? categoryFallback : Number.NaN;
  return (
    normalizedCategory === IGDB_CATEGORY_REMAKE || normalizedCategory === IGDB_CATEGORY_REMASTER
  );
}

function getOriginalGameId(game) {
  const parentGame = normalizeIgdbReferenceId(game?.parent_game);

  if (parentGame) {
    return parentGame;
  }

  return normalizeIgdbReferenceId(game?.version_parent);
}

function sortIgdbSearchResults(games) {
  if (!Array.isArray(games) || games.length <= 1) {
    return Array.isArray(games) ? games : [];
  }

  const indexed = games.map((game, index) => ({
    game,
    index,
    id: normalizeIgdbReferenceId(game?.id),
    rankScore: normalizeIgdbRankScore(game),
    originalId: getOriginalGameId(game),
    isRemakeOrRemaster: isRemakeOrRemaster(game?.game_type, game?.category),
  }));

  const idSet = new Set(indexed.map((entry) => entry.id).filter(Boolean));

  indexed.sort((left, right) => {
    if (left.rankScore !== right.rankScore) {
      return right.rankScore - left.rankScore;
    }

    return left.index - right.index;
  });

  const byId = new Map(indexed.map((entry, index) => [entry.id, index]));

  indexed.forEach((entry) => {
    if (!entry.isRemakeOrRemaster || !entry.originalId || !idSet.has(entry.originalId)) {
      return;
    }

    let remakeIndex = byId.get(entry.id);
    let originalIndex = byId.get(entry.originalId);

    if (
      typeof remakeIndex !== 'number' ||
      typeof originalIndex !== 'number' ||
      remakeIndex > originalIndex
    ) {
      return;
    }

    const [remakeEntry] = indexed.splice(remakeIndex, 1);
    originalIndex = byId.get(entry.originalId);

    if (typeof originalIndex !== 'number') {
      return;
    }

    indexed.splice(originalIndex + 1, 0, remakeEntry);
    byId.clear();
    indexed.forEach((item, index) => {
      byId.set(item.id, index);
    });
  });

  return indexed.map((entry) => entry.game);
}

function isBoxArtSearchPath(pathname) {
  return pathname === '/v1/images/boxart/search';
}

function parseRetryAfterSeconds(value, nowMs) {
  return parseSharedRetryAfterSeconds(value, nowMs, {
    minCooldownSeconds: IGDB_RATE_LIMIT_MIN_COOLDOWN_SECONDS,
    maxCooldownSeconds: IGDB_RATE_LIMIT_MAX_COOLDOWN_SECONDS,
  });
}

function resolveRetryAfterSecondsFromHeaders(headers, nowMs) {
  const parsed = parseRetryAfterSeconds(headers?.get('Retry-After') ?? null, nowMs);
  return (
    parsed ??
    Math.max(IGDB_RATE_LIMIT_MIN_COOLDOWN_SECONDS, IGDB_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS)
  );
}

class UpstreamRateLimitError extends Error {
  constructor(retryAfterSeconds) {
    super('IGDB upstream rate limit exceeded');
    this.name = 'UpstreamRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function getLocalRequestLimiter(env = {}, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  if (!localRequestLimiter) {
    localRequestLimiter = createProviderLimiter(
      'igdb_metadata_proxy_local',
      {
        maxRequests: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MAX_REQUESTS',
          60
        ),
        windowMs: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_WINDOW_MS',
          60_000
        ),
        minCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MIN_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_MIN_COOLDOWN_SECONDS
        ),
        defaultCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_DEFAULT_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS
        ),
        maxCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MAX_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_MAX_COOLDOWN_SECONDS
        ),
      },
      { now }
    );
  }

  return localRequestLimiter;
}

function getIgdbOutboundLimiter(env = {}, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  if (!igdbOutboundLimiter) {
    igdbOutboundLimiter = createProviderLimiter(
      'igdb_metadata_proxy',
      {
        requestsPerSecond: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_REQUESTS_PER_SECOND',
          4
        ),
        maxConcurrent: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MAX_CONCURRENT',
          8
        ),
        minCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MIN_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_MIN_COOLDOWN_SECONDS
        ),
        defaultCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_DEFAULT_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_DEFAULT_COOLDOWN_SECONDS
        ),
        maxCooldownSeconds: readPositiveIntegerEnv(
          env,
          'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_MAX_COOLDOWN_SECONDS',
          IGDB_RATE_LIMIT_MAX_COOLDOWN_SECONDS
        ),
      },
      { now }
    );
  }

  return igdbOutboundLimiter;
}

export const __testables = {
  normalizePlatformIgdbIdQuery,
  normalizeLimitQuery,
  normalizeOffsetQuery,
  normalizeIgdbReleaseDates,
  normalizeIgdbReferenceId,
  normalizeIgdbRankScore,
  normalizeGameTypeLabel,
  normalizeGameTypeValue,
  isRemakeOrRemaster,
  getOriginalGameId,
  sortIgdbSearchResults,
  resolveTheGamesDbPlatformId,
  sanitizeUrlForLogs,
  buildBodyPreview,
  parseRetryAfterSeconds,
  resolveRetryAfterSecondsFromHeaders,
  normalizeOptionalText,
  normalizeNumericValue,
  normalizeIgdbNamedCollection,
  normalizeIgdbReferenceIds,
  normalizeIgdbCompanyNames,
  getIgdbRequestTimeoutMs,
  getTheGamesDbRequestTimeoutMs,
  normalizeTheGamesDbUrl,
  foldToAsciiForSearch,
  buildQueryFallbacks,
  escapeQuery,
  getTitleSimilarityScore,
  findTheGamesDbBoxArtCandidates,
  getTheGamesDbRegionPreferenceScoreFromIds,
  getTheGamesDbRegionId,
  getTheGamesDbCountryId,
};

function escapeQuery(query) {
  return String(query ?? '')
    .replace(/[;\r\n\t]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildCoverUrl(imageId) {
  if (!imageId) {
    return null;
  }

  return `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg`;
}

function normalizeIgdbReleaseDateMarker(category, year, month, day) {
  if (!Number.isInteger(year) || year <= 0) {
    return null;
  }

  if (category === 0) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return null;
    }

    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return null;
    }

    return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  if (category === 1) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return null;
    }

    return `${String(year)}-${String(month).padStart(2, '0')}`;
  }

  if (category === 2) {
    return String(year);
  }

  if (category >= 3 && category <= 6) {
    return `${String(year)}-Q${String(category - 2)}`;
  }

  return null;
}

function normalizeIgdbReleaseDatePrecision(category) {
  if (category === 0) {
    return 'day';
  }

  if (category === 1) {
    return 'month';
  }

  if (category === 2) {
    return 'year';
  }

  if (category >= 3 && category <= 6) {
    return 'quarter';
  }

  return 'unknown';
}

export function normalizeIgdbReleaseDates(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  return values
    .map((value) => {
      const category = Number.isInteger(value?.category) ? value.category : null;
      const precision = normalizeIgdbReleaseDatePrecision(category);
      const marker = normalizeIgdbReleaseDateMarker(
        category,
        Number.isInteger(value?.y) ? value.y : null,
        Number.isInteger(value?.m) ? value.m : null,
        Number.isInteger(value?.d) ? value.d : null
      );
      const platformIgdbId =
        Number.isInteger(value?.platform) && value.platform > 0 ? value.platform : null;

      if (platformIgdbId === null) {
        return null;
      }

      if (precision === 'unknown') {
        return {
          platformIgdbId,
          precision,
          marker: null,
        };
      }

      if (marker === null) {
        return null;
      }

      return {
        platformIgdbId,
        precision,
        marker,
      };
    })
    .filter((value) => value !== null)
    .filter((value, index, items) => {
      return (
        items.findIndex(
          (candidate) =>
            candidate.platformIgdbId === value.platformIgdbId &&
            candidate.precision === value.precision &&
            candidate.marker === value.marker
        ) === index
      );
    });
}

export function normalizeIgdbGame(game, options = {}) {
  const igdbGameId = String(game.id ?? '').trim();
  const platformOptions = Array.isArray(game.platforms)
    ? game.platforms
        .map((platform) => {
          const name = typeof platform?.name === 'string' ? platform.name.trim() : '';
          const id = Number.isFinite(platform?.id) ? Math.trunc(platform.id) : null;
          return {
            id: Number.isInteger(id) && id > 0 ? id : null,
            name,
          };
        })
        .filter((platform) => platform.name.length > 0)
        .filter((platform, index, items) => {
          return (
            items.findIndex(
              (candidate) => candidate.id === platform.id && candidate.name === platform.name
            ) === index
          );
        })
    : [];
  const platforms = [...new Set(platformOptions.map((platform) => platform.name))];
  const releaseYear = Number.isFinite(game.first_release_date)
    ? new Date(game.first_release_date * 1000).getUTCFullYear()
    : null;
  const releaseDate = Number.isFinite(game.first_release_date)
    ? new Date(game.first_release_date * 1000).toISOString()
    : null;
  const developers = normalizeIgdbCompanyNames(game, 'developer');
  const publishers = normalizeIgdbCompanyNames(game, 'publisher');
  const collections = normalizeIgdbNamedCollection(game?.collections);
  const collectionIds = normalizeIgdbNestedIds(game?.collections);
  const similarGameIgdbIds = normalizeIgdbReferenceIds(game?.similar_games);
  const franchises = normalizeIgdbNamedCollection(game?.franchises);
  const genres = normalizeIgdbNamedCollection(game?.genres);
  const themes = normalizeIgdbNamedCollection(game?.themes);
  const themeIds = normalizeIgdbNestedIds(game?.themes);
  const keywords = normalizeIgdbNamedCollection(game?.keywords);
  const keywordIds = normalizeIgdbNestedIds(game?.keywords);
  const screenshots = normalizeIgdbScreenshotList(game?.screenshots, {
    limit: 20,
    size: 't_720p',
  });
  const videos = normalizeIgdbVideoList(game?.videos, { limit: 5 });
  const websites = normalizeIgdbWebsites(
    {
      websites: game?.websites,
    },
    {
      websiteTypeNames: options.websiteTypeNames ?? null,
    }
  );
  const steamAppId = deriveSteamAppIdFromWebsites(websites);
  const storyline = normalizeOptionalText(game?.storyline);
  const summary = normalizeOptionalText(game?.summary);
  const releaseDates = normalizeIgdbReleaseDates(game?.release_dates);

  return {
    igdbGameId,
    // Backward-compatibility alias for older clients.
    externalId: igdbGameId,
    title:
      typeof game.name === 'string' && game.name.trim().length > 0
        ? game.name.trim()
        : 'Unknown title',
    coverUrl: buildCoverUrl(game.cover?.image_id ?? null),
    coverSource: game.cover?.image_id ? 'igdb' : 'none',
    storyline,
    summary,
    gameType: normalizeGameTypeValue(game.game_type),
    similarGameIgdbIds,
    collections,
    collectionIds,
    developers,
    publishers,
    franchises,
    genres,
    themes,
    themeIds,
    keywords,
    keywordIds,
    ...(websites.length > 0 ? { websites } : {}),
    steamAppId,
    screenshots,
    videos,
    platforms,
    platformOptions,
    platform: platforms.length === 1 ? platforms[0] : null,
    platformIgdbId: platformOptions.length === 1 ? platformOptions[0].id : null,
    releaseDates,
    releaseDate,
    releaseYear,
  };
}

function toPositiveInteger(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }

  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }

  return null;
}

function normalizeOptionalText(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function normalizeIgdbUnixDatetime(value) {
  if (!Number.isFinite(value)) {
    return null;
  }

  const date = new Date(Math.trunc(value) * 1000);
  const timestamp = date.getTime();
  return Number.isNaN(timestamp) ? null : date.toISOString();
}

function normalizeNumericValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function normalizeIgdbNamedCollection(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  return [
    ...new Set(
      values
        .map((value) => (typeof value?.name === 'string' ? value.name.trim() : ''))
        .filter((value) => value.length > 0)
    ),
  ];
}

function normalizeIgdbReferenceIds(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  return [
    ...new Set(
      values
        .map((value) => normalizeIgdbReferenceId(value))
        .filter((value) => typeof value === 'string' && value.length > 0)
    ),
  ];
}

function normalizeIgdbNestedIds(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  return [
    ...new Set(
      values
        .map((value) => {
          const id = Number(value?.id);
          return Number.isInteger(id) && id > 0 ? id : null;
        })
        .filter((value) => value !== null)
    ),
  ];
}

function normalizeIgdbCompanyNames(game, roleKey) {
  if (!Array.isArray(game?.involved_companies)) {
    return [];
  }

  return [
    ...new Set(
      game.involved_companies
        .filter((company) => company?.[roleKey] === true)
        .map((company) =>
          typeof company?.company?.name === 'string' ? company.company.name.trim() : ''
        )
        .filter((name) => name.length > 0)
    ),
  ];
}

function getTheGamesDbApiKey(env) {
  return typeof env.THEGAMESDB_API_KEY === 'string' && env.THEGAMESDB_API_KEY.trim().length > 0
    ? env.THEGAMESDB_API_KEY.trim()
    : null;
}

function getIgdbRequestTimeoutMs(env) {
  const raw = readPositiveIntegerEnv(
    env,
    'RATE_LIMIT_OUTBOUND_IGDB_METADATA_PROXY_REQUEST_TIMEOUT_MS',
    IGDB_REQUEST_TIMEOUT_DEFAULT_MS
  );

  if (!Number.isInteger(raw) || raw < 1000) {
    return IGDB_REQUEST_TIMEOUT_DEFAULT_MS;
  }

  return Math.min(raw, 120_000);
}

function readPositiveIntegerEnv(env, name, fallback) {
  const raw = Number.parseInt(String(env?.[name] ?? ''), 10);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

function getTheGamesDbRequestTimeoutMs(env) {
  const raw = Number.parseInt(String(env.THEGAMESDB_REQUEST_TIMEOUT_MS ?? ''), 10);

  if (!Number.isInteger(raw) || raw < 1000) {
    return THEGAMESDB_REQUEST_TIMEOUT_DEFAULT_MS;
  }

  return Math.min(raw, 120_000);
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalizeTheGamesDbUrl(filename, baseUrl) {
  if (typeof filename !== 'string' || filename.length === 0) {
    return null;
  }

  if (filename.startsWith('http://') || filename.startsWith('https://')) {
    return filename;
  }

  const normalizedBase = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';

  if (!normalizedBase) {
    return null;
  }

  const normalizedFilename = filename.startsWith('/') ? filename : `/${filename}`;
  return `${normalizedBase}${normalizedFilename}`;
}

function normalizeTitleForMatch(title) {
  return foldToAsciiForSearch(String(title ?? ''))
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTheGamesDbGameTitle(game) {
  return game?.game_title ?? game?.name ?? game?.title ?? '';
}

function getTheGamesDbGameId(game) {
  return String(game?.id ?? '').trim();
}

function normalizePlatformForMatch(platform) {
  return foldToAsciiForSearch(String(platform ?? ''))
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function foldToAsciiForSearch(value) {
  const normalized = String(value ?? '').trim();

  if (normalized.length === 0) {
    return '';
  }

  try {
    return normalized.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  } catch {
    return normalized;
  }
}

function buildQueryFallbacks(query) {
  const primary = String(query ?? '').trim();
  const folded = foldToAsciiForSearch(primary);
  const unique = [];

  [primary, folded].forEach((candidate) => {
    if (!candidate || unique.includes(candidate)) {
      return;
    }

    unique.push(candidate);
  });

  return unique;
}

function getTheGamesDbPlatformText(game) {
  const candidates = [
    game?.platform,
    game?.platform_name,
    game?.platformName,
    game?.system,
    game?.system_name,
  ];

  return candidates
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .join(' ');
}

function levenshteinDistance(left, right) {
  const leftLength = left.length;
  const rightLength = right.length;

  if (leftLength === 0) {
    return rightLength;
  }

  if (rightLength === 0) {
    return leftLength;
  }

  const matrix = Array.from({ length: leftLength + 1 }, () => Array(rightLength + 1).fill(0));

  for (let i = 0; i <= leftLength; i += 1) {
    matrix[i][0] = i;
  }

  for (let j = 0; j <= rightLength; j += 1) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= leftLength; i += 1) {
    for (let j = 1; j <= rightLength; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;

      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }

  return matrix[leftLength][rightLength];
}

function getTitleSimilarityScore(expectedTitle, candidateTitle) {
  const expected = normalizeTitleForMatch(expectedTitle);
  const candidate = normalizeTitleForMatch(candidateTitle);

  if (!expected || !candidate) {
    return -1;
  }

  let score = 0;

  if (expected === candidate) {
    score += 100;
  }

  if (expected.includes(candidate) || candidate.includes(expected)) {
    score += 25;
  }

  const expectedTokens = expected.split(' ').filter(Boolean);
  const candidateTokens = candidate.split(' ').filter(Boolean);
  const expectedTokenSet = new Set(expectedTokens);
  const candidateTokenSet = new Set(candidateTokens);
  const intersectionCount = [...expectedTokenSet].filter((token) =>
    candidateTokenSet.has(token)
  ).length;
  const unionCount = new Set([...expectedTokenSet, ...candidateTokenSet]).size;

  if (unionCount > 0) {
    score += (intersectionCount / unionCount) * 40;
  }

  const distance = levenshteinDistance(expected, candidate);
  const maxLength = Math.max(expected.length, candidate.length);

  if (maxLength > 0) {
    score += (1 - distance / maxLength) * 30;
  }

  return score;
}

function findTheGamesDbBoxArtCandidates(payload, expectedTitle, preferredPlatform = null) {
  const root = payload?.data;
  const includeRoot = payload?.include;
  const normalizedPreferredPlatform = normalizePlatformForMatch(preferredPlatform);
  const normalizedExpectedTitle = normalizeTitleForMatch(expectedTitle);

  const games = Array.isArray(root?.games) ? root.games : [];

  if (games.length === 0) {
    return [];
  }

  const rankedGames = games
    .map((game) => {
      const gameTitle = getTheGamesDbGameTitle(game);
      const normalizedTitle = normalizeTitleForMatch(gameTitle);
      const regionId = getTheGamesDbRegionId(game);
      const countryId = getTheGamesDbCountryId(game);
      const regionPreferenceScore = getTheGamesDbRegionPreferenceScoreFromIds({
        regionId,
        countryId,
      });

      return {
        gameId: getTheGamesDbGameId(game),
        score: getTitleSimilarityScore(expectedTitle, gameTitle),
        normalizedTitle,
        regionPreferenceScore,
        countryId,
        regionId,
        platformText: getTheGamesDbPlatformText(game),
      };
    })
    .filter((entry) => entry.gameId.length > 0 && Number.isFinite(entry.score))
    .sort((left, right) => {
      const byScore = right.score - left.score;

      if (byScore !== 0) {
        return byScore;
      }

      const sameNormalizedTitle =
        left.normalizedTitle.length > 0 && left.normalizedTitle === right.normalizedTitle;
      const matchesExpected =
        left.normalizedTitle.length > 0 && left.normalizedTitle === normalizedExpectedTitle;

      if (sameNormalizedTitle && matchesExpected) {
        const byRegionPreference = right.regionPreferenceScore - left.regionPreferenceScore;

        if (byRegionPreference !== 0) {
          return byRegionPreference;
        }
      }

      return 0;
    });

  if (rankedGames.length === 0) {
    return [];
  }

  const boxartRoot = includeRoot?.boxart;
  const baseUrl =
    boxartRoot?.base_url?.large ||
    boxartRoot?.base_url?.medium ||
    boxartRoot?.base_url?.original ||
    null;

  if (!baseUrl) {
    return [];
  }

  const dataByGame = boxartRoot?.data ?? {};
  const scoredByUrl = new Map();

  rankedGames.forEach((gameEntry, gameIndex) => {
    const candidates = Array.isArray(dataByGame[gameEntry.gameId])
      ? dataByGame[gameEntry.gameId]
      : [];

    candidates.forEach((candidate) => {
      const imageType = typeof candidate?.type === 'string' ? candidate.type.toLowerCase() : '';
      const imageSide = typeof candidate?.side === 'string' ? candidate.side.toLowerCase() : '';
      const filename = candidate?.filename ?? candidate?.thumb ?? null;
      const url = normalizeTheGamesDbUrl(filename, baseUrl);

      if (!url || !imageType.includes('boxart')) {
        return;
      }

      // Keep title similarity as the dominant ranking signal.
      // Region/platform/image-side preferences are secondary tie-breakers.
      const titleRankScore = Math.max(0, rankedGames.length - gameIndex);
      const majorScore = gameEntry.score * 100000 + titleRankScore * 1000;
      let minorScore = 0;

      if (imageSide === 'front') {
        minorScore += 10;
      }

      minorScore += getTheGamesDbRegionPreferenceScore(candidate, gameEntry);

      if (normalizedPreferredPlatform.length > 0) {
        const normalizedGamePlatform = normalizePlatformForMatch(gameEntry.platformText);

        if (normalizedGamePlatform.includes(normalizedPreferredPlatform)) {
          minorScore += 20;
        }
      }

      const score = majorScore + minorScore;

      const existingScore = scoredByUrl.get(url);

      if (typeof existingScore !== 'number' || score > existingScore) {
        scoredByUrl.set(url, score);
      }
    });
  });

  return [...scoredByUrl.entries()]
    .sort((left, right) => right[1] - left[1])
    .map((entry) => entry[0])
    .slice(0, MAX_BOX_ART_RESULTS);
}

function getTheGamesDbRegionPreferenceScore(candidate, gameEntry) {
  void candidate;
  return getTheGamesDbRegionPreferenceScoreFromIds(gameEntry);
}

function getTheGamesDbRegionPreferenceScoreFromIds(gameEntry) {
  const regionId =
    Number.isInteger(gameEntry?.regionId) && gameEntry.regionId > 0 ? gameEntry.regionId : null;
  const countryId =
    Number.isInteger(gameEntry?.countryId) && gameEntry.countryId >= 0 ? gameEntry.countryId : null;

  if (countryId !== null && THE_GAMES_DB_PREFERRED_COUNTRY_IDS.has(countryId)) {
    return 40;
  }

  if (countryId === THE_GAMES_DB_SECONDARY_COUNTRY_ID) {
    return 30;
  }

  if (regionId !== null && THE_GAMES_DB_PREFERRED_REGION_IDS.has(regionId)) {
    return 20;
  }

  if (regionId !== null && THE_GAMES_DB_SECONDARY_REGION_IDS.has(regionId)) {
    return 10;
  }

  return 0;
}

function getTheGamesDbRegionId(game) {
  const value = Number.parseInt(String(game?.region_id ?? ''), 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function getTheGamesDbCountryId(game) {
  const value = Number.parseInt(String(game?.country_id ?? ''), 10);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

async function fetchTheGamesDbBoxArtPayload(title, theGamesDbPlatformId, env, fetchImpl) {
  const apiKey = getTheGamesDbApiKey(env);
  const timeoutMs = getTheGamesDbRequestTimeoutMs(env);
  const normalizedPlatformId =
    Number.isInteger(theGamesDbPlatformId) && theGamesDbPlatformId > 0
      ? theGamesDbPlatformId
      : null;

  if (!apiKey) {
    console.warn('[thegamesdb] missing_api_key');
    return null;
  }

  const searchUrl = new URL('https://api.thegamesdb.net/v1.1/Games/ByGameName');
  searchUrl.searchParams.set('apikey', apiKey);
  searchUrl.searchParams.set('name', title);
  searchUrl.searchParams.set('include', 'boxart');

  if (normalizedPlatformId !== null) {
    searchUrl.searchParams.set('filter[platform]', String(normalizedPlatformId));
  }

  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      searchUrl.toString(),
      { method: 'GET' },
      timeoutMs
    );

    if (!response.ok) {
      let payloadSnippet = '';

      try {
        payloadSnippet = await response.text();
      } catch {
        payloadSnippet = '';
      }

      console.warn('[thegamesdb] request_failed', {
        status: response.status,
        title,
        hasPlatformFilter: normalizedPlatformId !== null,
        payload: payloadSnippet,
      });
      return null;
    }

    try {
      return await response.json();
    } catch {
      console.warn('[thegamesdb] invalid_json', {
        title,
        hasPlatformFilter: normalizedPlatformId !== null,
      });
      return null;
    }
  } catch (error) {
    console.warn('[thegamesdb] request_exception', {
      title,
      hasPlatformFilter: normalizedPlatformId !== null,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function searchTheGamesDbBoxArtCandidates(title, platform, platformIgdbId, env, fetchImpl) {
  const normalizedPlatform = typeof platform === 'string' ? platform.trim() : '';
  const normalizedPlatformIgdbId =
    Number.isInteger(platformIgdbId) && platformIgdbId > 0 ? platformIgdbId : null;
  const mappedPlatformId =
    normalizedPlatformIgdbId !== null
      ? resolveTheGamesDbPlatformId(normalizedPlatformIgdbId)
      : null;

  if (normalizedPlatformIgdbId !== null && mappedPlatformId === null) {
    console.warn('[thegamesdb] missing_platform_mapping', {
      igdbPlatformId: normalizedPlatformIgdbId,
      platform: normalizedPlatform || null,
    });
  }

  const queryCandidates = buildQueryFallbacks(title);

  for (const queryCandidate of queryCandidates) {
    const payload = await fetchTheGamesDbBoxArtPayload(
      queryCandidate,
      mappedPlatformId,
      env,
      fetchImpl
    );
    let candidates = payload
      ? findTheGamesDbBoxArtCandidates(payload, title, normalizedPlatform)
      : [];

    if (candidates.length === 0 && mappedPlatformId !== null) {
      const fallbackPayload = await fetchTheGamesDbBoxArtPayload(
        queryCandidate,
        null,
        env,
        fetchImpl
      );
      candidates = fallbackPayload
        ? findTheGamesDbBoxArtCandidates(fallbackPayload, title, null)
        : [];
    }

    if (candidates.length > 0) {
      return candidates;
    }
  }

  return [];
}

async function fetchAppToken(env, fetchImpl, nowMs) {
  if (tokenCache.accessToken && tokenCache.expiresAt - TOKEN_EXPIRY_BUFFER_MS > nowMs) {
    return tokenCache.accessToken;
  }

  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
    throw new Error('Missing Twitch credentials');
  }

  const tokenUrl = new URL('https://id.twitch.tv/oauth2/token');
  tokenUrl.searchParams.set('client_id', env.TWITCH_CLIENT_ID);
  tokenUrl.searchParams.set('client_secret', env.TWITCH_CLIENT_SECRET);
  tokenUrl.searchParams.set('grant_type', 'client_credentials');

  const response = await fetchImpl(tokenUrl.toString(), { method: 'POST' });

  if (!response.ok) {
    throw new Error('Failed to acquire Twitch token');
  }

  const data = await response.json();

  if (!data.access_token || !data.expires_in) {
    throw new Error('Invalid Twitch token response');
  }

  tokenCache.accessToken = data.access_token;
  tokenCache.expiresAt = nowMs + Number(data.expires_in) * 1000;

  return tokenCache.accessToken;
}

async function listIgdbPlatforms(env, token, fetchImpl, nowMs) {
  const timeoutMs = getIgdbRequestTimeoutMs(env);
  if (Array.isArray(igdbPlatformCache.items) && igdbPlatformCache.expiresAt > nowMs) {
    return igdbPlatformCache.items;
  }

  const platformIds = getMappedIgdbPlatformIds();

  if (platformIds.length === 0) {
    igdbPlatformCache.items = [];
    igdbPlatformCache.expiresAt = nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
    return [];
  }

  const body = [
    `where id = (${platformIds.join(',')});`,
    'fields id,name;',
    `limit ${platformIds.length};`,
  ].join(' ');

  const lease = await getIgdbOutboundLimiter(env).acquire({ scopeKey: 'platforms' });
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      'https://api.igdb.com/v4/platforms',
      {
        method: 'POST',
        headers: {
          'Client-ID': env.TWITCH_CLIENT_ID,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body,
      },
      timeoutMs
    );
  } finally {
    lease.release();
  }

  if (response.status === 429) {
    throw new UpstreamRateLimitError(resolveRetryAfterSecondsFromHeaders(response.headers, nowMs));
  }

  if (!response.ok) {
    throw new Error('IGDB platform request failed');
  }

  const payload = await response.json();

  if (!Array.isArray(payload)) {
    igdbPlatformCache.items = [];
    igdbPlatformCache.expiresAt = nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
    return [];
  }

  const items = payload
    .map((item) => ({
      id: Number.isInteger(item?.id) && item.id > 0 ? item.id : null,
      name: typeof item?.name === 'string' ? item.name.trim() : '',
    }))
    .filter((item) => item.id !== null && item.name.length > 0)
    .filter((item, index, all) => all.findIndex((candidate) => candidate.id === item.id) === index)
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));

  igdbPlatformCache.items = items;
  igdbPlatformCache.expiresAt = nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
  return items;
}

async function listIgdbWebsiteTypes(env, token, fetchImpl, nowMs) {
  if (websiteTypeCache.items instanceof Map && websiteTypeCache.expiresAt > nowMs) {
    return websiteTypeCache.items;
  }

  const items = await fetchIgdbNameMap(
    {
      env,
      token,
      fetchImpl,
      nowMs,
      url: 'https://api.igdb.com/v4/website_types',
      body: 'fields id,type; limit 500;',
      valueKey: 'type',
    },
    websiteTypeCache
  );
  return items;
}

async function fetchIgdbNameMap(params, cache) {
  const timeoutMs = getIgdbRequestTimeoutMs(params.env);

  try {
    const response = await fetchWithTimeout(
      params.fetchImpl,
      params.url,
      {
        method: 'POST',
        headers: {
          'Client-ID': params.env.TWITCH_CLIENT_ID,
          Authorization: `Bearer ${params.token}`,
          'Content-Type': 'text/plain',
        },
        body: params.body,
      },
      timeoutMs
    );

    if (response.status === 429) {
      throw new UpstreamRateLimitError(
        resolveRetryAfterSecondsFromHeaders(response.headers, params.nowMs)
      );
    }

    if (!response.ok) {
      cache.items = new Map();
      cache.expiresAt = params.nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
      return cache.items;
    }

    const payload = await response.json();
    const items = new Map();

    if (Array.isArray(payload)) {
      for (const item of payload) {
        const id = toPositiveInteger(item?.id);
        const value =
          typeof item?.[params.valueKey] === 'string' ? item[params.valueKey].trim() : '';
        if (id !== null && value.length > 0) {
          items.set(id, value);
        }
      }
    }

    cache.items = items;
    cache.expiresAt = params.nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
    return items;
  } catch (error) {
    if (error instanceof UpstreamRateLimitError) {
      throw error;
    }

    cache.items = new Map();
    cache.expiresAt = params.nowMs + IGDB_REFERENCE_DATA_CACHE_TTL_MS;
    return cache.items;
  }
}

async function searchIgdb(query, platformIgdbId, env, token, fetchImpl, nowMs) {
  const timeoutMs = getIgdbRequestTimeoutMs(env);
  const websiteTypeNames = await listIgdbWebsiteTypes(env, token, fetchImpl, nowMs);
  const normalizedPlatformIgdbId =
    Number.isInteger(platformIgdbId) && platformIgdbId > 0 ? platformIgdbId : null;
  const queryVariants = [
    {
      fields:
        'id,name,storyline,summary,first_release_date,release_dates.category,release_dates.date,release_dates.platform,release_dates.y,release_dates.m,release_dates.d,cover.image_id,platforms.id,platforms.name,total_rating_count,game_type.type,parent_game,similar_games,collections.id,collections.name,franchises.name,genres.name,themes.id,themes.name,keywords.id,keywords.name,websites.type,websites.category,websites.url,websites.trusted,screenshots.id,screenshots.image_id,screenshots.url,screenshots.width,screenshots.height,videos.id,videos.name,videos.video_id,involved_companies.developer,involved_companies.publisher,involved_companies.company.name',
      sort: null,
    },
    {
      fields:
        'id,name,storyline,summary,first_release_date,release_dates.category,release_dates.date,release_dates.platform,release_dates.y,release_dates.m,release_dates.d,cover.image_id,platforms.id,platforms.name,rating_count,game_type.type,parent_game,similar_games,collections.id,collections.name,franchises.name,genres.name,themes.id,themes.name,keywords.id,keywords.name,websites.type,websites.category,websites.url,websites.trusted,screenshots.id,screenshots.image_id,screenshots.url,screenshots.width,screenshots.height,videos.id,videos.name,videos.video_id,involved_companies.developer,involved_companies.publisher,involved_companies.company.name',
      sort: null,
    },
    {
      fields:
        'id,name,storyline,summary,first_release_date,release_dates.category,release_dates.date,release_dates.platform,release_dates.y,release_dates.m,release_dates.d,cover.image_id,platforms.id,platforms.name,game_type.type,parent_game,similar_games,collections.id,collections.name,franchises.name,genres.name,themes.id,themes.name,keywords.id,keywords.name,websites.type,websites.category,websites.url,websites.trusted,screenshots.id,screenshots.image_id,screenshots.url,screenshots.width,screenshots.height,videos.id,videos.name,videos.video_id,involved_companies.developer,involved_companies.publisher,involved_companies.company.name',
      sort: null,
    },
  ];
  const requestHeaders = {
    'Client-ID': env.TWITCH_CLIENT_ID,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'text/plain',
  };
  const queryCandidates = buildQueryFallbacks(query);
  const mergedResults = [];
  const mergedResultIds = new Set();
  let hadSuccessfulPayload = false;
  const platformConstraints =
    normalizedPlatformIgdbId !== null ? [normalizedPlatformIgdbId, null] : [null];

  if (igdbSearchVariantCache.disabledVariants.size >= queryVariants.length) {
    igdbSearchVariantCache.disabledVariants.clear();
    igdbSearchVariantCache.preferredVariantIndex = 0;
  }

  const variantIndexes = queryVariants
    .map((_, index) => index)
    .filter((index) => !igdbSearchVariantCache.disabledVariants.has(index));
  const preferredIndexPosition = variantIndexes.indexOf(
    igdbSearchVariantCache.preferredVariantIndex
  );

  if (preferredIndexPosition > 0) {
    variantIndexes.splice(preferredIndexPosition, 1);
    variantIndexes.unshift(igdbSearchVariantCache.preferredVariantIndex);
  }

  for (
    let platformConstraintAttempt = 0;
    platformConstraintAttempt < platformConstraints.length;
    platformConstraintAttempt += 1
  ) {
    const platformConstraint = platformConstraints[platformConstraintAttempt];

    for (let queryAttempt = 0; queryAttempt < queryCandidates.length; queryAttempt += 1) {
      const queryCandidate = queryCandidates[queryAttempt];

      for (let attempt = 0; attempt < variantIndexes.length; attempt += 1) {
        const variantIndex = variantIndexes[attempt];
        const variant = queryVariants[variantIndex];
        const bodyParts = [`search "${escapeQuery(queryCandidate)}";`, `fields ${variant.fields};`];

        if (platformConstraint !== null) {
          bodyParts.push(`where platforms = (${platformConstraint});`);
        }

        if (variant.sort) {
          bodyParts.push(`sort ${variant.sort};`);
        }

        bodyParts.push('limit 25;');

        const body = bodyParts.join(' ');
        const lease = await getIgdbOutboundLimiter(env).acquire({ scopeKey: 'games_search' });
        let response;
        try {
          response = await fetchWithTimeout(
            fetchImpl,
            'https://api.igdb.com/v4/games',
            {
              method: 'POST',
              headers: requestHeaders,
              body,
            },
            timeoutMs
          );
        } finally {
          lease.release();
        }

        if (response.status === 429) {
          throw new UpstreamRateLimitError(
            resolveRetryAfterSecondsFromHeaders(response.headers, nowMs)
          );
        }

        if (!response.ok) {
          let payloadSnippet = '';

          try {
            payloadSnippet = await response.text();
          } catch {
            payloadSnippet = '';
          }

          console.warn('[igdb] search_variant_failed', {
            attempt: attempt + 1,
            queryAttempt: queryAttempt + 1,
            platformConstraintAttempt: platformConstraintAttempt + 1,
            platformConstraint,
            variantIndex: variantIndex + 1,
            status: response.status,
            payload: payloadSnippet,
            sort: variant.sort,
          });

          if (response.status === 400 && payloadSnippet.toLowerCase().includes('invalid field')) {
            igdbSearchVariantCache.disabledVariants.add(variantIndex);
          }

          continue;
        }

        let data;

        try {
          data = await response.json();
        } catch {
          console.warn('[igdb] search_variant_invalid_json', {
            attempt: attempt + 1,
            queryAttempt: queryAttempt + 1,
            platformConstraintAttempt: platformConstraintAttempt + 1,
            platformConstraint,
            variantIndex: variantIndex + 1,
          });
          continue;
        }

        if (!Array.isArray(data)) {
          console.warn('[igdb] search_variant_invalid_payload', {
            attempt: attempt + 1,
            queryAttempt: queryAttempt + 1,
            platformConstraintAttempt: platformConstraintAttempt + 1,
            platformConstraint,
            variantIndex: variantIndex + 1,
          });
          continue;
        }

        hadSuccessfulPayload = true;
        igdbSearchVariantCache.preferredVariantIndex = variantIndex;
        const normalizedResults = sortIgdbSearchResults(data).map((entry) =>
          normalizeIgdbGame(entry, {
            websiteTypeNames,
          })
        );

        normalizedResults.forEach((result) => {
          const resultId = String(result?.igdbGameId ?? result?.externalId ?? '').trim();

          if (!resultId || mergedResultIds.has(resultId)) {
            return;
          }

          mergedResultIds.add(resultId);
          mergedResults.push(result);
        });

        break;
      }
    }

    if (mergedResults.length > 0) {
      break;
    }
  }

  if (!hadSuccessfulPayload) {
    throw new Error('IGDB request failed');
  }

  if (!shouldRunNameMatchFallback(query, mergedResults)) {
    return mergedResults;
  }

  const fallbackVariant =
    queryVariants[igdbSearchVariantCache.preferredVariantIndex] ?? queryVariants[0];

  try {
    return await searchIgdbByNameMatch(query, fallbackVariant.fields, {
      env,
      token,
      fetchImpl,
      nowMs,
      websiteTypeNames,
      platformIgdbId: normalizedPlatformIgdbId,
    });
  } catch (error) {
    // The route turns a rate limit into a 429 and starts the cooldown: the game may exist, so
    // "try again" is more honest than an empty list.
    if (error instanceof UpstreamRateLimitError) {
      throw error;
    }

    console.warn('[igdb] search_name_match_failed', {
      message: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

/**
 * IGDB's `~` name match compares text as-is, so "pokemon" never matches "Pokémon". Words that
 * game names spell with accents but people usually type without them, as typed (lowercase) →
 * as named. The name match also tries the query with these words swapped in, alongside the
 * query as typed, so an entry only ever adds matches. Picked from the accented words in
 * library and cached IGDB titles (2026-12-06): Pokémon alone is in 100+ titles.
 */
const IGDB_NAME_MATCH_ACCENTED_SPELLINGS = new Map([
  ['pokemon', 'pokémon'],
  ['pokepark', 'poképark'],
  ['pokken', 'pokkén'],
  ['pinata', 'piñata'],
  ['okami', 'ōkami'],
  ['okamiden', 'ōkamiden'],
  ['ragnarok', 'ragnarök'],
  ['cafe', 'café'],
  ['brutal', 'brütal'],
  ['einhander', 'einhänder'],
  ['chateau', 'château'],
  ['seance', 'séance'],
  ['schrodinger', 'schrödinger'],
  ['marchen', 'märchen'],
]);

/** The query with known unaccented words swapped for their accented spelling, or null. */
function restoreKnownAccents(query) {
  const restored = String(query ?? '').replace(
    /[\p{L}\p{N}]+/gu,
    (word) => IGDB_NAME_MATCH_ACCENTED_SPELLINGS.get(word.toLowerCase()) ?? word
  );
  return restored === query ? null : restored;
}

const IGDB_NAME_MATCH_MIN_QUERY_LENGTH = 3;
const IGDB_NAME_MATCH_FETCH_LIMIT = 50;
const IGDB_NAME_MATCH_RESULT_LIMIT = 25;

/**
 * IGDB's `search` reads a separate full-text index that is missing some games entirely (e.g.
 * "Pokémon Super Mystery Dungeon" returns nothing even though the game exists). Only an empty
 * search tries a name match: typos, abbreviations and numbering differences ("ff7", "vii")
 * still return something and should not cost a second request.
 */
function shouldRunNameMatchFallback(query, results) {
  return (
    results.length === 0 && normalizeTitleForMatch(query).length >= IGDB_NAME_MATCH_MIN_QUERY_LENGTH
  );
}

/**
 * Games whose name or alternative name contains the query, read from the game records rather
 * than the search index. Games on the selected platform first (unfiltered, like the search's
 * own fallback when the platform has no match), then closest titles.
 */
async function searchIgdbByNameMatch(query, fields, context) {
  const spellings = [query];
  const accented = restoreKnownAccents(query);

  if (accented !== null) {
    spellings.push(accented);
  }

  const conditions = spellings.flatMap((spelling) => {
    const escaped = escapeQuery(spelling);
    return [`name ~ *"${escaped}"*`, `alternative_names.name ~ *"${escaped}"*`];
  });

  const data = await postIgdbQuery(
    'games',
    [
      `fields ${fields};`,
      `where ${conditions.join(' | ')};`,
      `limit ${String(IGDB_NAME_MATCH_FETCH_LIMIT)};`,
    ].join(' '),
    'games_search',
    context.env,
    context.token,
    context.fetchImpl,
    context.nowMs
  );

  const isOnSelectedPlatform = (result) =>
    context.platformIgdbId !== null &&
    Array.isArray(result?.platformOptions) &&
    result.platformOptions.some((platform) => platform.id === context.platformIgdbId);

  return sortIgdbSearchResults(data)
    .map((entry) => normalizeIgdbGame(entry, { websiteTypeNames: context.websiteTypeNames }))
    .map((result, index) => ({
      result,
      index,
      onPlatform: isOnSelectedPlatform(result) ? 1 : 0,
      score: getTitleSimilarityScore(query, result?.title),
    }))
    .sort(
      (left, right) =>
        right.onPlatform - left.onPlatform || right.score - left.score || left.index - right.index
    )
    .slice(0, IGDB_NAME_MATCH_RESULT_LIMIT)
    .map((entry) => entry.result);
}

async function fetchIgdbById(gameId, env, token, fetchImpl, nowMs) {
  const timeoutMs = getIgdbRequestTimeoutMs(env);
  const websiteTypeNames = await listIgdbWebsiteTypes(env, token, fetchImpl, nowMs);
  const body = [
    `where id = ${gameId};`,
    'fields id,name,storyline,summary,first_release_date,release_dates.category,release_dates.date,release_dates.platform,release_dates.y,release_dates.m,release_dates.d,cover.image_id,platforms.id,platforms.name,game_type.type,similar_games,collections.id,collections.name,franchises.name,genres.name,themes.id,themes.name,keywords.id,keywords.name,websites.type,websites.category,websites.url,websites.trusted,screenshots.id,screenshots.image_id,screenshots.url,screenshots.width,screenshots.height,videos.id,videos.name,videos.video_id,involved_companies.developer,involved_companies.publisher,involved_companies.company.name;',
    'limit 1;',
  ].join(' ');

  const lease = await getIgdbOutboundLimiter(env).acquire({ scopeKey: 'game_by_id' });
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      'https://api.igdb.com/v4/games',
      {
        method: 'POST',
        headers: {
          'Client-ID': env.TWITCH_CLIENT_ID,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body,
      },
      timeoutMs
    );
  } finally {
    lease.release();
  }

  if (response.status === 429) {
    throw new UpstreamRateLimitError(resolveRetryAfterSecondsFromHeaders(response.headers, nowMs));
  }

  if (!response.ok) {
    throw new Error('IGDB request failed');
  }

  const data = await response.json();

  if (!Array.isArray(data) || data.length === 0) {
    return null;
  }

  return normalizeIgdbGame(data[0], {
    websiteTypeNames,
  });
}

// IGDB caps one query at 500 rows; no series comes close.
const IGDB_SERIES_GAME_LIMIT = 500;

async function postIgdbQuery(endpoint, body, scopeKey, env, token, fetchImpl, nowMs) {
  const lease = await getIgdbOutboundLimiter(env).acquire({ scopeKey });
  let response;
  try {
    response = await fetchWithTimeout(
      fetchImpl,
      `https://api.igdb.com/v4/${endpoint}`,
      {
        method: 'POST',
        headers: {
          'Client-ID': env.TWITCH_CLIENT_ID,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/plain',
        },
        body,
      },
      getIgdbRequestTimeoutMs(env)
    );
  } finally {
    lease.release();
  }

  if (response.status === 429) {
    throw new UpstreamRateLimitError(resolveRetryAfterSecondsFromHeaders(response.headers, nowMs));
  }

  if (!response.ok) {
    throw new Error('IGDB request failed');
  }

  const data = await response.json();
  return Array.isArray(data) ? data : [];
}

/**
 * One game of a series, with what the timeline needs to show games outside the library and to
 * hide remakes, remasters, editions and other variants by type, and cancelled games by status.
 */
export function normalizeIgdbSeriesGame(game) {
  const igdbGameId = normalizeIgdbReferenceId(game?.id);
  const title = typeof game?.name === 'string' ? game.name.trim() : '';

  if (!igdbGameId || title.length === 0) {
    return null;
  }

  const releaseDate = normalizeSeriesReleaseDate(game.first_release_date);

  return {
    igdbGameId,
    title,
    coverUrl: buildCoverUrl(game.cover?.image_id ?? null),
    releaseDate,
    releaseYear: releaseDate ? new Date(releaseDate).getUTCFullYear() : null,
    gameType: normalizeGameTypeValue(game.game_type),
    parentGameIgdbId: normalizeIgdbReferenceId(game.parent_game),
    versionParentIgdbId: normalizeIgdbReferenceId(game.version_parent),
    platforms: normalizeSeriesGamePlatforms(game.platforms),
    releaseStatus: normalizeSeriesReleaseStatus(game.game_status),
  };
}

/**
 * IGDB's release status ("Cancelled", "Rumored", "Delisted", ...) as cancelled, rumored, delisted;
 * null when IGDB sets none, as for most released and upcoming games.
 */
function normalizeSeriesReleaseStatus(gameStatus) {
  const label =
    typeof gameStatus === 'string'
      ? gameStatus
      : typeof gameStatus?.status === 'string'
        ? gameStatus.status
        : '';
  const normalized = label
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
  return normalized.length > 0 ? normalized : null;
}

function normalizeSeriesGamePlatforms(platforms) {
  if (!Array.isArray(platforms)) {
    return [];
  }

  const seen = new Set();
  const normalized = [];
  for (const platform of platforms) {
    const name = typeof platform?.name === 'string' ? platform.name.trim() : '';
    const id = Number.isInteger(platform?.id) && platform.id > 0 ? platform.id : null;
    const key = `${String(id)}:${name}`;
    if (name.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push({ id, name });
  }
  return normalized;
}

// A timestamp outside the Date range makes toISOString() throw: drop that one date instead of
// failing the whole series.
function normalizeSeriesReleaseDate(unixSeconds) {
  if (!Number.isFinite(unixSeconds)) {
    return null;
  }

  const date = new Date(unixSeconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function normalizeIgdbSeries(collection, games) {
  const igdbCollectionId = Number(collection?.id);
  const name = typeof collection?.name === 'string' ? collection.name.trim() : '';

  if (!Number.isInteger(igdbCollectionId) || igdbCollectionId <= 0 || name.length === 0) {
    return null;
  }

  const seen = new Set();
  const normalizedGames = [];
  for (const game of Array.isArray(games) ? games : []) {
    const normalized = normalizeIgdbSeriesGame(game);
    if (normalized && !seen.has(normalized.igdbGameId)) {
      seen.add(normalized.igdbGameId);
      normalizedGames.push(normalized);
    }
  }

  // Release order, undated (usually unannounced) games last, then by id for a stable order.
  normalizedGames.sort((left, right) => {
    if (left.releaseDate !== right.releaseDate) {
      if (left.releaseDate === null) {
        return 1;
      }
      if (right.releaseDate === null) {
        return -1;
      }
      return left.releaseDate < right.releaseDate ? -1 : 1;
    }
    return Number(left.igdbGameId) - Number(right.igdbGameId);
  });

  return { igdbCollectionId, name, games: normalizedGames };
}

// IGDB matches by substring with no relevance order, so fetch a wide set and rank it here.
const IGDB_SERIES_SEARCH_FETCH_LIMIT = 200;
const IGDB_SERIES_SEARCH_LIMIT = 30;
// One lookup covers the series of a whole library; IGDB caps a query at 500 rows.
const IGDB_SERIES_LOOKUP_LIMIT = 500;

function normalizeSeriesLookupIds(url) {
  const raw = url.searchParams.get('ids');
  if (raw === null) {
    return null;
  }

  const ids = raw
    .split(',')
    .map((value) => value.trim())
    .filter((value) => /^\d+$/.test(value))
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isSafeInteger(value) && value > 0);
  return [...new Set(ids)].slice(0, IGDB_SERIES_LOOKUP_LIMIT);
}

/** A series without its games, for search results and name lookups. */
export function normalizeIgdbSeriesSummary(collection) {
  const igdbCollectionId = Number(collection?.id);
  const name = typeof collection?.name === 'string' ? collection.name.trim() : '';

  if (!Number.isInteger(igdbCollectionId) || igdbCollectionId <= 0 || name.length === 0) {
    return null;
  }

  return {
    igdbCollectionId,
    name,
    gameCount: Array.isArray(collection.games) ? collection.games.length : 0,
  };
}

async function listIgdbSeries({ query, ids }, env, token, fetchImpl, nowMs) {
  const where =
    ids !== null
      ? `where id = (${ids.join(',')}); limit ${String(ids.length)};`
      : `where name ~ *"${escapeQuery(query)}"*; limit ${String(IGDB_SERIES_SEARCH_FETCH_LIMIT)};`;
  const collections = await postIgdbQuery(
    'collections',
    `fields id,name,games; ${where}`,
    'series_list',
    env,
    token,
    fetchImpl,
    nowMs
  );

  const summaries = collections
    .map((collection) => normalizeIgdbSeriesSummary(collection))
    .filter((summary) => summary !== null);
  return ids !== null ? summaries : rankSeriesSearchResults(summaries, query);
}

/**
 * Exact name first, then names with a word starting with the query (including the first word),
 * then any other match; bigger series first within each, then by name. So "mario" finds
 * "Super Mario" ahead of dozens of small "Mario ..." series.
 */
export function rankSeriesSearchResults(summaries, query) {
  const needle = String(query ?? '')
    .trim()
    .toLowerCase();
  const escapedNeedle = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordStart = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapedNeedle}`, 'u');
  const rank = (name) => {
    const lower = name.toLowerCase();
    if (lower === needle) {
      return 0;
    }
    if (wordStart.test(lower)) {
      return 1;
    }
    return 2;
  };

  return summaries
    .map((summary) => ({ summary, rank: rank(summary.name) }))
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        right.summary.gameCount - left.summary.gameCount ||
        left.summary.name.localeCompare(right.summary.name)
    )
    .slice(0, IGDB_SERIES_SEARCH_LIMIT)
    .map((entry) => entry.summary);
}

async function fetchIgdbSeriesById(seriesId, env, token, fetchImpl, nowMs) {
  const collections = await postIgdbQuery(
    'collections',
    `fields id,name; where id = ${seriesId}; limit 1;`,
    'series_by_id',
    env,
    token,
    fetchImpl,
    nowMs
  );

  if (collections.length === 0) {
    return null;
  }

  const games = await postIgdbQuery(
    'games',
    [
      'fields id,name,first_release_date,cover.image_id,game_type.type,game_status.status,parent_game,version_parent,platforms.id,platforms.name;',
      `where collections = (${seriesId});`,
      'sort first_release_date asc;',
      `limit ${String(IGDB_SERIES_GAME_LIMIT)};`,
    ].join(' '),
    'series_by_id',
    env,
    token,
    fetchImpl,
    nowMs
  );

  return normalizeIgdbSeries(collections[0], games);
}

export async function handleRequest(request, env, fetchImpl = fetch, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('handleRequest options must be an object');
  }

  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const url = new URL(request.url);

  const gameId = normalizeGameIdFromPath(url.pathname);
  const isGameSearchPath = url.pathname === '/v1/games/search';
  const isPlatformListPath = url.pathname === '/v1/platforms';
  const isGameByIdPath = gameId !== null;
  const seriesId = normalizeSeriesIdFromPath(url.pathname);
  const isSeriesByIdPath = seriesId !== null;
  const isSeriesListPath = url.pathname === '/v1/series';
  const isBoxArtSearchRoute = isBoxArtSearchPath(url.pathname);
  const debugHttp = shouldLogHttp(env, url);
  const loggedFetch = createLoggedFetch(fetchImpl, debugHttp);

  if (
    !isGameSearchPath &&
    !isPlatformListPath &&
    !isGameByIdPath &&
    !isSeriesByIdPath &&
    !isSeriesListPath &&
    !isBoxArtSearchRoute
  ) {
    return jsonResponse({ error: 'Not found' }, 404);
  }

  if (isGameSearchPath || isBoxArtSearchRoute) {
    const query = normalizeSearchQuery(url);

    if (query.length < 2) {
      return jsonResponse({ error: 'Query must be at least 2 characters.' }, 400);
    }
  }

  const seriesLookupIds = isSeriesListPath ? normalizeSeriesLookupIds(url) : null;
  if (isSeriesListPath) {
    if (seriesLookupIds !== null) {
      if (seriesLookupIds.length === 0) {
        return jsonResponse({ items: [] }, 200);
      }
    } else if (normalizeSearchQuery(url).length < 2) {
      return jsonResponse({ error: 'Query must be at least 2 characters.' }, 400);
    }
  }

  const nowMs = now();
  const ipAddress =
    request.headers.get('CF-Connecting-IP') ?? request.headers.get('x-forwarded-for') ?? 'unknown';
  const isIgdbRoute =
    isGameSearchPath ||
    isPlatformListPath ||
    isGameByIdPath ||
    isSeriesByIdPath ||
    isSeriesListPath;
  try {
    await getLocalRequestLimiter(env, { now }).acquire({ scopeKey: ipAddress });
  } catch (error) {
    if (error instanceof ProviderThrottleError) {
      return jsonResponse(
        { error: `Rate limit exceeded. Retry after ${error.retryAfterSeconds}s.` },
        429,
        { 'Retry-After': String(error.retryAfterSeconds) }
      );
    }
    throw error;
  }

  if (isIgdbRoute) {
    const upstreamRetryAfterSeconds =
      getIgdbOutboundLimiter(env).getCooldownRemainingSeconds(nowMs);

    if (upstreamRetryAfterSeconds > 0) {
      return jsonResponse(
        { error: `Rate limit exceeded. Retry after ${upstreamRetryAfterSeconds}s.` },
        429,
        { 'Retry-After': String(upstreamRetryAfterSeconds) }
      );
    }
  }

  try {
    if (isBoxArtSearchRoute) {
      const query = normalizeSearchQuery(url);
      const platform = normalizePlatformQuery(url);
      const platformIgdbId = normalizePlatformIgdbIdQuery(url);
      const items = await searchTheGamesDbBoxArtCandidates(
        query,
        platform,
        platformIgdbId,
        env,
        loggedFetch
      );
      return jsonResponse({ items }, 200);
    }

    const token = await fetchAppToken(env, loggedFetch, nowMs);

    if (isPlatformListPath) {
      const items = await listIgdbPlatforms(env, token, loggedFetch, nowMs);
      return jsonResponse({ items }, 200);
    }

    if (isGameSearchPath) {
      const query = normalizeSearchQuery(url);
      const platformIgdbId = normalizePlatformIgdbIdQuery(url);

      const items = await searchIgdb(query, platformIgdbId, env, token, loggedFetch, nowMs);
      return jsonResponse({ items }, 200);
    }

    if (isSeriesListPath) {
      const items = await listIgdbSeries(
        { query: normalizeSearchQuery(url), ids: seriesLookupIds },
        env,
        token,
        loggedFetch,
        nowMs
      );
      return jsonResponse({ items }, 200);
    }

    if (isSeriesByIdPath) {
      const series = await fetchIgdbSeriesById(seriesId, env, token, loggedFetch, nowMs);

      if (!series) {
        return jsonResponse({ error: 'Series not found.' }, 404);
      }

      return jsonResponse({ item: series }, 200);
    }

    const item = await fetchIgdbById(gameId, env, token, loggedFetch, nowMs);

    if (!item) {
      return jsonResponse({ error: 'Game not found.' }, 404);
    }

    return jsonResponse({ item }, 200);
  } catch (error) {
    if (error instanceof UpstreamRateLimitError) {
      const retryAfterSeconds = getIgdbOutboundLimiter(env).applyCooldown(
        error.retryAfterSeconds,
        'upstream_429',
        nowMs
      );
      return jsonResponse(
        { error: `Rate limit exceeded. Retry after ${retryAfterSeconds}s.` },
        429,
        { 'Retry-After': String(retryAfterSeconds) }
      );
    }

    console.error('[worker] request_failed', error);
    return jsonResponse({ error: 'Unable to fetch game data.' }, 502);
  }
}
