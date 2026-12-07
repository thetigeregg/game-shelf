import { parseHttpUrl, sanitizeExternalHttpUrlString } from './url-host.util';

const IGDB_HOST = 'images.igdb.com';
const THE_GAMES_DB_HOST = 'cdn.thegamesdb.net';
const IGDB_PATH_PREFIX = '/igdb/image/upload/';
const THE_GAMES_DB_PATH_PREFIX = '/images/';

function normalizeApiBaseUrl(apiBaseUrl: string): string {
  return apiBaseUrl.trim().replace(/\/+$/, '');
}

export function normalizeImageSourceUrl(source: string | null | undefined): string | null {
  const normalized = typeof source === 'string' ? source.trim() : '';

  if (normalized.length === 0) {
    return null;
  }

  if (isDataOrBlobUrl(normalized)) {
    return normalized;
  }

  // Only allow the specific form produced by Capacitor.convertFileSrc().
  if (normalized.startsWith('capacitor://localhost/_capacitor_file_/')) {
    return normalized;
  }

  if (normalized.startsWith('//') || /^https?:\/\//i.test(normalized)) {
    return sanitizeExternalHttpUrlString(normalized);
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized)) {
    return null;
  }

  return normalized;
}

export function withIgdbRetinaVariant(url: string): string {
  return url.replace(
    /(\/igdb\/image\/upload\/)(t_[^/]+)(\/)/,
    (_match, prefix: string, sizeToken: string, suffix: string) => {
      if (sizeToken.endsWith('_2x')) {
        return `${prefix}${sizeToken}${suffix}`;
      }

      return `${prefix}${sizeToken}_2x${suffix}`;
    }
  );
}

export function buildProxyImageUrl(sourceUrl: string, apiBaseUrl: string): string {
  const proxyEligibleUrl = toProxyEligibleImageUrl(sourceUrl);

  if (!proxyEligibleUrl) {
    return sourceUrl;
  }

  const normalizedBaseUrl = normalizeApiBaseUrl(apiBaseUrl);

  return `${normalizedBaseUrl}/v1/images/proxy?url=${encodeURIComponent(proxyEligibleUrl)}`;
}

export function isTheGamesDbCdnUrl(sourceUrl: string): boolean {
  const parsed = parseHttpUrl(sourceUrl);

  return parsed !== null && parsed.hostname.toLowerCase() === THE_GAMES_DB_HOST;
}

/**
 * Picks the size to render in rows and tiles: retina from IGDB, and from TheGamesDB small box
 * art (150px wide) for rows, or medium (720px) for wider tiles like More Like This, where small
 * art looks blurry.
 */
export function toThumbSourceUrl(normalizedUrl: string, size: 'row' | 'tile' = 'row'): string {
  if (normalizedUrl.includes('cdn.thegamesdb.net/images/')) {
    return normalizedUrl.replace(
      /\/images\/(?:original|large|medium|small)\//,
      size === 'tile' ? '/images/medium/' : '/images/small/'
    );
  }

  return withIgdbRetinaVariant(normalizedUrl);
}

/**
 * URL to put in a row or tile <img>. TheGamesDB's CDN rejects image requests without a
 * referrer, which is how the iOS app sends them, so its covers go through our proxy.
 */
export function buildThumbImageUrl(
  source: string | null | undefined,
  apiBaseUrl: string,
  size: 'row' | 'tile' = 'row'
): string | null {
  // Uploaded covers can be 1 MB data URLs and rows ask on every change detection, so skip
  // anything that scans the whole string.
  if (source && /^(?:data|blob):/i.test(source)) {
    return source;
  }

  const normalized = normalizeImageSourceUrl(source);

  if (!normalized) {
    return null;
  }

  const thumbUrl = toThumbSourceUrl(normalized, size);

  return isTheGamesDbCdnUrl(thumbUrl) ? buildProxyImageUrl(thumbUrl, apiBaseUrl) : thumbUrl;
}

export function toProxyEligibleImageUrl(sourceUrl: string): string | null {
  const parsed = parseHttpUrl(sourceUrl);

  if (!parsed || parsed.protocol !== 'https:') {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isTheGamesDb =
    hostname === THE_GAMES_DB_HOST && parsed.pathname.startsWith(THE_GAMES_DB_PATH_PREFIX);
  const isIgdb = hostname === IGDB_HOST && parsed.pathname.startsWith(IGDB_PATH_PREFIX);

  if (!isTheGamesDb && !isIgdb) {
    return null;
  }

  return parsed.toString();
}

export function isDataOrBlobUrl(url: string): boolean {
  const normalized = url.trim().toLowerCase();

  return normalized.startsWith('data:') || normalized.startsWith('blob:');
}
