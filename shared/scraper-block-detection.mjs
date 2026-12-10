// Statuses a bot-protection layer answers a page navigation with. A bare 503 is left out: it
// usually means the site is down, which is a fault, not a block. Cloudflare's `cf-mitigated`
// header marks a block at any status.
const BLOCK_STATUSES = new Set([403, 429]);

/**
 * Thrown when the site refused the scraper. The route turns it into a 502, so the API sees a
 * failed fetch and retries later, instead of a clean "no match" that marks the game as checked.
 */
export class ScraperBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScraperBlockedError';
  }
}

/**
 * Why a response looks like a block, or null when it doesn't. `headers` uses lower-case keys, as
 * Playwright's `response.headers()` returns them.
 *
 * `subRequest` is for a page's own fetch/XHR calls: those can fail on their own (a logged-out
 * user call, ads), so only `cf-mitigated` counts there, never the status alone.
 */
export function describeBlockedResponse(status, headers, { subRequest = false } = {}) {
  const mitigated = typeof headers?.['cf-mitigated'] === 'string' ? headers['cf-mitigated'] : '';
  if (mitigated) {
    return `${String(status)} (blocked by Cloudflare: ${mitigated})`;
  }
  if (!subRequest && BLOCK_STATUSES.has(status)) {
    return `${String(status)} (likely blocked)`;
  }
  return null;
}

/**
 * Remembers the first block a search runs into, without stopping it: a fallback (another page,
 * another title variant) may still find results. `throwIfNothingFound` then fails the search
 * only when it found nothing at all, so a block never hides a match and never reads as "no match".
 */
export function createBlockTracker(source) {
  let reason = null;

  return {
    /**
     * Records a Playwright response and returns whether it was a block. A null response
     * (same-document navigation) has nothing to check.
     */
    noteResponse(response, url, options) {
      if (!response) {
        return false;
      }
      const blocked = describeBlockedResponse(response.status(), response.headers(), options);
      if (blocked === null) {
        return false;
      }
      reason ??= `${blocked} for ${url}`;
      return true;
    },
    throwIfNothingFound(foundCount) {
      if (foundCount === 0 && reason !== null) {
        throw new ScraperBlockedError(`${source}: ${reason}`);
      }
    },
  };
}
