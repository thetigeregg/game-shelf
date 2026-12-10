import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { installSingleLineConsole } from './single-line-console.mjs';
import {
  ScraperBlockedError,
  assertNotBlocked,
  describeBlockedResponse,
} from './block-detection.mjs';

function readEnvOrFile(name) {
  const filePath = String(process.env[`${name}_FILE`] ?? '').trim();
  const resolved = filePath.length > 0 ? filePath : `/run/secrets/${name.toLowerCase()}`;
  if (fs.existsSync(resolved)) {
    try {
      return fs.readFileSync(resolved, 'utf8').trim();
    } catch (error) {
      throw new Error(
        `Failed to read configuration secret for "${name}" from path "${resolved}": ${error.message}`
      );
    }
  }
  return '';
}

const app = express();
const port = Number.parseInt(process.env.PORT ?? '8788', 10);
const apiToken = readEnvOrFile('HLTB_SCRAPER_TOKEN');
const browserTimeoutMs = Number.parseInt(process.env.HLTB_SCRAPER_TIMEOUT_MS ?? '25000', 10);
const browserIdleTtlMs = Number.parseInt(process.env.HLTB_SCRAPER_BROWSER_IDLE_MS ?? '30000', 10);
const debugLogsEnabled = String(process.env.DEBUG_HLTB_SCRAPER_LOGS ?? '').toLowerCase() === 'true';
let sharedBrowser = null;
let sharedBrowserPromise = null;
let browserIdleTimer = null;
const entrypointPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
const modulePath = path.resolve(fileURLToPath(import.meta.url));
const isMainModule = entrypointPath === modulePath;

installSingleLineConsole();

function normalizeSearchQuery(req) {
  return String(req.query.q ?? '').trim();
}

function normalizeReleaseYearQuery(req) {
  const raw = String(req.query.releaseYear ?? '').trim();

  if (!/^\d{4}$/.test(raw)) {
    return null;
  }

  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 1970 && parsed <= 2100 ? parsed : null;
}

function normalizePlatform(req) {
  return String(req.query.platform ?? '').trim();
}

function normalizeIncludeCandidates(req) {
  const raw = String(req.query.includeCandidates ?? '')
    .trim()
    .toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

function normalizeTitle(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSearchTitleVariants(title) {
  const base = String(title ?? '').trim();

  if (base.length === 0) {
    return [];
  }

  const normalized = normalizeTitle(base);
  const titleCaseNormalized = normalized
    .split(' ')
    .filter(Boolean)
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1))
    .join(' ');

  return [...new Set([base, titleCaseNormalized].filter((value) => value.length > 0))];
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
  const expected = normalizeTitle(expectedTitle);
  const candidate = normalizeTitle(candidateTitle);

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

function normalizeHours(minutesValue) {
  const numeric =
    typeof minutesValue === 'number' ? minutesValue : Number.parseFloat(String(minutesValue ?? ''));

  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }

  return Math.round((numeric / 3600) * 10) / 10;
}

function firstPositiveHours(...values) {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value;
    }
  }

  return null;
}

function normalizeReleaseYear(value) {
  const numeric = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);

  if (!Number.isInteger(numeric) || numeric <= 0) {
    return null;
  }

  if (numeric >= 1970 && numeric <= 2100) {
    return numeric;
  }

  const asDate = new Date(numeric * 1000);
  const year = asDate.getUTCFullYear();
  return Number.isInteger(year) && year >= 1970 && year <= 2100 ? year : null;
}

function normalizePlatformText(value) {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.join(' ');
  }

  return '';
}

function normalizeImageUrl(value) {
  const normalized = String(value ?? '').trim();

  if (normalized.length === 0) {
    return null;
  }

  if (normalized.startsWith('//')) {
    return `https:${normalized}`;
  }

  if (normalized.startsWith('/')) {
    return `https://howlongtobeat.com${normalized}`;
  }

  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    return normalized;
  }

  if (/^[^/?#]+\.(?:png|jpe?g|webp|gif)$/i.test(normalized)) {
    return `https://howlongtobeat.com/games/${normalized}`;
  }

  return null;
}

