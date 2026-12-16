import type { SyncChange } from './api-client.js';

let nextEventId = 1;

export function gameChange(
  payload: Record<string, unknown>,
  options: { operation?: string; at?: string } = {}
): SyncChange {
  const eventId = String(nextEventId);
  nextEventId += 1;
  return {
    eventId,
    entityType: 'game',
    operation: options.operation ?? 'upsert',
    payload: {
      igdbGameId: '1',
      platformIgdbId: 6,
      title: 'Game',
      platform: 'PC',
      listType: 'collection',
      ...payload,
    },
    serverTimestamp: options.at ?? '2026-12-01T00:00:00.000Z',
  };
}

export function tagChange(payload: Record<string, unknown>, operation = 'upsert'): SyncChange {
  const eventId = String(nextEventId);
  nextEventId += 1;
  return {
    eventId,
    entityType: 'tag',
    operation,
    payload,
    serverTimestamp: '2026-12-01T00:00:00.000Z',
  };
}

/** A sync source that serves the given changes in pages, the way /v1/sync/pull does. */
export function pagedSource(
  changes: SyncChange[],
  pageSize = 2
): {
  pullSync: (cursor: string) => Promise<{ cursor: string; changes: SyncChange[] }>;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    pullSync: (cursor: string) => {
      calls.push(cursor);
      const start = Number(cursor);
      const page = changes.slice(start, start + pageSize);
      return Promise.resolve({ cursor: String(start + page.length), changes: page });
    },
  };
}
