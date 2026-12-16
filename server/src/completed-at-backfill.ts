// One-time backfill of games' completedAt from an archived pg_dump of sync_events, taken before
// sync log compaction removed the status history. Two steps:
//   extract: replay each game's status changes from the dump, as the app would have stamped them
//   plan:    match those dates against the current games, filling only dates the archive proves

/** Completion dates replayed from the archive, keyed by `igdbGameId::platformIgdbId`. */
export interface CompletionArchive {
  maxEventId: number;
  games: Record<string, { status: string | null; completedAt: string | null }>;
}

interface ArchivedEvent {
  eventId: number;
  operation: string;
  status: string | null;
  serverTimestamp: string;
}

/**
 * Adding, importing or rematching a game writes it in steps (the game, then its status), each its
 * own sync event. A status that turns Completed this soon after the game appeared came from such
 * a write, not from finishing the game, so it proves no date.
 */
export const UNPROVEN_COMPLETION_WINDOW_MS = 2 * 60 * 1000;

const SYNC_EVENTS_COPY = /^COPY public\.sync_events \(([^)]+)\) FROM stdin;$/;

/** Unescapes one column of pg_dump's COPY text format; `\N` is NULL. */
export function unescapeCopyValue(raw: string): string | null {
  if (raw === '\\N') {
    return null;
  }
  return raw.replace(/\\(?:([0-7]{1,3})|x([0-9a-fA-F]{1,2})|(.))/g, (_, octal, hex, char) => {
    if (typeof octal === 'string') {
      return String.fromCharCode(parseInt(octal, 8));
    }
    if (typeof hex === 'string') {
      return String.fromCharCode(parseInt(hex, 16));
    }
    const escapes: Record<string, string> = {
      b: '\b',
      f: '\f',
      n: '\n',
      r: '\r',
      t: '\t',
      v: '\v',
    };
    return escapes[char as string] ?? (char as string);
  });
}

/** Postgres text timestamps ("2026-03-01 10:00:00.12+00") as ISO strings. */
export function toIsoTimestamp(value: string): string | null {
  const normalized = value
    .trim()
    .replace(' ', 'T')
    .replace(/([+-]\d{2})$/, '$1:00');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function readStatus(payloadText: string | null): string | null {
  if (payloadText === null) {
    return null;
  }
  try {
    const payload = JSON.parse(payloadText) as unknown;
    const status =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)['status']
        : null;
    return typeof status === 'string' && status.length > 0 ? status : null;
  } catch {
    return null;
  }
}

/**
 * The app's rule (resolveCompletedAt in local-game-repository.ts): completing stamps the date,
 * Replay keeps it, any other status clears it.
 */
export function nextCompletedAt(
  previousStatus: string | null,
  previousCompletedAt: string | null,
  nextStatus: string | null,
  at: string
): string | null {
  if (nextStatus === 'completed') {
    return previousStatus === 'completed' ? previousCompletedAt : at;
  }
  return nextStatus === 'replay' ? previousCompletedAt : null;
}