function normalizeGameId(value) {
  const numeric =
    typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

function normalizeGameUrl(value, fallbackGameId = null) {
  const normalized = String(value ?? '').trim();

  if (normalized.length > 0) {
    if (normalized.startsWith('//')) {
      return `https:${normalized}`;
    }

    if (normalized.startsWith('/')) {
      return `https://howlongtobeat.com${normalized}`;
    }

    if (normalized.startsWith('http://')) {
      return `https://${normalized.slice('http://'.length)}`;
    }

    if (normalized.startsWith('https://')) {
      return normalized;
    }
  }

  return fallbackGameId !== null
    ? `https://howlongtobeat.com/game/${String(fallbackGameId)}`
    : null;
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return null;
  }

  const title =
    typeof entry.game_name === 'string' && entry.game_name.trim().length > 0
      ? entry.game_name.trim()
      : typeof entry.name === 'string'
        ? entry.name.trim()
        : '';

  if (!title) {
    return null;
  }

  const hltbGameId = normalizeGameId(entry.game_id ?? entry.gameId ?? entry.id ?? null);
  const mainHours = normalizeHours(entry.main);
  const mainExtraHours = firstPositiveHours(
    normalizeHours(entry.mainPlus),
    normalizeHours(entry.mainExtra)
  );
  const completionistHours = normalizeHours(entry.completionist);
  const soloHours = firstPositiveHours(normalizeHours(entry.solo), normalizeHours(entry.comp_main));
  const coOpHours = firstPositiveHours(
    normalizeHours(entry.coOp),
    normalizeHours(entry.co_op),
    normalizeHours(entry.coop),
    normalizeHours(entry.invested_co)
  );
  const vsHours = firstPositiveHours(normalizeHours(entry.vs), normalizeHours(entry.invested_mp));
  const normalizedMainHours = firstPositiveHours(
    normalizeHours(entry.comp_main),
    mainHours,
    soloHours,
    coOpHours,
    vsHours
  );
  const normalizedMainExtraHours = firstPositiveHours(
    normalizeHours(entry.comp_plus),
    mainExtraHours
  );
  const normalizedCompletionistHours = firstPositiveHours(
    normalizeHours(entry.comp_100),
    completionistHours
  );
  const normalized = {
    title,
    releaseYear: normalizeReleaseYear(
      entry.release_world ?? entry.release_na ?? entry.release_eu ?? entry.release_jp
    ),
    platformText: normalizePlatformText(
      entry.profile_platform ?? entry.platform ?? entry.profile_platforms ?? entry.platforms
    ),
    hltbGameId,
    hltbUrl: normalizeGameUrl(entry.game_url ?? entry.gameUrl ?? entry.url ?? null, hltbGameId),
    imageUrl: normalizeImageUrl(
      entry.game_image ?? entry.image_url ?? entry.image ?? entry.cover_url ?? entry.cover
    ),
    ...(mainHours !== null ? { main: mainHours } : {}),
    ...(mainExtraHours !== null ? { mainPlus: mainExtraHours } : {}),
    ...(completionistHours !== null ? { completionist: completionistHours } : {}),
    ...(soloHours !== null ? { solo: soloHours } : {}),
    ...(coOpHours !== null ? { coOp: coOpHours } : {}),
    ...(vsHours !== null ? { vs: vsHours } : {}),
    hltbMainHours: normalizedMainHours,
    hltbMainExtraHours: normalizedMainExtraHours,
    hltbCompletionistHours: normalizedCompletionistHours,
  };

  if (
    normalized.hltbMainHours === null &&
    normalized.hltbMainExtraHours === null &&
    normalized.hltbCompletionistHours === null
  ) {
    return null;
  }

  return normalized;
}

function filterEntriesByTitle(entries, expectedTitle) {
  return entries.filter((entry) => {
    const normalized = normalizeEntry(entry);

    if (!normalized) {
      return false;
    }

    return getTitleSimilarityScore(expectedTitle, normalized.title) >= 20;
  });
}

