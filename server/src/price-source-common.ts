import type { Pool, QueryResultRow } from 'pg';

import { config } from './config.js';
import { isDiscoveryListType } from './list-type.js';
import type { TitleMatchInfo } from './price-title-matching.js';
import {
  maybeRearmProviderRetryState,
  parseProviderRetryState,
  shouldAttemptProvider,
} from './recommendations/provider-retry-state.js';

/**
 * Helpers the store price routes (Steam, PlayStation Store, Nintendo eShop) share: value
 * normalizers, cache TTL math, the game payload read and the discovery retry gate.
 */

interface GamePayloadRow extends QueryResultRow {
  payload: unknown;
}

export function normalizeConfidence(value: unknown): TitleMatchInfo['confidence'] | null {
  return value === 'high' || value === 'low' || value === 'none' ? value : null;
}

export function normalizePayloadObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function normalizeGameId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizePositiveInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

export function normalizeNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseFloat(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function normalizeBooleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/** A query flag: true for 1, true or yes (any case), false otherwise. */
export function normalizeBooleanQuery(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

/** The route option if it is a positive integer, else the configured value, else the fallback. */
export function normalizeTtlSeconds(
  input: number | undefined,
  configured: number,
  fallback: number
): number {
  if (Number.isInteger(input) && (input as number) > 0) {
    return input as number;
  }
  if (Number.isInteger(configured) && configured > 0) {
    return configured;
  }
  return fallback;
}

/** Seconds since `updatedAt`; infinite when it doesn't parse, so the entry counts as expired. */
export function getAgeSeconds(updatedAt: string, nowMs: number): number {
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, (nowMs - updatedMs) / 1000);
}

/** Whether a snapshot has a price to show: an amount, or free. */
export function isAvailablePriceSnapshot(snapshot: {
  amount: number | null;
  isFree: boolean | null;
}): boolean {
  return snapshot.amount !== null || snapshot.isFree === true;
}

export async function readGamePayload(
  pool: Pool,
  igdbGameId: string,
  platformIgdbId: number
): Promise<Record<string, unknown> | null> {
  const row = await pool.query<GamePayloadRow>(
    'SELECT payload FROM games WHERE igdb_game_id = $1 AND platform_igdb_id = $2 LIMIT 1',
    [igdbGameId, platformIgdbId]
  );
  return normalizePayloadObject(row.rows[0]?.payload);
}

/** The game's retry state for one store, kept under `enrichmentRetry[retryKey]`. */
export function readPriceRetryState(payload: Record<string, unknown>, retryKey: string): unknown {
  return normalizePayloadObject(payload['enrichmentRetry'])?.[retryKey] ?? null;
}

export function readReleaseYear(payload: Record<string, unknown>): number | null {
  const value = payload['releaseYear'];
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  return typeof value === 'string' && /^\d{4}$/.test(value.trim())
    ? Number.parseInt(value.trim(), 10)
    : null;
}

/**
 * Whether a store lookup is due for the game. Only discovery games track retries (under
 * `enrichmentRetry[retryKey]`); others are always due.
 */
export function isPriceRetryDue(
  payload: Record<string, unknown>,
  nowMs: number,
  retryKey: string
): boolean {
  if (!isDiscoveryListType(payload['listType'])) {
    return true;
  }
  const state = maybeRearmProviderRetryState({
    state: parseProviderRetryState(readPriceRetryState(payload, retryKey)),
    nowMs,
    releaseYear: readReleaseYear(payload),
    rearmAfterDays: config.recommendationsDiscoveryEnrichRearmAfterDays,
    rearmRecentReleaseYears: config.recommendationsDiscoveryEnrichRearmRecentReleaseYears,
    maxAttempts: config.recommendationsDiscoveryEnrichMaxAttempts,
  });
  return shouldAttemptProvider({
    state,
    nowMs,
    maxAttempts: config.recommendationsDiscoveryEnrichMaxAttempts,
  });
}
