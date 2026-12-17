import { isRecord, type SyncChange, type SyncPullResponse } from './api-client.js';
import {
  hasCountedCopy,
  MANUAL_ONLY_PLATFORMS_SETTING_KEY,
  parseManualOnlyPlatformIds,
} from './copy-ownership.js';

export type ListType = 'collection' | 'wishlist' | 'discovery';
export type GameStatus = 'completed' | 'dropped' | 'playing' | 'paused' | 'replay' | 'wantToPlay';

const GAME_STATUSES: readonly GameStatus[] = [
  'completed',
  'dropped',
  'playing',
  'paused',
  'replay',
  'wantToPlay',
];

export interface SourceCopyInfo {
  label: string;
  status: string;
}

/** The fields of a synced game payload that the tools use. */
export interface LibraryGame {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  platform: string;
  /** The platform the user sees: a custom platform overrides IGDB's. */
  effectivePlatformIgdbId: number;
  listType: ListType;
  status: GameStatus | null;
  rating: number | null;
  priority: string | null;
  releaseYear: number | null;
  releaseDate: string | null;
  summary: string | null;
  notes: string | null;
  genres: string[];
  themes: string[];
  keywords: string[];
  developers: string[];
  publishers: string[];
  franchises: string[];
  series: string[];
  tagIds: number[];
  tagNames: string[];
  gameType: string | null;
  hltbMainHours: number | null;
  hltbMainExtraHours: number | null;
  hltbCompletionistHours: number | null;
  criticScore: number | null;
  compatStatus: string | null;
  manualCopyCount: number;
  sourceCopies: SourceCopyInfo[];
  /** "Has a copy" as the app counts it; resolved against the manual-only platforms setting. */
  owned: boolean;
  enteredCollectionAt: string | null;
  /** When the game was last marked Completed (kept through Replay); null when unknown. */
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface LibraryEntry {
  game: LibraryGame;
  /**
   * Server time of the sync event in which the status last changed. Null when the status has
   * not changed since the game first appeared in the log (approximate: the log can be compacted).
   */
  statusChangedAt: string | null;
}

export interface SyncSource {
  pullSync(cursor: string): Promise<SyncPullResponse>;
}

const MAX_PULL_PAGES = 1000;

/**
 * Event ids can commit out of order, so a pull can skip an event that commits later. Like the
 * app (GameSyncService.replayRecentChangesIfDue), re-pull the most recent events once a day.
 */
export const RECENT_REPLAY_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const RECENT_REPLAY_WINDOW_EVENTS = 5000;

/**
 * An in-memory copy of the library, rebuilt by replaying the sync log the same way the app does.
 * Each refresh pulls only the events after the last cursor.
 */
export class LibraryStore {
  private readonly source: SyncSource;
  private readonly entries = new Map<string, LibraryEntry>();
  private readonly tags = new Map<number, string>();
  private manualOnlyPlatformIds: number[] = parseManualOnlyPlatformIds(undefined);
  private cursor = '0';
  private pending: Promise<void> | null = null;
  private readonly now: () => number;
  private lastReplayAt: number | null = null;

  constructor(source: SyncSource, now: () => number = Date.now) {
    this.source = source;
    this.now = now;
  }

