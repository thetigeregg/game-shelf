import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { config } from './config.js';
import {
  clearLaunchboxMatchDecision,
  LaunchboxDecisionError,
  setLaunchboxMatchDecision,
  type LaunchboxMatchDecision,
  type LaunchboxMatchPair,
} from './launchbox/decisions.js';
import {
  listLaunchboxCandidateEntries,
  listLaunchboxCandidateGames,
  listLaunchboxFileMissing,
  listLaunchboxSuggestions,
  listLaunchboxUnmatchedEntries,
  loadLaunchboxSourceStatus,
} from './launchbox/review.js';
import { applyRouteRateLimit } from './rate-limit.js';
import { CLIENT_WRITE_TOKEN_HEADER_NAME, isAuthorizedMutatingRequest } from './request-security.js';

interface MatchBody {
  igdbGameId?: unknown;
  platformIgdbId?: unknown;
  launchboxGameId?: unknown;
  decision?: unknown;
}

interface ListQuery {
  limit?: unknown;
  excludePlatformIds?: unknown;
  search?: unknown;
}

const DECISIONS: readonly LaunchboxMatchDecision[] = ['confirmed', 'rejected'];
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 500;
const DEFAULT_CANDIDATE_LIMIT = 30;
const MAX_SEARCH_LENGTH = 200;

/**
 * The LaunchBox review page's API. The GET routes read source health and the review lists. The
 * match routes record decisions, e.g. "not this copy" (a rejection), and rewrite the game's
 * `sourceCopies` before replying, so devices pick the change up on next sync.
 */
export function registerAdminLaunchboxRoutes(app: FastifyInstance, pool: Pool): void {
  const routeConfig = { config: { rateLimit: applyRouteRateLimit('admin_mutation').rateLimit } };
  const readConfig = { config: applyRouteRateLimit('admin_read') };

  app.get('/v1/admin/launchbox/status', readConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    reply.send({ status: await loadLaunchboxSourceStatus(pool) });
  });

  app.get('/v1/admin/launchbox/suggestions', readConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    reply.send(await listLaunchboxSuggestions(pool, parseListQuery(request.query)));
  });

  app.get('/v1/admin/launchbox/file-missing', readConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    reply.send(await listLaunchboxFileMissing(pool, parseListQuery(request.query)));
  });

  app.get('/v1/admin/launchbox/unmatched-entries', readConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    const query = (request.query ?? {}) as ListQuery;
    reply.send(
      await listLaunchboxUnmatchedEntries(pool, {
        ...parseListQuery(query),
        search: parseSearch(query.search),
      })
    );
  });

  app.get<{ Params: { launchboxGameId: string } }>(
    '/v1/admin/launchbox/entries/:launchboxGameId/candidates',
    readConfig,
    async (request, reply) => {
      if (!isAuthorized(request, reply)) {
        return;
      }
      const launchboxGameId = request.params.launchboxGameId.trim();
      const query = (request.query ?? {}) as ListQuery;
      const result =
        launchboxGameId.length > 0 && launchboxGameId.length <= 200
          ? await listLaunchboxCandidateGames(pool, launchboxGameId, {
              search: parseSearch(query.search),
              limit: parseLimit(query.limit, DEFAULT_CANDIDATE_LIMIT),
            })
          : null;
      if (!result) {
        reply.code(404).send({ error: 'No active LaunchBox entry with that id.' });
        return;
      }
      reply.send(result);
    }
  );

  app.get<{ Params: { igdbGameId: string; platformIgdbId: string } }>(
    '/v1/admin/launchbox/games/:igdbGameId/:platformIgdbId/candidates',
    readConfig,
    async (request, reply) => {
      if (!isAuthorized(request, reply)) {
        return;
      }
      const { igdbGameId, platformIgdbId } = request.params;
      const platform = /^\d{1,9}$/.test(platformIgdbId) ? Number.parseInt(platformIgdbId, 10) : 0;
      const query = (request.query ?? {}) as ListQuery;
      const result =
        /^\d{1,20}$/.test(igdbGameId) && platform > 0
          ? await listLaunchboxCandidateEntries(
              pool,
              { igdbGameId, platformIgdbId: platform },
              {
                search: parseSearch(query.search),
                limit: parseLimit(query.limit, DEFAULT_CANDIDATE_LIMIT),
              }
            )
          : null;
      if (!result) {
        reply.code(404).send({ error: 'No Collection game with that id and platform.' });
        return;
      }
      reply.send(result);
    }
  );

  app.post('/v1/admin/launchbox/matches', routeConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    const body = (request.body ?? {}) as MatchBody;
    const pair = parsePair(body);
    const decision = DECISIONS.find((value) => value === body.decision);
    if (!pair || !decision) {
      reply.code(400).send({
        error:
          'igdbGameId, platformIgdbId, launchboxGameId and decision (confirmed or rejected) are required.',
      });
      return;
    }

    try {
      const target = await setLaunchboxMatchDecision(pool, pair, decision);
      reply.send({ ok: true, decision, ...target });
    } catch (error) {
      sendDecisionError(reply, error);
    }
  });

  app.delete('/v1/admin/launchbox/matches', routeConfig, async (request, reply) => {
    if (!isAuthorized(request, reply)) {
      return;
    }
    const pair = parsePair(request.body ?? {});
    if (!pair) {
      reply
        .code(400)
        .send({ error: 'igdbGameId, platformIgdbId and launchboxGameId are required.' });
      return;
    }
    const cleared = await clearLaunchboxMatchDecision(pool, pair);
    reply.send({ ok: true, cleared });
  });
}

