// Statuses a bot-protection layer answers with. Other failures (404, 500) stay the site's own
// and are left to the scraper's normal handling.
const BLOCK_STATUSES = new Set([403, 429, 503]);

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
 * Why a response looks like a block, or null when it doesn't. Cloudflare marks its challenge
 * responses with `cf-mitigated`, whatever the status; without it, only block statuses count.
 * `headers` uses lower-case keys, as Playwright's `response.headers()` returns them.
 */
export function describeBlockedResponse(status, headers) {
  const mitigated = typeof headers?.['cf-mitigated'] === 'string' ? headers['cf-mitigated'] : '';
  if (mitigated) {
    return `${String(status)} (blocked by Cloudflare: ${mitigated})`;
  }
  if (BLOCK_STATUSES.has(status)) {
    return `${String(status)} (likely blocked)`;
  }
  return null;
}

/**
 * Throws ScraperBlockedError when a Playwright navigation response looks like a block. A null
 * response (same-document navigation) has nothing to check.
 */
export function assertNotBlocked(response, url, source) {
  if (!response) {
    return;
  }
  const reason = describeBlockedResponse(response.status(), response.headers());
  if (reason) {
    throw new ScraperBlockedError(`${source}: ${reason} for ${url}`);
  }
}