function collectCandidateEntriesFromUnknown(value, sink, depth = 0) {
  if (depth > 12 || !value) {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectCandidateEntriesFromUnknown(item, sink, depth + 1));
    return;
  }

  if (typeof value !== 'object') {
    return;
  }

  const normalized = normalizeEntry(value);

  if (normalized) {
    sink.push(value);
  }

  Object.values(value).forEach((nested) => {
    collectCandidateEntriesFromUnknown(nested, sink, depth + 1);
  });
}

async function collectCandidatesFromNextData(page, sink) {
  const before = sink.length;
  const currentUrl = page.url();
  const isSearchUrl = (() => {
    try {
      const parsed = new URL(currentUrl);
      return parsed.pathname.startsWith('/search');
    } catch {
      return false;
    }
  })();

  try {
    const nextData = await page.evaluate(() => {
      return typeof window !== 'undefined' && typeof window.__NEXT_DATA__ !== 'undefined'
        ? window.__NEXT_DATA__
        : null;
    });

    const nextDataPage = typeof nextData?.page === 'string' ? nextData.page : '';
    const isSearchNextData = nextDataPage.includes('search');

    if (nextData && (isSearchUrl || isSearchNextData)) {
      collectCandidateEntriesFromUnknown(nextData, sink);
    }
  } catch {
    // Ignore page evaluation failures.
  }

  const added = sink.length - before;
  const sampleTitles = sink
    .slice(before, before + 5)
    .map((entry) => normalizeEntry(entry)?.title)
    .filter(Boolean);

  return { added, sampleTitles };
}

function findBestMatch(entries, expectedTitle, expectedReleaseYear, expectedPlatform) {
  const normalizedExpectedPlatform = normalizeTitle(expectedPlatform);
  const rankedCandidates = rankCandidateEntries(
    entries,
    expectedTitle,
    expectedReleaseYear,
    normalizedExpectedPlatform
  );
  const best = rankedCandidates[0] ?? null;

  if (!best) {
    return null;
  }

  return {
    hltbMainHours: best.hltbMainHours,
    hltbMainExtraHours: best.hltbMainExtraHours,
    hltbCompletionistHours: best.hltbCompletionistHours,
    ...(best.hltbGameId !== null ? { hltbGameId: best.hltbGameId } : {}),
    ...(best.hltbUrl !== null ? { hltbUrl: best.hltbUrl } : {}),
  };
}

function rankCandidateEntries(
  entries,
  expectedTitle,
  expectedReleaseYear,
  normalizedExpectedPlatform
) {
  const ranked = [];

  for (const entry of entries) {
    const normalized = normalizeEntry(entry);

    if (!normalized) {
      continue;
    }

    const titleScore = getTitleSimilarityScore(expectedTitle, normalized.title);

    if (!Number.isFinite(titleScore) || titleScore < 20) {
      continue;
    }

    let score = titleScore * 100;

    if (normalizeTitle(expectedTitle) === normalizeTitle(normalized.title)) {
      score += 100;
    }

    if (expectedReleaseYear && normalized.releaseYear) {
      const diff = Math.abs(expectedReleaseYear - normalized.releaseYear);

      if (diff === 0) {
        score += 70;
      } else if (diff === 1) {
        score += 30;
      } else if (diff === 2) {
        score += 10;
      }
    }

    if (normalizedExpectedPlatform.length > 0) {
      const normalizedPlatformText = normalizeTitle(normalized.platformText);

      if (normalizedPlatformText.includes(normalizedExpectedPlatform)) {
        score += 40;
      }
    }

    ranked.push({
      score,
      title: normalized.title,
      releaseYear: normalized.releaseYear,
      platform: normalized.platformText.trim() || null,
      ...(normalized.hltbGameId !== null ? { hltbGameId: normalized.hltbGameId } : {}),
      ...(normalized.hltbUrl !== null ? { hltbUrl: normalized.hltbUrl } : {}),
      imageUrl: normalized.imageUrl,
      ...(typeof normalized.main === 'number' ? { main: normalized.main } : {}),
      ...(typeof normalized.mainPlus === 'number' ? { mainPlus: normalized.mainPlus } : {}),
      ...(typeof normalized.completionist === 'number'
        ? { completionist: normalized.completionist }
        : {}),
      ...(typeof normalized.solo === 'number' ? { solo: normalized.solo } : {}),
      ...(typeof normalized.coOp === 'number' ? { coOp: normalized.coOp } : {}),
      ...(typeof normalized.vs === 'number' ? { vs: normalized.vs } : {}),
      hltbMainHours: normalized.hltbMainHours,
      hltbMainExtraHours: normalized.hltbMainExtraHours,
      hltbCompletionistHours: normalized.hltbCompletionistHours,
    });
  }

  return ranked
    .sort((left, right) => right.score - left.score)
    .filter((candidate, index, all) => {
      return (
        all.findIndex(
          (entry) =>
            entry.title === candidate.title &&
            entry.releaseYear === candidate.releaseYear &&
            entry.platform === candidate.platform &&
            entry.hltbGameId === candidate.hltbGameId &&
            entry.hltbUrl === candidate.hltbUrl
        ) === index
      );
    })
    .slice(0, 12)
    .map(({ score: _score, ...candidate }) => candidate);
}

