import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { parseRecommendationRuntimeMode } from './recommendations/runtime.js';
import {
  DISCOVERY_ENRICHMENT_REARM_AFTER_DAYS_DEFAULT,
  DISCOVERY_ENRICHMENT_REARM_RECENT_RELEASE_YEARS_DEFAULT,
} from './recommendations/discovery-enrichment-defaults.js';
import {
  RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS,
  RECOMMENDATION_SCORING_DEFAULTS,
} from './recommendations/scoring-defaults.js';

const envFile = readEnvFilePath();
loadDotenv({ path: envFile });
const serverRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readEnv(name: string, fallback = ''): string {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : fallback;
}

function readSecretFile(name: string, fallbackSecretName: string): string {
  const filePath = readEnv(`${name}_FILE`, `/run/secrets/${fallbackSecretName}`);
  if (filePath && fs.existsSync(filePath)) {
    try {
      return fs.readFileSync(filePath, 'utf8').trim();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to read ${name}_FILE: ${message}`);
    }
  }
  return '';
}

function readRequiredSecretFile(name: string, fallbackSecretName: string): string {
  const value = readSecretFile(name, fallbackSecretName);
  if (!value) {
    if (isTestRuntime()) {
      return `test_${name.toLowerCase()}`;
    }
    throw new Error(`Missing required secret file for ${name} (${name}_FILE)`);
  }
  return value;
}

function isTestRuntime(): boolean {
  if (readEnv('NODE_ENV') === 'test') {
    return true;
  }

  return process.argv.includes('--test') || process.execArgv.includes('--test');
}

function readIntegerEnv(name: string, fallback: number): number {
  const raw = readEnv(name);
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readNonNegativeIntegerEnv(name: string, fallback: number): number {
  const raw = readEnv(name);
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function readNumberEnv(name: string, fallback: number): number {
  const raw = readEnv(name);
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** A 0..1 weight. Out-of-range values are clamped with a warning, so the value that runs is the one hashed. */
function readUnitIntervalEnv(name: string, fallback: number): number {
  return readBoundedNumberEnv(name, fallback, 0, 1);
}

function readBoundedNumberEnv(name: string, fallback: number, min: number, max: number): number {
  const value = readNumberEnv(name, fallback);
  const clamped = Math.min(max, Math.max(min, value));

  if (clamped !== value) {
    console.warn(
      `[config] ${name}=${String(value)} is outside ${String(min)}..${String(max)}; using ${String(clamped)}`
    );
  }

  return clamped;
}

function readBooleanEnv(name: string, fallback: boolean): boolean {
  const raw = readEnv(name);

  if (!raw) {
    return fallback;
  }

  const normalized = raw.toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function readEnvFilePath(): string {
  const fromEnv = typeof process.env.ENV_FILE === 'string' ? process.env.ENV_FILE.trim() : '';
  const candidate = fromEnv.length > 0 ? fromEnv : '.env';

  if (path.isAbsolute(candidate)) {
    return candidate;
  }

  return path.resolve(process.cwd(), candidate);
}

export interface AppConfig {
  host: string;
  port: number;
  requestBodyLimitBytes: number;
  rateLimit: RateLimitConfig;
  globalRateLimitMaxRequests: number;
  globalRateLimitWindowMs: number;
  gameByIdRateLimitMaxRequests: number;
  gameByIdRateLimitWindowMs: number;
  corsAllowedOrigins: string[];
  postgresUrl: string;
  apiToken: string;
  clientWriteTokens: string[];
  requireAuth: boolean;
  imageCacheDir: string;
  imageCacheTtlSeconds: number;
  imageProxyTimeoutMs: number;
  imageProxyMaxBytes: number;
  imageProxyRateLimitWindowMs: number;
  imageProxyMaxRequestsPerWindow: number;
  imagePurgeMaxRequestsPerWindow: number;
  cacheStatsRateLimitWindowMs: number;
  cacheStatsMaxRequestsPerWindow: number;
  twitchClientId: string;
  twitchClientSecret: string;
  theGamesDbApiKey: string;
  hltbScraperBaseUrl: string;
  hltbScraperToken: string;
  compatScraperBaseUrl: string;
  compatScraperToken: string;
  compatScraperRequestTimeoutMs: number;
  healthchecksPingKey: string;
  healthchecksPingBaseUrl: string;
  scraperHealthCheckIntervalMinutes: number;
  hltbCacheEnableStaleWhileRevalidate: boolean;
  hltbCacheFreshTtlSeconds: number;
  hltbCacheStaleTtlSeconds: number;
  metacriticScraperBaseUrl: string;
  metacriticScraperToken: string;
  metacriticCacheEnableStaleWhileRevalidate: boolean;
  metacriticCacheFreshTtlSeconds: number;
  metacriticCacheStaleTtlSeconds: number;
  hltbSearchRateLimitMaxPerMinute: number;
  metacriticSearchRateLimitMaxPerMinute: number;
  mobygamesApiBaseUrl: string;
  mobygamesApiKey: string;
  recommendationsEnrichApiBaseUrl: string;
  steamStoreApiBaseUrl: string;
  steamStoreApiTimeoutMs: number;
  steamDefaultCountry: string;
  steamPriceCacheEnableStaleWhileRevalidate: boolean;
  steamPriceCacheFreshTtlSeconds: number;
  steamPriceCacheStaleTtlSeconds: number;
  playstationStoreApiBaseUrl: string;
  playstationStoreApiTimeoutMs: number;
  playstationStoreCountry: string;
  playstationStoreLanguage: string;
  playstationStorePriceCacheEnableStaleWhileRevalidate: boolean;
  playstationStorePriceCacheFreshTtlSeconds: number;
  playstationStorePriceCacheStaleTtlSeconds: number;
  nintendoEshopSearchBaseUrl: string;
  nintendoEshopPriceApiBaseUrl: string;
  nintendoEshopApiTimeoutMs: number;
  nintendoEshopCountry: string;
  nintendoEshopLanguage: string;
  nintendoEshopPriceCacheEnableStaleWhileRevalidate: boolean;
  nintendoEshopPriceCacheFreshTtlSeconds: number;
  nintendoEshopPriceCacheStaleTtlSeconds: number;
  pricingRefreshEnabled: boolean;
  pricingRefreshIntervalMinutes: number;
  pricingRefreshBatchSize: number;
  pricingRefreshStaleHours: number;
  discoveryPricingRefreshEnabled: boolean;
  discoveryPricingRefreshIntervalMinutes: number;
  discoveryPricingRefreshBatchSize: number;
  discoveryPricingRefreshStaleHours: number;
  mobygamesCacheEnableStaleWhileRevalidate: boolean;
  mobygamesCacheFreshTtlSeconds: number;
  mobygamesCacheStaleTtlSeconds: number;
  mobygamesSearchRateLimitMaxPerMinute: number;
  manualsDir: string;
  manualsPublicBaseUrl: string;
  romsDir: string;
  launchboxScanEnabled: boolean;
  launchboxPlatformsDir: string;
  launchboxPathMap: string;
  launchboxScanIntervalMinutes: number;
  launchboxMaxEntryDropRatio: number;
  launchboxStaleAfterDays: number;
  romsPublicBaseUrl: string;
  firebaseServiceAccountJson: string;
  notificationsTestEndpointEnabled: boolean;
  notificationsObservabilityEndpointEnabled: boolean;
  releaseMonitorEnabled: boolean;
  releaseMonitorIntervalSeconds: number;
  releaseMonitorBatchSize: number;
  releaseMonitorDebugLogs: boolean;
  adminForcedRefreshMaxGames: number;
  hltbPeriodicRefreshYears: number;
  hltbPeriodicRefreshDays: number;
  metacriticPeriodicRefreshYears: number;
  metacriticPeriodicRefreshDays: number;
  compatPeriodicRefreshDays: number;
  compatFailureBackoffBaseMinutes: number;
  compatFailureBackoffMaxHours: number;
  fcmTokenCleanupEnabled: boolean;
  syncCompactionEnabled: boolean;
  syncCompactionIntervalHours: number;
  syncCompactionBatchSize: number;
  fcmTokenCleanupIntervalHours: number;
  fcmTokenStaleDeactivateDays: number;
  fcmTokenInactivePurgeDays: number;
  releaseMonitorWarnSendFailureRatio: number;
  releaseMonitorWarnInvalidTokenRatio: number;
  syncPushRateLimitMaxPerMinute: number;
  syncPullRateLimitMaxPerMinute: number;
  openaiApiKey: string;
  recommendationsSchedulerEnabled: boolean;
  recommendationsDailyStaleHours: number;
  recommendationsTopLimit: number;
  recommendationsSimilarityK: number;
  recommendationsEmbeddingModel: string;
  recommendationsEmbeddingDimensions: number;
  recommendationsEmbeddingBatchSize: number;
  recommendationsEmbeddingTimeoutMs: number;
  recommendationsSemanticWeight: number;
  recommendationsSimilarityStructuredWeight: number;
  recommendationsSimilaritySemanticWeight: number;
  recommendationsFailureBackoffMinutes: number;
  recommendationsRuntimeModeDefault: 'NEUTRAL' | 'SHORT' | 'LONG';
  recommendationsExplorationWeight: number;
  recommendationsDiversityPenaltyWeight: number;
  recommendationsRepeatPenaltyStep: number;
  recommendationsTuningMinRated: number;
  recommendationsLaneLimit: number;
  recommendationsKeywordsStructuredMax: number;
  recommendationsKeywordsEmbeddingMax: number;
  recommendationsKeywordsGlobalMaxRatio: number;
  recommendationsKeywordsStructuredMaxRatio: number;
  recommendationsKeywordsMinLibraryCount: number;
  recommendationsKeywordsWeight: number;
  recommendationsThemesWeight: number;
  recommendationsRatingMeanCenterWeight: number;
  recommendationsStatusSignalWeight: number;
  recommendationsIgdbSimilarWeight: number;
  recommendationsSimilarityThemeWeight: number;
  recommendationsSimilarityGenreWeight: number;
  recommendationsSimilaritySeriesWeight: number;
  recommendationsSimilarityDeveloperWeight: number;
  recommendationsSimilarityPublisherWeight: number;
  recommendationsSimilarityKeywordWeight: number;
  recommendationsDiscoveryEnabled: boolean;
  recommendationsDiscoveryPoolSize: number;
  recommendationsDiscoveryRefreshHours: number;
  recommendationsDiscoveryPopularRefreshHours: number;
  recommendationsDiscoveryRecentRefreshHours: number;
  recommendationsDiscoveryIgdbRequestTimeoutMs: number;
  recommendationsDiscoveryIgdbMaxRequestsPerSecond: number;
  recommendationsDiscoveryEnrichEnabled: boolean;
  recommendationsDiscoveryEnrichStartupDelayMs: number;
  recommendationsDiscoveryEnrichIntervalMinutes: number;
  recommendationsDiscoveryEnrichMaxGamesPerRun: number;
  recommendationsDiscoveryEnrichRequestTimeoutMs: number;
  recommendationsDiscoveryEnrichMaxAttempts: number;
  recommendationsDiscoveryEnrichBackoffBaseMinutes: number;
  recommendationsDiscoveryEnrichBackoffMaxHours: number;
  recommendationsDiscoveryEnrichRearmAfterDays: number;
  recommendationsDiscoveryEnrichRearmRecentReleaseYears: number;
  popularityIngestEnabled: boolean;
  popularityIngestIntervalMinutes: number;
  popularityIngestIgdbRequestTimeoutMs: number;
  popularityIngestIgdbMaxRequestsPerSecond: number;
  popularityFeedRowLimit: number;
  igdbMetadataEnrichEnabled: boolean;
  igdbMetadataEnrichBatchSize: number;
  igdbMetadataEnrichMaxGamesPerRun: number;
  igdbMetadataEnrichStartupDelayMs: number;
  igdbMetadataEnrichRequestTimeoutMs: number;
  igdbMetadataEnrichRefreshMonths: number;
  igdbMetadataEnrichRefreshDays: number;
}

export interface NamedInboundRateLimitConfig {
  max: number;
  windowMs: number;
}

export interface NamedOutboundRateLimitConfig {
  requestsPerSecond?: number;
  minIntervalMs?: number;
  maxDelayMs?: number;
  maxRequests?: number;
  windowMs?: number;
  maxConcurrent?: number;
  minCooldownSeconds?: number;
  defaultCooldownSeconds?: number;
  maxCooldownSeconds?: number;
  requestTimeoutMs?: number;
  windowSweepInterval?: number;
  windowStateMaxSize?: number;
}

export interface RateLimitConfig {
  inbound: {
    globalBaseline: NamedInboundRateLimitConfig;
    public_read: NamedInboundRateLimitConfig;
    search_read: NamedInboundRateLimitConfig;
    metadata_game_by_id: NamedInboundRateLimitConfig;
    image_proxy: NamedInboundRateLimitConfig;
    image_purge: NamedInboundRateLimitConfig;
    cache_stats: NamedInboundRateLimitConfig;
    sync_push: NamedInboundRateLimitConfig;
    sync_pull: NamedInboundRateLimitConfig;
    recommendations_read: NamedInboundRateLimitConfig;
    recommendations_rebuild: NamedInboundRateLimitConfig;
    notifications_register: NamedInboundRateLimitConfig;
    notifications_unregister: NamedInboundRateLimitConfig;
    notifications_test: NamedInboundRateLimitConfig;
    notifications_observability: NamedInboundRateLimitConfig;
    admin_read: NamedInboundRateLimitConfig;
    admin_detail: NamedInboundRateLimitConfig;
    admin_mutation: NamedInboundRateLimitConfig;
    admin_refresh_data: NamedInboundRateLimitConfig;
    background_jobs_stats: NamedInboundRateLimitConfig;
    background_jobs_failed_list: NamedInboundRateLimitConfig;
    background_jobs_replay: NamedInboundRateLimitConfig;
    manuals_read: NamedInboundRateLimitConfig;
    manuals_refresh: NamedInboundRateLimitConfig;
    roms_read: NamedInboundRateLimitConfig;
    roms_refresh: NamedInboundRateLimitConfig;
    popularity_feed: NamedInboundRateLimitConfig;
    steam_prices: NamedInboundRateLimitConfig;
    playstation_store_prices: NamedInboundRateLimitConfig;
    nintendo_eshop_prices: NamedInboundRateLimitConfig;
    hltb_search: NamedInboundRateLimitConfig;
    metacritic_search: NamedInboundRateLimitConfig;
    mobygames_search: NamedInboundRateLimitConfig;
  };
  outbound: {
    igdb_metadata_proxy: NamedOutboundRateLimitConfig;
    igdb_discovery: NamedOutboundRateLimitConfig;
    igdb_metadata_enrichment: NamedOutboundRateLimitConfig;
    igdb_popularity: NamedOutboundRateLimitConfig;
    mobygames: NamedOutboundRateLimitConfig;
    playstation_store: NamedOutboundRateLimitConfig;
    nintendo_eshop: NamedOutboundRateLimitConfig;
  };
}

function readTokenList(name: string, fallbackSecretName: string): string[] {
  const source = readSecretFile(name, fallbackSecretName);

  if (!source) {
    return [];
  }

  return [
    ...new Set(
      source
        .split(/[\r\n,]+/)
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ];
}

function readPathEnv(name: string, fallbackAbsolutePath: string): string {
  const value = readEnv(name);

  if (!value) {
    return fallbackAbsolutePath;
  }

  if (path.isAbsolute(value)) {
    return value;
  }

  return path.resolve(serverRootDir, value);
}

function readListEnv(name: string, fallback: string[]): string[] {
  const raw = readEnv(name);
  const source = raw.length > 0 ? raw : fallback.join(',');
  return source
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function readRuntimeModeDefaultEnv(
  name: string,
  fallback: 'NEUTRAL' | 'SHORT' | 'LONG'
): 'NEUTRAL' | 'SHORT' | 'LONG' {
  const parsed = parseRecommendationRuntimeMode(readEnv(name));
  return parsed ?? fallback;
}

function normalizeCountryCode(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(normalized) ? normalized : null;
}

function normalizeLanguageCode(value: string): string | null {
  const normalized = value.trim().toLowerCase();
  return /^[a-z]{2}$/.test(normalized) ? normalized : null;
}

const EMBEDDING_DIMENSIONS_SCHEMA = 1536;
const POPULARITY_FEED_ROW_LIMIT_MAX = 200;

function readInboundPolicyConfig(
  newPrefix: string,
  fallback: { max: number; windowMs: number }
): NamedInboundRateLimitConfig {
  return {
    max: readIntegerEnv(`RATE_LIMIT_INBOUND_${newPrefix}_MAX_REQUESTS`, fallback.max),
    windowMs: readIntegerEnv(`RATE_LIMIT_INBOUND_${newPrefix}_WINDOW_MS`, fallback.windowMs),
  };
}

function readOutboundPolicyConfig(
  newPrefix: string,
  fallback: NamedOutboundRateLimitConfig
): NamedOutboundRateLimitConfig {
  const next: NamedOutboundRateLimitConfig = {};

  if (fallback.requestsPerSecond !== undefined) {
    next.requestsPerSecond = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_REQUESTS_PER_SECOND`,
      fallback.requestsPerSecond
    );
  }
  if (fallback.minIntervalMs !== undefined) {
    next.minIntervalMs = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MIN_INTERVAL_MS`,
      fallback.minIntervalMs
    );
  }
  if (fallback.maxDelayMs !== undefined) {
    next.maxDelayMs = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MAX_DELAY_MS`,
      fallback.maxDelayMs
    );
  }
  if (fallback.maxRequests !== undefined) {
    next.maxRequests = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MAX_REQUESTS`,
      fallback.maxRequests
    );
  }
  if (fallback.windowMs !== undefined) {
    next.windowMs = readIntegerEnv(`RATE_LIMIT_OUTBOUND_${newPrefix}_WINDOW_MS`, fallback.windowMs);
  }
  if (fallback.maxConcurrent !== undefined) {
    next.maxConcurrent = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MAX_CONCURRENT`,
      fallback.maxConcurrent
    );
  }
  if (fallback.minCooldownSeconds !== undefined) {
    next.minCooldownSeconds = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MIN_COOLDOWN_SECONDS`,
      fallback.minCooldownSeconds
    );
  }
  if (fallback.defaultCooldownSeconds !== undefined) {
    next.defaultCooldownSeconds = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_DEFAULT_COOLDOWN_SECONDS`,
      fallback.defaultCooldownSeconds
    );
  }
  if (fallback.maxCooldownSeconds !== undefined) {
    next.maxCooldownSeconds = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_MAX_COOLDOWN_SECONDS`,
      fallback.maxCooldownSeconds
    );
  }
  if (fallback.requestTimeoutMs !== undefined) {
    next.requestTimeoutMs = readIntegerEnv(
      `RATE_LIMIT_OUTBOUND_${newPrefix}_REQUEST_TIMEOUT_MS`,
      fallback.requestTimeoutMs
    );
  }

  next.windowSweepInterval = fallback.windowSweepInterval;
  next.windowStateMaxSize = fallback.windowStateMaxSize;
  return next;
}

function readEmbeddingDimensionsEnv(name: string): number {
  const value = readIntegerEnv(name, EMBEDDING_DIMENSIONS_SCHEMA);
  if (value !== EMBEDDING_DIMENSIONS_SCHEMA) {
    throw new Error(
      `${name} must be ${String(EMBEDDING_DIMENSIONS_SCHEMA)} to match game_embeddings schema`
    );
  }
  return value;
}

const rateLimitConfig: RateLimitConfig = {
  inbound: {
    globalBaseline: readInboundPolicyConfig('GLOBAL_BASELINE', {
      max: 2000,
      windowMs: 15 * 60 * 1000,
    }),
    public_read: readInboundPolicyConfig('PUBLIC_READ', { max: 50, windowMs: 60_000 }),
    search_read: readInboundPolicyConfig('SEARCH_READ', { max: 50, windowMs: 60_000 }),
    metadata_game_by_id: readInboundPolicyConfig('METADATA_GAME_BY_ID', {
      max: 50,
      windowMs: 60_000,
    }),
    image_proxy: readInboundPolicyConfig('IMAGE_PROXY', { max: 50, windowMs: 60_000 }),
    image_purge: readInboundPolicyConfig('IMAGE_PURGE', { max: 10, windowMs: 60_000 }),
    cache_stats: readInboundPolicyConfig('CACHE_STATS', { max: 10, windowMs: 60_000 }),
    sync_push: readInboundPolicyConfig('SYNC_PUSH', { max: 120, windowMs: 60_000 }),
    sync_pull: readInboundPolicyConfig('SYNC_PULL', { max: 120, windowMs: 60_000 }),
    recommendations_read: readInboundPolicyConfig('RECOMMENDATIONS_READ', {
      max: 30,
      windowMs: 60_000,
    }),
    recommendations_rebuild: readInboundPolicyConfig('RECOMMENDATIONS_REBUILD', {
      max: 10,
      windowMs: 60_000,
    }),
    notifications_register: readInboundPolicyConfig('NOTIFICATIONS_REGISTER', {
      max: 30,
      windowMs: 60_000,
    }),
    notifications_unregister: readInboundPolicyConfig('NOTIFICATIONS_UNREGISTER', {
      max: 30,
      windowMs: 60_000,
    }),
    notifications_test: readInboundPolicyConfig('NOTIFICATIONS_TEST', {
      max: 5,
      windowMs: 60_000,
    }),
    notifications_observability: readInboundPolicyConfig('NOTIFICATIONS_OBSERVABILITY', {
      max: 10,
      windowMs: 60_000,
    }),
    admin_read: readInboundPolicyConfig('ADMIN_READ', { max: 20, windowMs: 60_000 }),
    admin_detail: readInboundPolicyConfig('ADMIN_DETAIL', { max: 30, windowMs: 60_000 }),
    admin_mutation: readInboundPolicyConfig('ADMIN_MUTATION', { max: 10, windowMs: 60_000 }),
    admin_refresh_data: readInboundPolicyConfig('ADMIN_REFRESH_DATA', {
      max: 5,
      windowMs: 60_000,
    }),
    background_jobs_stats: readInboundPolicyConfig('BACKGROUND_JOBS_STATS', {
      max: 10,
      windowMs: 60_000,
    }),
    background_jobs_failed_list: readInboundPolicyConfig('BACKGROUND_JOBS_FAILED_LIST', {
      max: 10,
      windowMs: 60_000,
    }),
    background_jobs_replay: readInboundPolicyConfig('BACKGROUND_JOBS_REPLAY', {
      max: 5,
      windowMs: 60_000,
    }),
    manuals_read: readInboundPolicyConfig('MANUALS_READ', { max: 50, windowMs: 60_000 }),
    manuals_refresh: readInboundPolicyConfig('MANUALS_REFRESH', { max: 50, windowMs: 60_000 }),
    roms_read: readInboundPolicyConfig('ROMS_READ', { max: 50, windowMs: 60_000 }),
    roms_refresh: readInboundPolicyConfig('ROMS_REFRESH', { max: 50, windowMs: 60_000 }),
    popularity_feed: readInboundPolicyConfig('POPULARITY_FEED', { max: 50, windowMs: 60_000 }),
    steam_prices: readInboundPolicyConfig('STEAM_PRICES', { max: 60, windowMs: 60_000 }),
    playstation_store_prices: readInboundPolicyConfig('PLAYSTATION_STORE_PRICES', {
      max: 60,
      windowMs: 60_000,
    }),
    nintendo_eshop_prices: readInboundPolicyConfig('NINTENDO_ESHOP_PRICES', {
      max: 60,
      windowMs: 60_000,
    }),
    hltb_search: readInboundPolicyConfig('HLTB_SEARCH', { max: 240, windowMs: 60_000 }),
    metacritic_search: readInboundPolicyConfig('METACRITIC_SEARCH', {
      max: 240,
      windowMs: 60_000,
    }),
    mobygames_search: readInboundPolicyConfig('MOBYGAMES_SEARCH', {
      max: 12,
      windowMs: 60_000,
    }),
  },
  outbound: {
    igdb_metadata_proxy: readOutboundPolicyConfig('IGDB_METADATA_PROXY', {
      requestTimeoutMs: 15_000,
      requestsPerSecond: 4,
      maxConcurrent: 8,
      minCooldownSeconds: 20,
      defaultCooldownSeconds: 15,
      maxCooldownSeconds: 60,
      windowSweepInterval: 250,
      windowStateMaxSize: 5000,
      maxRequests: 60,
      windowMs: 60_000,
    }),
    igdb_discovery: readOutboundPolicyConfig('IGDB_DISCOVERY', {
      requestTimeoutMs: 15_000,
      requestsPerSecond: 4,
      maxConcurrent: 8,
      minCooldownSeconds: 20,
      defaultCooldownSeconds: 15,
      maxCooldownSeconds: 60,
    }),
    igdb_metadata_enrichment: readOutboundPolicyConfig('IGDB_METADATA_ENRICHMENT', {
      requestTimeoutMs: 15_000,
      requestsPerSecond: 4,
      maxConcurrent: 8,
      minCooldownSeconds: 20,
      defaultCooldownSeconds: 15,
      maxCooldownSeconds: 60,
    }),
    igdb_popularity: readOutboundPolicyConfig('IGDB_POPULARITY', {
      requestTimeoutMs: 15_000,
      requestsPerSecond: 4,
      maxConcurrent: 8,
      minCooldownSeconds: 20,
      defaultCooldownSeconds: 60,
      maxCooldownSeconds: 300,
    }),
    mobygames: readOutboundPolicyConfig('MOBYGAMES', {
      minIntervalMs: 5_000,
      maxDelayMs: 30_000,
    }),
    // The PlayStation Store API is unofficial: keep requests few and spaced out.
    playstation_store: readOutboundPolicyConfig('PLAYSTATION_STORE', {
      minIntervalMs: 250,
      maxDelayMs: 30_000,
      maxConcurrent: 2,
    }),
    // Nintendo's eShop search and price APIs are unofficial too.
    nintendo_eshop: readOutboundPolicyConfig('NINTENDO_ESHOP', {
      minIntervalMs: 250,
      maxDelayMs: 30_000,
      maxConcurrent: 2,
    }),
  },
};

export const config: AppConfig = {
  host: readEnv('HOST', '0.0.0.0'),
  port: readIntegerEnv('PORT', 3000),
  requestBodyLimitBytes: readIntegerEnv('REQUEST_BODY_LIMIT_BYTES', 10 * 1024 * 1024),
  rateLimit: rateLimitConfig,
  globalRateLimitMaxRequests: rateLimitConfig.inbound.globalBaseline.max,
  globalRateLimitWindowMs: rateLimitConfig.inbound.globalBaseline.windowMs,
  gameByIdRateLimitMaxRequests: rateLimitConfig.inbound.metadata_game_by_id.max,
  gameByIdRateLimitWindowMs: rateLimitConfig.inbound.metadata_game_by_id.windowMs,
  corsAllowedOrigins: readListEnv('CORS_ORIGIN', [
    'http://localhost:8080',
    'http://127.0.0.1:8080',
    'http://localhost:8100',
    'http://127.0.0.1:8100',
  ]),
  postgresUrl: readRequiredSecretFile('DATABASE_URL', 'database_url'),
  apiToken: readSecretFile('API_TOKEN', 'api_token'),
  clientWriteTokens: readTokenList('CLIENT_WRITE_TOKENS', 'client_write_tokens'),
  requireAuth: readBooleanEnv('REQUIRE_AUTH', true),
  imageCacheDir: readPathEnv('IMAGE_CACHE_DIR', path.resolve(serverRootDir, '.data/image-cache')),
  imageCacheTtlSeconds: readIntegerEnv('IMAGE_CACHE_TTL_SECONDS', 86400 * 30),
  imageProxyTimeoutMs: readIntegerEnv('IMAGE_PROXY_TIMEOUT_MS', 12_000),
  imageProxyMaxBytes: readIntegerEnv('IMAGE_PROXY_MAX_BYTES', 8 * 1024 * 1024),
  twitchClientId: readRequiredSecretFile('TWITCH_CLIENT_ID', 'twitch_client_id'),
  twitchClientSecret: readRequiredSecretFile('TWITCH_CLIENT_SECRET', 'twitch_client_secret'),
  theGamesDbApiKey: readRequiredSecretFile('THEGAMESDB_API_KEY', 'thegamesdb_api_key'),
  imageProxyRateLimitWindowMs: rateLimitConfig.inbound.image_proxy.windowMs,
  imageProxyMaxRequestsPerWindow: rateLimitConfig.inbound.image_proxy.max,
  imagePurgeMaxRequestsPerWindow: rateLimitConfig.inbound.image_purge.max,
  cacheStatsRateLimitWindowMs: rateLimitConfig.inbound.cache_stats.windowMs,
  cacheStatsMaxRequestsPerWindow: rateLimitConfig.inbound.cache_stats.max,
  hltbScraperBaseUrl: readEnv('HLTB_SCRAPER_BASE_URL', ''),
  hltbScraperToken: readSecretFile('HLTB_SCRAPER_TOKEN', 'hltb_scraper_token'),
  compatScraperBaseUrl: readEnv('COMPAT_SCRAPER_BASE_URL', ''),
  compatScraperToken: readSecretFile('COMPAT_SCRAPER_TOKEN', 'compat_scraper_token'),
  compatScraperRequestTimeoutMs: readIntegerEnv('COMPAT_SCRAPER_REQUEST_TIMEOUT_MS', 25_000),
  // Scraper health checks (worker-general) run only when the Healthchecks.io ping key is set.
  healthchecksPingKey: readSecretFile('HEALTHCHECKS_PING_KEY', 'healthchecks_ping_key'),
  healthchecksPingBaseUrl: readEnv('HEALTHCHECKS_PING_BASE_URL') || 'https://hc-ping.com',
  scraperHealthCheckIntervalMinutes: readIntegerEnv('SCRAPER_HEALTH_CHECK_INTERVAL_MINUTES', 360),
  hltbCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'HLTB_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  hltbCacheFreshTtlSeconds: readIntegerEnv('HLTB_CACHE_FRESH_TTL_SECONDS', 86400 * 7),
  hltbCacheStaleTtlSeconds: readIntegerEnv('HLTB_CACHE_STALE_TTL_SECONDS', 86400 * 90),
  hltbSearchRateLimitMaxPerMinute: rateLimitConfig.inbound.hltb_search.max,
  metacriticScraperBaseUrl: readEnv('METACRITIC_SCRAPER_BASE_URL', ''),
  metacriticScraperToken: readSecretFile('METACRITIC_SCRAPER_TOKEN', 'metacritic_scraper_token'),
  metacriticCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'METACRITIC_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  metacriticCacheFreshTtlSeconds: readIntegerEnv('METACRITIC_CACHE_FRESH_TTL_SECONDS', 86400 * 7),
  metacriticCacheStaleTtlSeconds: readIntegerEnv('METACRITIC_CACHE_STALE_TTL_SECONDS', 86400 * 90),
  metacriticSearchRateLimitMaxPerMinute: rateLimitConfig.inbound.metacritic_search.max,
  mobygamesApiBaseUrl: readEnv('MOBYGAMES_API_BASE_URL', 'https://api.mobygames.com/v2'),
  mobygamesApiKey: readSecretFile('MOBYGAMES_API_KEY', 'mobygames_api_key'),
  recommendationsEnrichApiBaseUrl: readEnv(
    'RECOMMENDATIONS_ENRICH_API_BASE_URL',
    'http://api:3000'
  ),
  steamStoreApiBaseUrl: readEnv('STEAM_STORE_API_BASE_URL', 'https://store.steampowered.com'),
  steamStoreApiTimeoutMs: readIntegerEnv('STEAM_STORE_API_TIMEOUT_MS', 10_000),
  steamDefaultCountry: normalizeCountryCode(readEnv('STEAM_DEFAULT_COUNTRY', 'CH')) ?? 'CH',
  steamPriceCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'STEAM_PRICE_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  steamPriceCacheFreshTtlSeconds: readIntegerEnv('STEAM_PRICE_CACHE_FRESH_TTL_SECONDS', 86400),
  steamPriceCacheStaleTtlSeconds: readIntegerEnv('STEAM_PRICE_CACHE_STALE_TTL_SECONDS', 86400 * 90),
  playstationStoreApiBaseUrl: readEnv(
    'PLAYSTATION_STORE_API_BASE_URL',
    'https://web.np.playstation.com'
  ),
  playstationStoreApiTimeoutMs: readIntegerEnv('PLAYSTATION_STORE_API_TIMEOUT_MS', 10_000),
  playstationStoreCountry: normalizeCountryCode(readEnv('PLAYSTATION_STORE_COUNTRY', 'CH')) ?? 'CH',
  playstationStoreLanguage:
    normalizeLanguageCode(readEnv('PLAYSTATION_STORE_LANGUAGE', 'de')) ?? 'de',
  playstationStorePriceCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'PLAYSTATION_STORE_PRICE_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  playstationStorePriceCacheFreshTtlSeconds: readIntegerEnv(
    'PLAYSTATION_STORE_PRICE_CACHE_FRESH_TTL_SECONDS',
    86400
  ),
  playstationStorePriceCacheStaleTtlSeconds: readIntegerEnv(
    'PLAYSTATION_STORE_PRICE_CACHE_STALE_TTL_SECONDS',
    86400 * 90
  ),
  nintendoEshopSearchBaseUrl: readEnv(
    'NINTENDO_ESHOP_SEARCH_BASE_URL',
    'https://searching.nintendo-europe.com'
  ),
  nintendoEshopPriceApiBaseUrl: readEnv(
    'NINTENDO_ESHOP_PRICE_API_BASE_URL',
    'https://api.ec.nintendo.com'
  ),
  nintendoEshopApiTimeoutMs: readIntegerEnv('NINTENDO_ESHOP_API_TIMEOUT_MS', 10_000),
  nintendoEshopCountry: normalizeCountryCode(readEnv('NINTENDO_ESHOP_COUNTRY', 'CH')) ?? 'CH',
  nintendoEshopLanguage: normalizeLanguageCode(readEnv('NINTENDO_ESHOP_LANGUAGE', 'de')) ?? 'de',
  nintendoEshopPriceCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'NINTENDO_ESHOP_PRICE_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  nintendoEshopPriceCacheFreshTtlSeconds: readIntegerEnv(
    'NINTENDO_ESHOP_PRICE_CACHE_FRESH_TTL_SECONDS',
    86400
  ),
  nintendoEshopPriceCacheStaleTtlSeconds: readIntegerEnv(
    'NINTENDO_ESHOP_PRICE_CACHE_STALE_TTL_SECONDS',
    86400 * 90
  ),
  pricingRefreshEnabled: readBooleanEnv('PRICING_REFRESH_ENABLED', true),
  pricingRefreshIntervalMinutes: readIntegerEnv('PRICING_REFRESH_INTERVAL_MINUTES', 60),
  pricingRefreshBatchSize: readIntegerEnv('PRICING_REFRESH_BATCH_SIZE', 200),
  pricingRefreshStaleHours: readIntegerEnv('PRICING_REFRESH_STALE_HOURS', 24),
  discoveryPricingRefreshEnabled: readBooleanEnv('DISCOVERY_PRICING_REFRESH_ENABLED', true),
  discoveryPricingRefreshIntervalMinutes: readIntegerEnv(
    'DISCOVERY_PRICING_REFRESH_INTERVAL_MINUTES',
    60
  ),
  discoveryPricingRefreshBatchSize: readIntegerEnv('DISCOVERY_PRICING_REFRESH_BATCH_SIZE', 200),
  discoveryPricingRefreshStaleHours: readIntegerEnv('DISCOVERY_PRICING_REFRESH_STALE_HOURS', 24),
  mobygamesCacheEnableStaleWhileRevalidate: readBooleanEnv(
    'MOBYGAMES_CACHE_ENABLE_STALE_WHILE_REVALIDATE',
    true
  ),
  mobygamesCacheFreshTtlSeconds: readIntegerEnv('MOBYGAMES_CACHE_FRESH_TTL_SECONDS', 86400 * 7),
  mobygamesCacheStaleTtlSeconds: readIntegerEnv('MOBYGAMES_CACHE_STALE_TTL_SECONDS', 86400 * 90),
  mobygamesSearchRateLimitMaxPerMinute: rateLimitConfig.inbound.mobygames_search.max,
  manualsDir: readPathEnv('MANUALS_DIR', path.resolve(serverRootDir, '../nas-data/manuals')),
  romsDir: readPathEnv('ROMS_DIR', path.resolve(serverRootDir, '../nas-data/roms')),
  launchboxScanEnabled: readBooleanEnv('LAUNCHBOX_SCAN_ENABLED', false),
  launchboxPlatformsDir: readPathEnv(
    'LAUNCHBOX_PLATFORMS_DIR',
    path.resolve(serverRootDir, '../nas-data/launchbox/platforms')
  ),
  launchboxPathMap: readEnv('LAUNCHBOX_PATH_MAP', ''),
  launchboxScanIntervalMinutes: readIntegerEnv('LAUNCHBOX_SCAN_INTERVAL_MINUTES', 15),
  launchboxMaxEntryDropRatio: readBoundedNumberEnv('LAUNCHBOX_MAX_ENTRY_DROP_RATIO', 0.5, 0, 1),
  launchboxStaleAfterDays: readIntegerEnv('LAUNCHBOX_STALE_AFTER_DAYS', 7),
  firebaseServiceAccountJson: readSecretFile(
    'FIREBASE_SERVICE_ACCOUNT_JSON',
    'firebase_service_account_json'
  ),
  notificationsTestEndpointEnabled: readBooleanEnv('NOTIFICATIONS_TEST_ENDPOINT_ENABLED', false),
  notificationsObservabilityEndpointEnabled: readBooleanEnv(
    'NOTIFICATIONS_OBSERVABILITY_ENDPOINT_ENABLED',
    false
  ),
  releaseMonitorEnabled: readBooleanEnv('RELEASE_MONITOR_ENABLED', true),
  releaseMonitorIntervalSeconds: readIntegerEnv('RELEASE_MONITOR_INTERVAL_SECONDS', 900),
  releaseMonitorBatchSize: readIntegerEnv('RELEASE_MONITOR_BATCH_SIZE', 100),
  releaseMonitorDebugLogs: readBooleanEnv('RELEASE_MONITOR_DEBUG_LOGS', false),
  adminForcedRefreshMaxGames: readIntegerEnv('ADMIN_FORCED_REFRESH_MAX_GAMES', 10_000),
  hltbPeriodicRefreshYears: readIntegerEnv('HLTB_PERIODIC_REFRESH_YEARS', 3),
  hltbPeriodicRefreshDays: readIntegerEnv('HLTB_PERIODIC_REFRESH_DAYS', 30),
  metacriticPeriodicRefreshYears: readIntegerEnv('METACRITIC_PERIODIC_REFRESH_YEARS', 3),
  metacriticPeriodicRefreshDays: readIntegerEnv('METACRITIC_PERIODIC_REFRESH_DAYS', 30),
  compatPeriodicRefreshDays: readIntegerEnv('COMPAT_PERIODIC_REFRESH_DAYS', 7),
  compatFailureBackoffBaseMinutes: readIntegerEnv('COMPAT_FAILURE_BACKOFF_BASE_MINUTES', 60),
  compatFailureBackoffMaxHours: readIntegerEnv('COMPAT_FAILURE_BACKOFF_MAX_HOURS', 24),
  fcmTokenCleanupEnabled: readBooleanEnv('FCM_TOKEN_CLEANUP_ENABLED', true),
  syncCompactionEnabled: readBooleanEnv('SYNC_COMPACTION_ENABLED', true),
  syncCompactionIntervalHours: readIntegerEnv('SYNC_COMPACTION_INTERVAL_HOURS', 24),
  syncCompactionBatchSize: readIntegerEnv('SYNC_COMPACTION_BATCH_SIZE', 5000),
  fcmTokenCleanupIntervalHours: readIntegerEnv('FCM_TOKEN_CLEANUP_INTERVAL_HOURS', 24),
  fcmTokenStaleDeactivateDays: readIntegerEnv('FCM_TOKEN_STALE_DEACTIVATE_DAYS', 60),
  fcmTokenInactivePurgeDays: readIntegerEnv('FCM_TOKEN_INACTIVE_PURGE_DAYS', 180),
  releaseMonitorWarnSendFailureRatio: readNumberEnv('RELEASE_MONITOR_WARN_SEND_FAILURE_RATIO', 0.5),
  releaseMonitorWarnInvalidTokenRatio: readNumberEnv(
    'RELEASE_MONITOR_WARN_INVALID_TOKEN_RATIO',
    0.2
  ),
  manualsPublicBaseUrl: readEnv('MANUALS_PUBLIC_BASE_URL', '/manuals'),
  romsPublicBaseUrl: readEnv('ROMS_PUBLIC_BASE_URL', '/roms'),
  syncPushRateLimitMaxPerMinute: rateLimitConfig.inbound.sync_push.max,
  syncPullRateLimitMaxPerMinute: rateLimitConfig.inbound.sync_pull.max,
  openaiApiKey: readSecretFile('OPENAI_API_KEY', 'openai_api_key'),
  recommendationsSchedulerEnabled: readBooleanEnv('RECOMMENDATIONS_SCHEDULER_ENABLED', true),
  recommendationsDailyStaleHours: readIntegerEnv('RECOMMENDATIONS_DAILY_STALE_HOURS', 24),
  recommendationsTopLimit: readIntegerEnv('RECOMMENDATIONS_TOP_LIMIT', 200),
  recommendationsSimilarityK: readIntegerEnv('RECOMMENDATIONS_SIMILARITY_K', 20),
  recommendationsEmbeddingModel: readEnv(
    'RECOMMENDATIONS_EMBEDDING_MODEL',
    'text-embedding-3-small'
  ),
  recommendationsEmbeddingDimensions: readEmbeddingDimensionsEnv(
    'RECOMMENDATIONS_EMBEDDING_DIMENSIONS'
  ),
  recommendationsEmbeddingBatchSize: readIntegerEnv('RECOMMENDATIONS_EMBEDDING_BATCH_SIZE', 32),
  recommendationsEmbeddingTimeoutMs: readIntegerEnv('RECOMMENDATIONS_EMBEDDING_TIMEOUT_MS', 15000),
  recommendationsSemanticWeight: readNumberEnv(
    'RECOMMENDATIONS_SEMANTIC_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.semanticWeight
  ),
  recommendationsSimilarityStructuredWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_STRUCTURED_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.similarityStructuredWeight
  ),
  recommendationsSimilaritySemanticWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_SEMANTIC_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.similaritySemanticWeight
  ),
  recommendationsFailureBackoffMinutes: readIntegerEnv(
    'RECOMMENDATIONS_FAILURE_BACKOFF_MINUTES',
    120
  ),
  recommendationsRuntimeModeDefault: readRuntimeModeDefaultEnv(
    'RECOMMENDATIONS_RUNTIME_MODE_DEFAULT',
    'NEUTRAL'
  ),
  recommendationsExplorationWeight: readNumberEnv(
    'RECOMMENDATIONS_EXPLORATION_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.explorationWeight
  ),
  recommendationsDiversityPenaltyWeight: readNumberEnv(
    'RECOMMENDATIONS_DIVERSITY_PENALTY_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.diversityPenaltyWeight
  ),
  recommendationsRepeatPenaltyStep: readNumberEnv(
    'RECOMMENDATIONS_REPEAT_PENALTY_STEP',
    RECOMMENDATION_SCORING_DEFAULTS.repeatPenaltyStep
  ),
  recommendationsTuningMinRated: readIntegerEnv(
    'RECOMMENDATIONS_TUNING_MIN_RATED',
    RECOMMENDATION_SCORING_DEFAULTS.tuningMinRated
  ),
  recommendationsLaneLimit: readIntegerEnv('RECOMMENDATIONS_LANE_LIMIT', 20),
  recommendationsKeywordsStructuredMax: readIntegerEnv(
    'RECOMMENDATIONS_KEYWORDS_STRUCTURED_MAX',
    RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS.structuredMax
  ),
  recommendationsKeywordsEmbeddingMax: readIntegerEnv(
    'RECOMMENDATIONS_KEYWORDS_EMBEDDING_MAX',
    RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS.embeddingMax
  ),
  recommendationsKeywordsGlobalMaxRatio: readNumberEnv(
    'RECOMMENDATIONS_KEYWORDS_GLOBAL_MAX_RATIO',
    RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS.globalMaxRatio
  ),
  recommendationsKeywordsStructuredMaxRatio: readNumberEnv(
    'RECOMMENDATIONS_KEYWORDS_STRUCTURED_MAX_RATIO',
    RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS.structuredMaxRatio
  ),
  recommendationsKeywordsMinLibraryCount: readIntegerEnv(
    'RECOMMENDATIONS_KEYWORDS_MIN_LIBRARY_COUNT',
    RECOMMENDATION_KEYWORD_SELECTION_DEFAULTS.minLibraryCount
  ),
  recommendationsKeywordsWeight: readNumberEnv(
    'RECOMMENDATIONS_KEYWORDS_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.keywordsWeight
  ),
  recommendationsThemesWeight: readNumberEnv(
    'RECOMMENDATIONS_THEMES_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.themesWeight
  ),
  recommendationsRatingMeanCenterWeight: readUnitIntervalEnv(
    'RECOMMENDATIONS_RATING_MEAN_CENTER_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.ratingMeanCenterWeight
  ),
  recommendationsStatusSignalWeight: readUnitIntervalEnv(
    'RECOMMENDATIONS_STATUS_SIGNAL_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.statusSignalWeight
  ),
  recommendationsIgdbSimilarWeight: readBoundedNumberEnv(
    'RECOMMENDATIONS_IGDB_SIMILAR_WEIGHT',
    RECOMMENDATION_SCORING_DEFAULTS.igdbSimilarWeight,
    0,
    3
  ),
  recommendationsSimilarityThemeWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_THEME_WEIGHT',
    0.35
  ),
  recommendationsSimilarityGenreWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_GENRE_WEIGHT',
    0.25
  ),
  recommendationsSimilaritySeriesWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_SERIES_WEIGHT',
    0.2
  ),
  recommendationsSimilarityDeveloperWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_DEVELOPER_WEIGHT',
    0.1
  ),
  recommendationsSimilarityPublisherWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_PUBLISHER_WEIGHT',
    0.1
  ),
  recommendationsSimilarityKeywordWeight: readNumberEnv(
    'RECOMMENDATIONS_SIMILARITY_KEYWORD_WEIGHT',
    0.05
  ),
  recommendationsDiscoveryEnabled: readBooleanEnv('RECOMMENDATIONS_DISCOVERY_ENABLED', true),
  recommendationsDiscoveryPoolSize: readIntegerEnv('RECOMMENDATIONS_DISCOVERY_POOL_SIZE', 2000),
  recommendationsDiscoveryRefreshHours: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_REFRESH_HOURS',
    24
  ),
  recommendationsDiscoveryPopularRefreshHours: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_POPULAR_REFRESH_HOURS',
    readIntegerEnv('RECOMMENDATIONS_DISCOVERY_REFRESH_HOURS', 24)
  ),
  recommendationsDiscoveryRecentRefreshHours: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_RECENT_REFRESH_HOURS',
    Math.min(6, readIntegerEnv('RECOMMENDATIONS_DISCOVERY_REFRESH_HOURS', 24))
  ),
  recommendationsDiscoveryIgdbRequestTimeoutMs:
    rateLimitConfig.outbound.igdb_discovery.requestTimeoutMs ?? 15_000,
  recommendationsDiscoveryIgdbMaxRequestsPerSecond:
    rateLimitConfig.outbound.igdb_discovery.requestsPerSecond ?? 4,
  recommendationsDiscoveryEnrichEnabled: readBooleanEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_ENABLED',
    true
  ),
  recommendationsDiscoveryEnrichStartupDelayMs: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_STARTUP_DELAY_MS',
    5000
  ),
  recommendationsDiscoveryEnrichIntervalMinutes: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_INTERVAL_MINUTES',
    30
  ),
  recommendationsDiscoveryEnrichMaxGamesPerRun: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_MAX_GAMES_PER_RUN',
    500
  ),
  recommendationsDiscoveryEnrichRequestTimeoutMs: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_REQUEST_TIMEOUT_MS',
    15_000
  ),
  recommendationsDiscoveryEnrichMaxAttempts: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_MAX_ATTEMPTS',
    6
  ),
  recommendationsDiscoveryEnrichBackoffBaseMinutes: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_BACKOFF_BASE_MINUTES',
    60
  ),
  recommendationsDiscoveryEnrichBackoffMaxHours: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_BACKOFF_MAX_HOURS',
    168
  ),
  recommendationsDiscoveryEnrichRearmAfterDays: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_REARM_AFTER_DAYS',
    DISCOVERY_ENRICHMENT_REARM_AFTER_DAYS_DEFAULT
  ),
  recommendationsDiscoveryEnrichRearmRecentReleaseYears: readIntegerEnv(
    'RECOMMENDATIONS_DISCOVERY_ENRICH_REARM_RECENT_RELEASE_YEARS',
    DISCOVERY_ENRICHMENT_REARM_RECENT_RELEASE_YEARS_DEFAULT
  ),
  popularityIngestEnabled: readBooleanEnv('POPULARITY_INGEST_ENABLED', true),
  popularityIngestIntervalMinutes: readIntegerEnv('POPULARITY_INGEST_INTERVAL_MINUTES', 360),
  popularityIngestIgdbRequestTimeoutMs:
    rateLimitConfig.outbound.igdb_popularity.requestTimeoutMs ?? 15_000,
  popularityIngestIgdbMaxRequestsPerSecond:
    rateLimitConfig.outbound.igdb_popularity.requestsPerSecond ?? 4,
  popularityFeedRowLimit: Math.min(
    readIntegerEnv('POPULARITY_FEED_ROW_LIMIT', 50),
    POPULARITY_FEED_ROW_LIMIT_MAX
  ),
  igdbMetadataEnrichEnabled: readBooleanEnv('IGDB_METADATA_ENRICH_ENABLED', true),
  igdbMetadataEnrichBatchSize: readIntegerEnv('IGDB_METADATA_ENRICH_BATCH_SIZE', 200),
  igdbMetadataEnrichMaxGamesPerRun: readIntegerEnv('IGDB_METADATA_ENRICH_MAX_GAMES_PER_RUN', 5000),
  igdbMetadataEnrichStartupDelayMs: readIntegerEnv('IGDB_METADATA_ENRICH_STARTUP_DELAY_MS', 5000),
  igdbMetadataEnrichRequestTimeoutMs:
    rateLimitConfig.outbound.igdb_metadata_enrichment.requestTimeoutMs ?? 15_000,
  igdbMetadataEnrichRefreshMonths: readNonNegativeIntegerEnv(
    'IGDB_METADATA_ENRICH_REFRESH_MONTHS',
    6
  ),
  igdbMetadataEnrichRefreshDays: readNonNegativeIntegerEnv('IGDB_METADATA_ENRICH_REFRESH_DAYS', 30),
};