/** Reads the dump line by line and replays every game's status history. */
export async function extractCompletionArchive(
  lines: AsyncIterable<string> | Iterable<string>
): Promise<CompletionArchive> {
  const eventsByKey = new Map<string, ArchivedEvent[]>();
  let columns: string[] | null = null;
  let maxEventId = 0;

  for await (const line of lines) {
    if (columns === null) {
      const header = SYNC_EVENTS_COPY.exec(line);
      if (header?.[1]) {
        columns = header[1].split(',').map((column) => column.trim());
      }
      continue;
    }
    if (line === '\\.') {
      columns = null;
      continue;
    }
    const values = line.split('\t').map(unescapeCopyValue);
    const row = Object.fromEntries(columns.map((column, index) => [column, values[index] ?? null]));
    const eventId = Number(row['event_id']);
    if (!Number.isSafeInteger(eventId)) {
      continue;
    }
    maxEventId = Math.max(maxEventId, eventId);
    const entityKey = row['entity_key'];
    const serverTimestamp = toIsoTimestamp(row['server_timestamp'] ?? '');
    if (row['entity_type'] !== 'game' || !entityKey || !serverTimestamp) {
      continue;
    }
    const operation = row['operation'] ?? '';
    const events = eventsByKey.get(entityKey) ?? [];
    events.push({
      eventId,
      operation,
      status: operation === 'delete' ? null : readStatus(row['payload'] ?? null),
      serverTimestamp,
    });
    eventsByKey.set(entityKey, events);
  }

  const games: CompletionArchive['games'] = {};
  for (const [key, events] of eventsByKey) {
    events.sort((left, right) => left.eventId - right.eventId);
    let present = false;
    let appearedAt = 0;
    let status: string | null = null;
    let completedAt: string | null = null;
    for (const event of events) {
      if (event.operation === 'delete') {
        present = false;
        status = null;
        completedAt = null;
      } else if (!present) {
        // The first event shows the status but not when it was set: a completion that predates
        // the log has no proven date.
        present = true;
        appearedAt = Date.parse(event.serverTimestamp);
        status = event.status;
        completedAt = null;
      } else {
        const next: string | null = nextCompletedAt(
          status,
          completedAt,
          event.status,
          event.serverTimestamp
        );
        const stampedNow: boolean = next === event.serverTimestamp && next !== completedAt;
        completedAt =
          stampedNow &&
          Date.parse(event.serverTimestamp) - appearedAt < UNPROVEN_COMPLETION_WINDOW_MS
            ? null
            : next;
        status = event.status;
      }
    }
    if (present) {
      games[key] = { status, completedAt };
    }
  }

  return { maxEventId, games };
}

export interface CurrentGame {
  igdbGameId: string;
  platformIgdbId: number;
  payload: Record<string, unknown>;
}

export type BackfillSkipReason =
  'alreadyDated' | 'notInArchive' | 'statusChangedSinceArchive' | 'completedBeforeLog';

export interface BackfillPlan {
  updates: { igdbGameId: string; platformIgdbId: number; title: string; completedAt: string }[];
  skipped: Record<BackfillSkipReason, { title: string; status: string }[]>;
}

/** Games to date: Completed or Replay now, undated, with the same status the archive ended on. */
export function planCompletedAtBackfill(
  archive: CompletionArchive,
  currentGames: readonly CurrentGame[]
): BackfillPlan {
  const plan: BackfillPlan = {
    updates: [],
    skipped: {
      alreadyDated: [],
      notInArchive: [],
      statusChangedSinceArchive: [],
      completedBeforeLog: [],
    },
  };

  for (const game of currentGames) {
    const status = game.payload['status'];
    if (status !== 'completed' && status !== 'replay') {
      continue;
    }
    const titleValue = game.payload['customTitle'] ?? game.payload['title'];
    const title = typeof titleValue === 'string' && titleValue ? titleValue : game.igdbGameId;
    const completedAt = game.payload['completedAt'];
    if (typeof completedAt === 'string' && completedAt.length > 0) {
      plan.skipped.alreadyDated.push({ title, status });
      continue;
    }
    const archived = archive.games[`${game.igdbGameId}::${String(game.platformIgdbId)}`] as
      CompletionArchive['games'][string] | undefined;
    if (!archived) {
      plan.skipped.notInArchive.push({ title, status });
      continue;
    }
    // Replay keeps the date, so a game completed in the archive and on Replay now still has it.
    const sameCompletion =
      archived.status === status || (archived.status === 'completed' && status === 'replay');
    if (!sameCompletion) {
      plan.skipped.statusChangedSinceArchive.push({ title, status });
      continue;
    }
    if (!archived.completedAt) {
      plan.skipped.completedBeforeLog.push({ title, status });
      continue;
    }
    plan.updates.push({
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title,
      completedAt: archived.completedAt,
    });
  }

  return plan;
}