async function searchHltbInBrowser(page, title, releaseYear, platform) {
  const capturedEntries = [];
  const networkEvents = [];
  // First block seen on a search request or page. Only fails the search when nothing was captured.
  let blockedReason = null;
  const noteBlocked = (status, headers, url) => {
    const reason = describeBlockedResponse(status, headers);
    if (reason && blockedReason === null) {
      blockedReason = `${reason} for ${url}`;
    }
  };
  const responseListener = async (response) => {
    const request = response.request();
    const resourceType = request.resourceType();

    if (resourceType !== 'fetch' && resourceType !== 'xhr') {
      return;
    }

    const url = response.url();
    const status = response.status();
    const contentType = String(response.headers()['content-type'] ?? '');
    let candidatesAdded = 0;

    // Ignore non-search JSON payloads (ads, telemetry, and misc homepage data).
    let shouldParsePayload = false;
    try {
      const parsedUrl = new URL(url);
      const hostname = parsedUrl.hostname.toLowerCase();
      const isHltbDomain =
        hostname === 'howlongtobeat.com' || hostname.endsWith('.howlongtobeat.com');
      const isLikelySearchPayload =
        parsedUrl.pathname.includes('/api/') ||
        parsedUrl.pathname.includes('/_next/data/') ||
        parsedUrl.pathname.includes('/search');
      shouldParsePayload = isHltbDomain && isLikelySearchPayload && status >= 200 && status < 300;
      if (isHltbDomain && isLikelySearchPayload) {
        noteBlocked(status, response.headers(), url);
      }
    } catch {
      shouldParsePayload = false;
    }

    if (shouldParsePayload && contentType.includes('application/json')) {
      try {
        const payload = await response.json();
        const before = capturedEntries.length;
        collectCandidateEntriesFromUnknown(payload, capturedEntries);
        candidatesAdded = capturedEntries.length - before;

        if (debugLogsEnabled && candidatesAdded > 0) {
          const sampleTitles = capturedEntries
            .slice(before, before + 5)
            .map((entry) => normalizeEntry(entry)?.title)
            .filter(Boolean);

          console.info('[hltb-scraper] candidate_batch', {
            source: 'network_json',
            url,
            status,
            candidatesAdded,
            sampleTitles,
          });
        }
      } catch {
        candidatesAdded = 0;
      }
    }

    networkEvents.push({ url, status, candidatesAdded });
  };

  try {
    // Load the shell first without collecting data so homepage preloads don't pollute candidates.
    const homeUrl = 'https://howlongtobeat.com/';
    const homeResponse = await page.goto(homeUrl, {
      waitUntil: 'domcontentloaded',
      timeout: browserTimeoutMs,
    });
    // A blocked shell has no search box, which would otherwise fall through to "no match".
    assertNotBlocked(homeResponse, homeUrl, 'HLTB');

    const searchInput = page.locator('input[name="site-search"]').first();

    if ((await searchInput.count()) > 0) {
      page.on('response', responseListener);
      await searchInput.fill(title);
      await searchInput.press('Enter');
      try {
        await page.waitForLoadState('networkidle', { timeout: 7000 });
      } catch {
        // Ignore timeout and continue with what we captured.
      }
      await page.waitForTimeout(1200);
      const nextDataBatch = await collectCandidatesFromNextData(page, capturedEntries);
      if (debugLogsEnabled && nextDataBatch.added > 0) {
        console.info('[hltb-scraper] candidate_batch', {
          source: 'next_data',
          url: page.url(),
          candidatesAdded: nextDataBatch.added,
          sampleTitles: nextDataBatch.sampleTitles,
        });
      }
      page.off('response', responseListener);
    }

    if (capturedEntries.length === 0) {
      const directUrls = [
        `https://howlongtobeat.com/search?q=${encodeURIComponent(title)}`,
        `https://howlongtobeat.com/?q=${encodeURIComponent(title)}`,
      ];

      for (const directUrl of directUrls) {
        page.on('response', responseListener);
        const directResponse = await page.goto(directUrl, {
          waitUntil: 'domcontentloaded',
          timeout: browserTimeoutMs,
        });
        if (directResponse) {
          noteBlocked(directResponse.status(), directResponse.headers(), directUrl);
        }
        try {
          await page.waitForLoadState('networkidle', { timeout: 5000 });
        } catch {
          // Ignore timeout and continue.
        }
        await page.waitForTimeout(1000);
        const nextDataBatch = await collectCandidatesFromNextData(page, capturedEntries);
        if (debugLogsEnabled && nextDataBatch.added > 0) {
          console.info('[hltb-scraper] candidate_batch', {
            source: 'next_data',
            url: page.url(),
            candidatesAdded: nextDataBatch.added,
            sampleTitles: nextDataBatch.sampleTitles,
          });
        }
        page.off('response', responseListener);

        if (capturedEntries.length > 0) {
          break;
        }
      }
    }

    if (capturedEntries.length === 0 && blockedReason !== null) {
      throw new ScraperBlockedError(`HLTB: ${blockedReason}`);
    }

    const relevantEntries = filterEntriesByTitle(capturedEntries, title);
    const entriesForMatch = relevantEntries;
    const item = findBestMatch(entriesForMatch, title, releaseYear, platform);
    const normalizedExpectedPlatform = normalizeTitle(platform);
    const candidates = rankCandidateEntries(
      entriesForMatch,
      title,
      releaseYear,
      normalizedExpectedPlatform
    );
    const sampledTimes = entriesForMatch.slice(0, 5).map((entry) => ({
      title:
        typeof entry?.game_name === 'string'
          ? entry.game_name
          : typeof entry?.name === 'string'
            ? entry.name
            : null,
      rawMain: entry?.comp_main ?? null,
      rawMainExtra: entry?.comp_plus ?? null,
      rawCompletionist: entry?.comp_100 ?? null,
      rawSolo: entry?.solo ?? null,
      rawCoOp: entry?.coOp ?? entry?.co_op ?? entry?.coop ?? entry?.invested_co ?? null,
      rawVs: entry?.vs ?? entry?.invested_mp ?? null,
      normalizedMain: normalizeHours(entry?.comp_main),
      normalizedMainExtra: normalizeHours(entry?.comp_plus),
      normalizedCompletionist: normalizeHours(entry?.comp_100),
      normalizedSolo: normalizeHours(entry?.solo),
      normalizedCoOp: firstPositiveHours(
        normalizeHours(entry?.coOp),
        normalizeHours(entry?.co_op),
        normalizeHours(entry?.coop),
        normalizeHours(entry?.invested_co)
      ),
      normalizedVs: firstPositiveHours(
        normalizeHours(entry?.vs),
        normalizeHours(entry?.invested_mp)
      ),
    }));
    const lastStatus =
      networkEvents.length > 0 ? networkEvents[networkEvents.length - 1].status : 0;

    if (debugLogsEnabled) {
      const relevantSampleTitles = relevantEntries
        .slice(0, 8)
        .map((entry) => normalizeEntry(entry)?.title)
        .filter(Boolean);

      console.info('[hltb-scraper] candidate_summary', {
        query: title,
        rawCandidates: capturedEntries.length,
        relevantCandidates: relevantEntries.length,
        relevantSampleTitles,
      });
    }

    return {
      item,
      candidates,
      diagnostic: {
        ok: entriesForMatch.length > 0,
        status: Number.isInteger(lastStatus) ? lastStatus : 0,
        candidates: entriesForMatch.length,
        rawCandidates: capturedEntries.length,
        finalUrl: page.url(),
        sampledTimes,
      },
    };
  } finally {
    page.off('response', responseListener);
  }
}

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/v1/hltb/search', async (req, res) => {
  if (apiToken.length > 0) {
    const authHeader = String(req.headers.authorization ?? '');
    const expectedHeader = `Bearer ${apiToken}`;

    if (authHeader !== expectedHeader) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }

  const query = normalizeSearchQuery(req);
  const releaseYear = normalizeReleaseYearQuery(req);
  const platform = normalizePlatform(req);
  const includeCandidates = normalizeIncludeCandidates(req);

  if (query.length < 2) {
    res.status(400).json({ error: 'Query must be at least 2 characters.' });
    return;
  }

  try {
    const titleVariants = buildSearchTitleVariants(query);

    const browser = await getSharedBrowser();
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    let item = null;
    let candidates = [];
    try {
      const page = await context.newPage();

      for (const variant of titleVariants) {
        const result = await searchHltbInBrowser(page, variant, releaseYear, platform);

        if (debugLogsEnabled) {
          console.info('[hltb-scraper] search_attempt', {
            query,
            variant,
            releaseYear,
            platform: platform || null,
            status: result.diagnostic.status,
            ok: result.diagnostic.ok,
            candidates: result.diagnostic.candidates,
            matched: result.item !== null,
            sampledTimes: result.diagnostic.sampledTimes,
            matchedItem: result.item,
            finalUrl: result.diagnostic.finalUrl,
          });
        }

        if (result.item !== null) {
          item = result.item;
          candidates = result.candidates;
          break;
        }
      }
    } finally {
      await context.close().catch(() => undefined);
      scheduleBrowserIdleClose();
    }

    res.json(includeCandidates ? { item, candidates } : { item });
  } catch (error) {
    console.error('[hltb-scraper] request_failed', {
      query,
      message: error instanceof Error ? error.message : String(error),
    });
    // The health check shows this message, so a block reads differently from a scraper fault.
    res.status(502).json({
      error:
        error instanceof ScraperBlockedError
          ? 'HLTB blocked the request.'
          : 'Unable to fetch HLTB data.',
    });
  }
});