  /** Pulls new sync events. Concurrent callers share one pull. */
  refresh(): Promise<void> {
    this.pending ??= this.pullWithReplay().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  allEntries(): LibraryEntry[] {
    return [...this.entries.values()].map((entry) => this.resolve(entry));
  }

  find(igdbGameId: string, platformIgdbId: number): LibraryEntry | null {
    const entry = this.entries.get(gameKey(igdbGameId, platformIgdbId));
    return entry ? this.resolve(entry) : null;
  }

  /** Fills in what depends on other synced entities: tag names and copy ownership. */
  private resolve(entry: LibraryEntry): LibraryEntry {
    return {
      ...entry,
      game: {
        ...entry.game,
        tagNames: this.resolveTagNames(entry.game),
        owned: hasCountedCopy(entry.game, this.manualOnlyPlatformIds),
      },
    };
  }

  private async pullWithReplay(): Promise<void> {
    const startedAt = this.now();
    const cursor = Number(this.cursor);
    if (
      this.lastReplayAt !== null &&
      startedAt - this.lastReplayAt >= RECENT_REPLAY_INTERVAL_MS &&
      Number.isSafeInteger(cursor)
    ) {
      // Replaying the window in order leaves every game at its latest event again.
      this.cursor = String(Math.max(0, cursor - RECENT_REPLAY_WINDOW_EVENTS));
    }
    await this.pullAll();
    if (this.lastReplayAt === null || startedAt - this.lastReplayAt >= RECENT_REPLAY_INTERVAL_MS) {
      this.lastReplayAt = startedAt;
    }
  }

  private async pullAll(): Promise<void> {
    for (let page = 0; page < MAX_PULL_PAGES; page += 1) {
      const response = await this.source.pullSync(this.cursor);
      for (const change of response.changes) {
        this.apply(change);
      }
      const advanced = response.cursor !== this.cursor;
      this.cursor = response.cursor;
      if (response.changes.length === 0 || !advanced) {
        return;
      }
    }
  }

  private apply(change: SyncChange): void {
    if (change.entityType === 'game') {
      this.applyGame(change);
    } else if (change.entityType === 'tag') {
      this.applyTag(change);
    } else if (change.entityType === 'setting') {
      this.applySetting(change);
    }
  }

  private applyGame(change: SyncChange): void {
    const payload = isRecord(change.payload) ? change.payload : null;
    if (!payload) {
      return;
    }
    const igdbGameId = readString(payload['igdbGameId']);
    const platformIgdbId = readNumber(payload['platformIgdbId']);
    if (!igdbGameId || platformIgdbId === null) {
      return;
    }
    const key = gameKey(igdbGameId, platformIgdbId);

    if (change.operation === 'delete') {
      this.entries.delete(key);
      return;
    }

    const game = parseGame(payload, igdbGameId, platformIgdbId);
    if (!game) {
      return;
    }
    const previous = this.entries.get(key);
    const statusChanged = previous !== undefined && previous.game.status !== game.status;
    this.entries.set(key, {
      game,
      statusChangedAt: statusChanged
        ? (readString(change.serverTimestamp) ?? null)
        : (previous?.statusChangedAt ?? null),
    });
  }

  private applyTag(change: SyncChange): void {
    const payload = isRecord(change.payload) ? change.payload : null;
    const id = payload ? readNumber(payload['id']) : null;
    if (!payload || id === null) {
      return;
    }
    if (change.operation === 'delete') {
      this.tags.delete(id);
      return;
    }
    const name = readString(payload['name']);
    if (name) {
      this.tags.set(id, name);
    }
  }

  private applySetting(change: SyncChange): void {
    const payload = isRecord(change.payload) ? change.payload : null;
    if (!payload || payload['key'] !== MANUAL_ONLY_PLATFORMS_SETTING_KEY) {
      return;
    }
    this.manualOnlyPlatformIds = parseManualOnlyPlatformIds(
      change.operation === 'delete' ? undefined : payload['value']
    );
  }

  private resolveTagNames(game: LibraryGame): string[] {
    const fromIds = game.tagIds
      .map((id) => this.tags.get(id))
      .filter((name): name is string => typeof name === 'string');
    return fromIds.length > 0 ? fromIds : game.tagNames;
  }
}

export function gameKey(igdbGameId: string, platformIgdbId: number): string {
  return `${igdbGameId}::${String(platformIgdbId)}`;
}

function parseGame(
  payload: Record<string, unknown>,
  igdbGameId: string,
  platformIgdbId: number
): LibraryGame | null {
  const listType = readString(payload['listType']);
  if (listType !== 'collection' && listType !== 'wishlist' && listType !== 'discovery') {
    return null;
  }
  const status = readString(payload['status']);
  const sourceCopies = Array.isArray(payload['sourceCopies']) ? payload['sourceCopies'] : [];
  const embeddedTags = Array.isArray(payload['tags']) ? payload['tags'] : [];

  return {
    igdbGameId,
    platformIgdbId,
    title: readString(payload['customTitle']) ?? readString(payload['title']) ?? 'Untitled',
    platform: readString(payload['customPlatform']) ?? readString(payload['platform']) ?? 'Unknown',
    effectivePlatformIgdbId: readNumber(payload['customPlatformIgdbId']) ?? platformIgdbId,
    listType,
    status: GAME_STATUSES.find((value) => value === status) ?? null,
    rating: readNumber(payload['rating']),
    priority: readString(payload['priority']),
    releaseYear: readNumber(payload['releaseYear']),
    releaseDate: readString(payload['releaseDate']),
    summary: readString(payload['summary']),
    notes: readString(payload['notes']),
    genres: readStringArray(payload['genres']),
    themes: readStringArray(payload['themes']),
    keywords: readStringArray(payload['keywords']),
    developers: readStringArray(payload['developers']),
    publishers: readStringArray(payload['publishers']),
    franchises: readStringArray(payload['franchises']),
    series: readStringArray(payload['collections']),
    tagIds: Array.isArray(payload['tagIds'])
      ? payload['tagIds'].filter((id): id is number => typeof id === 'number')
      : [],
    tagNames: embeddedTags
      .map((tag) => (isRecord(tag) ? readString(tag['name']) : null))
      .filter((name): name is string => name !== null),
    gameType: readString(payload['gameType']),
    hltbMainHours: readNumber(payload['hltbMainHours']),
    hltbMainExtraHours: readNumber(payload['hltbMainExtraHours']),
    hltbCompletionistHours: readNumber(payload['hltbCompletionistHours']),
    criticScore: readNumber(payload['reviewScore']) ?? readNumber(payload['metacriticScore']),
    compatStatus: readString(payload['compatStatus']),
    manualCopyCount: countManualCopies(payload['copies']),
    sourceCopies: sourceCopies.flatMap((copy) => {
      if (!isRecord(copy)) {
        return [];
      }
      const label = readString(copy['label']);
      const copyStatus = readString(copy['status']);
      return label && copyStatus ? [{ label, status: copyStatus }] : [];
    }),
    owned: false,
    enteredCollectionAt: readString(payload['enteredCollectionAt']),
    completedAt: readString(payload['completedAt']),
    createdAt: readString(payload['createdAt']),
    updatedAt: readString(payload['updatedAt']),
  };
}

/** Valid manual copies, one per location, as the app counts them (normalizeGameCopies). */
function countManualCopies(value: unknown): number {
  if (!Array.isArray(value)) {
    return 0;
  }
  const locations = new Set<string>();
  for (const copy of value) {
    if (!isRecord(copy)) {
      continue;
    }
    const locationId = readString(copy['locationId']);
    if (locationId && readString(copy['addedAt'])) {
      locations.add(locationId);
    }
  }
  return locations.size;
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => readString(item)).filter((item): item is string => item !== null);
}
