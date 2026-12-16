export interface McpConfig {
  /** Base URL of the game-shelf API, without a trailing slash (for example https://host/api). */
  apiBaseUrl: string;
  /** The app's client token, sent as X-Game-Shelf-Client-Token. Only used to read the sync log. */
  clientToken: string;
  requestTimeoutMs: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export function readConfig(env: Record<string, string | undefined>): McpConfig {
  const rawUrl = (env['GAME_SHELF_API_URL'] ?? '').trim();
  const clientToken = (env['GAME_SHELF_CLIENT_TOKEN'] ?? '').trim();

  if (!rawUrl) {
    throw new Error(
      'GAME_SHELF_API_URL is required (the API base URL, for example https://host/api).'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('GAME_SHELF_API_URL must be an absolute http(s) URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GAME_SHELF_API_URL must be an absolute http(s) URL.');
  }

  if (!clientToken) {
    throw new Error('GAME_SHELF_CLIENT_TOKEN is required to read the library sync log.');
  }

  const rawTimeout = Number.parseInt(env['GAME_SHELF_REQUEST_TIMEOUT_MS'] ?? '', 10);

  return {
    apiBaseUrl: rawUrl.replace(/\/+$/, ''),
    clientToken,
    requestTimeoutMs:
      Number.isInteger(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_REQUEST_TIMEOUT_MS,
  };
}