if (isMainModule) {
  app.listen(port, () => {
    console.log(`[hltb-scraper] listening on http://localhost:${port}`);
  });
}

export const __testables = {
  normalizeHours,
  normalizeEntry,
  rankCandidateEntries,
  findBestMatch,
};

async function getSharedBrowser() {
  if (browserIdleTimer !== null) {
    clearTimeout(browserIdleTimer);
    browserIdleTimer = null;
  }

  if (sharedBrowser) {
    return sharedBrowser;
  }

  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium
      .launch({ headless: true })
      .then((browser) => {
        sharedBrowser = browser;
        sharedBrowserPromise = null;
        return browser;
      })
      .catch((error) => {
        sharedBrowserPromise = null;
        throw error;
      });
  }

  return sharedBrowserPromise;
}

function scheduleBrowserIdleClose() {
  if (browserIdleTimer !== null) {
    clearTimeout(browserIdleTimer);
  }

  browserIdleTimer = setTimeout(() => {
    closeSharedBrowser().catch((error) => {
      console.warn('[hltb-scraper] browser_close_failed', {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, browserIdleTtlMs);
}

async function closeSharedBrowser() {
  if (browserIdleTimer !== null) {
    clearTimeout(browserIdleTimer);
    browserIdleTimer = null;
  }

  if (!sharedBrowser) {
    return;
  }

  const browser = sharedBrowser;
  sharedBrowser = null;
  await browser.close();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    closeSharedBrowser()
      .catch(() => {
        // Ignore shutdown cleanup errors.
      })
      .finally(() => {
        process.exit(0);
      });
  });
}