function parsePair(body: MatchBody): LaunchboxMatchPair | null {
  const igdbGameId = typeof body.igdbGameId === 'string' ? body.igdbGameId.trim() : '';
  const platformIgdbId = body.platformIgdbId;
  const launchboxGameId =
    typeof body.launchboxGameId === 'string' ? body.launchboxGameId.trim() : '';
  if (
    !/^\d+$/.test(igdbGameId) ||
    typeof platformIgdbId !== 'number' ||
    !Number.isInteger(platformIgdbId) ||
    platformIgdbId <= 0 ||
    platformIgdbId > 2_147_483_647 ||
    launchboxGameId.length === 0 ||
    launchboxGameId.length > 200
  ) {
    return null;
  }
  return { igdbGameId, platformIgdbId, launchboxGameId };
}

function parseListQuery(query: unknown): { limit: number; excludePlatformIds: number[] } {
  const { limit, excludePlatformIds } = (query ?? {}) as ListQuery;
  return {
    limit: parseLimit(limit, DEFAULT_LIST_LIMIT),
    excludePlatformIds: parsePlatformIds(excludePlatformIds),
  };
}

function parseLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, MAX_LIST_LIMIT) : fallback;
}

/** A comma-separated list of platform ids; anything that isn't a positive integer is dropped. */
function parsePlatformIds(value: unknown): number[] {
  if (typeof value !== 'string') {
    return [];
  }
  const ids = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d{1,9}$/.test(part))
    .map((part) => Number.parseInt(part, 10))
    .filter((id) => id > 0);
  return [...new Set(ids)];
}

function parseSearch(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_SEARCH_LENGTH) : '';
}

function sendDecisionError(reply: FastifyReply, error: unknown): void {
  if (error instanceof LaunchboxDecisionError) {
    reply.code(400).send({ error: error.message });
    return;
  }
  throw error;
}

function isAuthorized(request: FastifyRequest, reply: FastifyReply): boolean {
  const authorized = isAuthorizedMutatingRequest({
    requireAuth: config.requireAuth,
    apiToken: config.apiToken,
    clientWriteTokens: config.clientWriteTokens,
    authorizationHeader: request.headers.authorization,
    clientWriteTokenHeader: request.headers[CLIENT_WRITE_TOKEN_HEADER_NAME],
  });
  if (!authorized) {
    reply.code(401).send({ error: 'Unauthorized' });
  }
  return authorized;
}
