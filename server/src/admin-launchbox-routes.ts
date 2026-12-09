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
import { applyRouteRateLimit } from './rate-limit.js';
import { CLIENT_WRITE_TOKEN_HEADER_NAME, isAuthorizedMutatingRequest } from './request-security.js';

interface MatchBody {
  igdbGameId?: unknown;
  platformIgdbId?: unknown;
  launchboxGameId?: unknown;
  decision?: unknown;
}

const DECISIONS: readonly LaunchboxMatchDecision[] = ['confirmed', 'rejected'];

/**
 * Records LaunchBox match decisions from the app, e.g. "not this copy" (a rejection). Both
 * routes rewrite the game's `sourceCopies` before replying, so devices pick it up on next sync.
 */
export function registerAdminLaunchboxRoutes(app: FastifyInstance, pool: Pool): void {
  const routeConfig = { config: { rateLimit: applyRouteRateLimit('admin_mutation').rateLimit } };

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
