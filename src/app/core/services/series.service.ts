import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject } from 'rxjs';
import type { GameStatus } from '../models/game.models';
import type {
  SeriesGameSnapshot,
  SeriesGameVisibility,
  SeriesList,
  SeriesListGameOverride,
  SeriesPlatform,
  SeriesTimelineStatus,
} from '../models/series.models';
import { generateOperationId } from '../data/outbox-entry.util';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from '../data/sync-outbox-writer';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import { SyncEventsService } from './sync-events.service';

/**
 * The user's series lists and the statuses the timeline keeps for games outside the library.
 *
 * Both are stored as synced settings (one JSON value each), like ignored recommendations: the
 * last device to sync wins for the whole value, which is fine for one person's lists.
 */
export const SERIES_LISTS_STORAGE_KEY = 'game-shelf:series-lists';
export const SERIES_TIMELINE_STATUSES_STORAGE_KEY = 'game-shelf:series-timeline-statuses';
/**
 * The user's custom order of lists on the Series tab. Its own key rather than a field on each
 * list: older app versions drop list fields they don't know when they save the lists.
 */
export const SERIES_LIST_ORDER_STORAGE_KEY = 'game-shelf:series-list-order';

const SERIES_LISTS_PAYLOAD_VERSION = 1;
const SERIES_TIMELINE_STATUSES_PAYLOAD_VERSION = 1;
const SERIES_LIST_ORDER_PAYLOAD_VERSION = 1;
// A Record so the build fails when a GameStatus is added here but not listed: an unlisted
// status would be dropped from stored timeline statuses on the next read.
const GAME_STATUS_LOOKUP: Record<GameStatus, true> = {
  completed: true,
  dropped: true,
  playing: true,
  paused: true,
  replay: true,
  wantToPlay: true,
};

interface SeriesListsPayload {
  version: number;
  lists: SeriesList[];
}

interface SeriesTimelineStatusesPayload {
  version: number;
  statuses: Record<string, SeriesTimelineStatus>;
}

export function buildIgdbSeriesListId(igdbCollectionId: number): string {
  return `igdb:${String(igdbCollectionId)}`;
}

/**
 * Whether a list has the game without loading its IGDB series: the series is one of the game's
 * series, or the list already knows the game (added by hand, ordered or seen).
 */
export function seriesListHasGame(
  list: SeriesList,
  igdbGameId: string,
  collectionIds: readonly number[] = []
): boolean {
  return (
    (list.igdbCollectionId !== null && collectionIds.includes(list.igdbCollectionId)) ||
    list.games.some((override) => override.igdbGameId === igdbGameId) ||
    (list.manualOrder?.includes(igdbGameId) ?? false) ||
    (list.seenGameIds?.includes(igdbGameId) ?? false)
  );
}

export function getSeriesListDisplayName(
  list: Pick<SeriesList, 'customName' | 'igdbName'>
): string {
  return list.customName ?? list.igdbName;
}

@Injectable({ providedIn: 'root' })
export class SeriesService {
  private readonly syncEvents = inject(SyncEventsService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });
  private readonly listsSubject = new BehaviorSubject<SeriesList[]>(this.readListsFromStorage());
  private readonly statusesSubject = new BehaviorSubject<ReadonlyMap<string, SeriesTimelineStatus>>(
    this.readStatusesFromStorage()
  );
  private readonly listOrderSubject = new BehaviorSubject<readonly string[] | null>(
    this.readListOrderFromStorage()
  );

  /** Lists sorted by display name. */
  readonly lists$ = this.listsSubject.asObservable();
  readonly timelineStatuses$ = this.statusesSubject.asObservable();
  /** List ids in the user's custom order, or null until they set one. */
  readonly listOrder$ = this.listOrderSubject.asObservable();

  constructor() {
    this.syncEvents.changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.refreshFromStorage();
    });
  }

  refreshFromStorage(): void {
    this.listsSubject.next(this.readListsFromStorage());
    this.statusesSubject.next(this.readStatusesFromStorage());
    this.listOrderSubject.next(this.readListOrderFromStorage());
  }

  listLists(): SeriesList[] {
    return [...this.listsSubject.value];
  }

  getList(id: string): SeriesList | null {
    return this.listsSubject.value.find((list) => list.id === id) ?? null;
  }

  getTimelineStatuses(): ReadonlyMap<string, SeriesTimelineStatus> {
    return this.statusesSubject.value;
  }

  /** Starts tracking an IGDB series; returns the existing list when it is already tracked. */
  trackIgdbSeries(params: { igdbCollectionId: number; name: string }): SeriesList | null {
    if (!Number.isSafeInteger(params.igdbCollectionId) || params.igdbCollectionId <= 0) {
      return null;
    }

    const id = buildIgdbSeriesListId(params.igdbCollectionId);
    const existing = this.getList(id);
    if (existing) {
      return existing;
    }

    const now = new Date().toISOString();
    const list: SeriesList = {
      id,
      igdbCollectionId: params.igdbCollectionId,
      igdbName: normalizeName(params.name) ?? `Series #${String(params.igdbCollectionId)}`,
      customName: null,
      showRemakes: false,
      showRemasters: false,
      showMobileGames: false,
      manualOrder: null,
      games: [],
      seenGameIds: null,
      createdAt: now,
      updatedAt: now,
    };
    this.persistLists([...this.listsSubject.value, list]);
    return list;
  }

  createCustomList(name: string): SeriesList | null {
    const customName = normalizeName(name);
    if (customName === null) {
      return null;
    }

    const now = new Date().toISOString();
    const list: SeriesList = {
      id: `custom:${generateOperationId()}`,
      igdbCollectionId: null,
      igdbName: '',
      customName,
      showRemakes: false,
      showRemasters: false,
      showMobileGames: false,
      manualOrder: null,
      games: [],
      seenGameIds: null,
      createdAt: now,
      updatedAt: now,
    };
    this.persistLists([...this.listsSubject.value, list]);
    return list;
  }

  /** A blank name goes back to IGDB's name; a custom list keeps its current name instead. */
  renameList(id: string, name: string | null): void {
    this.updateList(id, (list) => {
      const customName = normalizeName(name);
      if (customName === null && list.igdbCollectionId === null) {
        return list;
      }
      return { ...list, customName };
    });
  }

  deleteList(id: string): void {
    const next = this.listsSubject.value.filter((list) => list.id !== id);
    if (next.length !== this.listsSubject.value.length) {
      this.persistLists(next);
    }
    // IGDB list ids repeat, so a series tracked again would come back at its old place.
    const order = this.listOrderSubject.value;
    if (order?.includes(id)) {
      this.setListOrder(order.filter((orderedId) => orderedId !== id));
    }
  }

  updateListSettings(
    id: string,
    settings: Partial<Pick<SeriesList, 'showRemakes' | 'showRemasters' | 'showMobileGames'>>
  ): void {
    this.updateList(id, (list) => ({
      ...list,
      showRemakes: settings.showRemakes ?? list.showRemakes,
      showRemasters: settings.showRemasters ?? list.showRemasters,
      showMobileGames: settings.showMobileGames ?? list.showMobileGames,
    }));
  }

  /** Null goes back to release order. */
  setManualOrder(id: string, igdbGameIds: string[] | null): void {
    this.updateList(id, (list) => ({ ...list, manualOrder: normalizeGameIdList(igdbGameIds) }));
  }

  /** Null drops the override, so the list's rules apply again. */
  setGameVisibility(id: string, igdbGameId: string, visibility: SeriesGameVisibility | null): void {
    this.updateGameOverride(id, igdbGameId, (override) => ({ ...override, visibility }));
  }

  addGame(id: string, igdbGameId: string, snapshot: SeriesGameSnapshot): void {
    const normalizedSnapshot = normalizeSnapshot(snapshot);
    if (normalizedSnapshot === null) {
      return;
    }
    this.updateGameOverride(id, igdbGameId, (override) => ({
      ...override,
      added: normalizedSnapshot,
    }));
  }

  /**
   * Removes a game the user added, with their other changes to it (shown or hidden, its place in
   * their order), so adding it again starts fresh. For a game IGDB lists, hide it instead.
   */
  removeAddedGame(id: string, igdbGameId: string): void {
    const normalizedId = normalizeGameId(igdbGameId);
    if (normalizedId === null) {
      return;
    }
    this.updateList(id, (list) => {
      const games = list.games.filter((override) => override.igdbGameId !== normalizedId);
      const manualOrder = list.manualOrder?.filter((gameId) => gameId !== normalizedId) ?? null;
      if (games.length === list.games.length && manualOrder?.length === list.manualOrder?.length) {
        return list;
      }
      return { ...list, games, manualOrder };
    });
  }

  /** Records the IGDB series' current games as seen, so none of them is flagged as new. */
  markGamesSeen(id: string, igdbGameIds: readonly string[]): void {
    const ids = normalizeGameIdList(igdbGameIds) ?? [];
    this.updateList(id, (list) => {
      if (list.igdbCollectionId === null) {
        return list;
      }
      const seen = list.seenGameIds;
      if (seen?.length === ids.length && ids.every((gameId) => seen.includes(gameId))) {
        return list;
      }
      return { ...list, seenGameIds: ids };
    });
  }

  /** Whether a tracked list has the game (see seriesListHasGame). */
  isGameInTrackedList(igdbGameId: string, collectionIds: readonly number[] = []): boolean {
    return this.listsSubject.value.some((list) =>
      seriesListHasGame(list, igdbGameId, collectionIds)
    );
  }

  /** Null clears the timeline's own status for the game. */
  setTimelineStatus(igdbGameId: string, status: GameStatus | null): void {
    const normalizedId = normalizeGameId(igdbGameId);
    if (normalizedId === null) {
      return;
    }

    const next = new Map(this.statusesSubject.value);
    if (status === null) {
      if (!next.delete(normalizedId)) {
        return;
      }
    } else {
      if (next.get(normalizedId)?.status === status) {
        return;
      }
      next.set(normalizedId, { status, updatedAt: new Date().toISOString() });
    }
    this.persistStatuses(next);
  }

  getSerializedListsValue(): string | null {
    return serializeLists(this.listsSubject.value);
  }

  getSerializedStatusesValue(): string | null {
    return serializeStatuses(this.statusesSubject.value);
  }

  getSerializedListOrderValue(): string | null {
    return serializeListOrder(this.listOrderSubject.value);
  }

  /** Saves the custom order of lists; ids of lists that no longer exist are dropped. */
  setListOrder(ids: readonly string[]): void {
    const existing = new Set(this.listsSubject.value.map((list) => list.id));
    const normalized = normalizeListOrder(ids)?.filter((id) => existing.has(id)) ?? [];
    this.writeSetting(SERIES_LIST_ORDER_STORAGE_KEY, serializeListOrder(normalized));
    this.listOrderSubject.next(normalized.length > 0 ? normalized : null);
  }

  private updateList(id: string, update: (list: SeriesList) => SeriesList): void {
    const index = this.listsSubject.value.findIndex((list) => list.id === id);
    if (index === -1) {
      return;
    }

    const current = this.listsSubject.value[index];
    const updated = update(current);
    if (updated === current) {
      return;
    }

    const next = [...this.listsSubject.value];
    next[index] = { ...updated, updatedAt: new Date().toISOString() };
    this.persistLists(next);
  }

  private updateGameOverride(
    id: string,
    igdbGameId: string,
    update: (override: SeriesListGameOverride) => SeriesListGameOverride
  ): void {
    const normalizedId = normalizeGameId(igdbGameId);
    if (normalizedId === null) {
      return;
    }

    this.updateList(id, (list) => {
      const existing = list.games.find((override) => override.igdbGameId === normalizedId) ?? {
        igdbGameId: normalizedId,
        visibility: null,
        added: null,
      };
      const updated = update(existing);
      const others = list.games.filter((override) => override.igdbGameId !== normalizedId);
      const games = isEmptyOverride(updated) ? others : [...others, updated];
      return { ...list, games };
    });
  }

  private persistLists(lists: SeriesList[]): void {
    const normalized = normalizeLists(lists);
    const serialized = serializeLists(normalized);
    this.writeSetting(SERIES_LISTS_STORAGE_KEY, serialized);
    this.listsSubject.next(normalized);
  }

  private persistStatuses(statuses: ReadonlyMap<string, SeriesTimelineStatus>): void {
    this.writeSetting(SERIES_TIMELINE_STATUSES_STORAGE_KEY, serializeStatuses(statuses));
    this.statusesSubject.next(statuses);
  }

  /** Saves the value locally and queues it for sync; null removes the setting everywhere. */
  private writeSetting(key: string, value: string | null): void {
    try {
      if (value === null) {
        this.preferenceStorage.removeItem(key);
      } else {
        this.preferenceStorage.setItem(key, value);
      }
    } catch {
      // Ignore storage failures.
    }

    if (!this.outboxWriter) {
      return;
    }

    void this.outboxWriter.enqueueOperation(
      value === null
        ? { entityType: 'setting', operation: 'delete', payload: { key } }
        : { entityType: 'setting', operation: 'upsert', payload: { key, value } }
    );
  }

  private readListsFromStorage(): SeriesList[] {
    const payload = this.readPayload(SERIES_LISTS_STORAGE_KEY, SERIES_LISTS_PAYLOAD_VERSION);
    const lists = payload?.['lists'];
    return Array.isArray(lists) ? normalizeLists(lists) : [];
  }

  private readStatusesFromStorage(): Map<string, SeriesTimelineStatus> {
    const payload = this.readPayload(
      SERIES_TIMELINE_STATUSES_STORAGE_KEY,
      SERIES_TIMELINE_STATUSES_PAYLOAD_VERSION
    );
    return normalizeStatuses(payload?.['statuses']);
  }

  private readListOrderFromStorage(): string[] | null {
    const payload = this.readPayload(
      SERIES_LIST_ORDER_STORAGE_KEY,
      SERIES_LIST_ORDER_PAYLOAD_VERSION
    );
    return normalizeListOrder(payload?.['ids']);
  }

  private readPayload(key: string, version: number): Record<string, unknown> | null {
    try {
      const raw = this.preferenceStorage.getItem(key);
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
      }

      const parsed = JSON.parse(raw) as unknown;
      if (!isRecord(parsed) || parsed['version'] !== version) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }
}

/** Unique, non-empty string ids; null when there are none. */
function normalizeListOrder(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id === 'string' && id.trim().length > 0) {
      ids.add(id.trim());
    }
  }
  return ids.size > 0 ? [...ids] : null;
}

function serializeListOrder(ids: readonly string[] | null): string | null {
  if (!ids || ids.length === 0) {
    return null;
  }
  return JSON.stringify({ version: SERIES_LIST_ORDER_PAYLOAD_VERSION, ids });
}

function serializeLists(lists: SeriesList[]): string | null {
  if (lists.length === 0) {
    return null;
  }
  const payload: SeriesListsPayload = { version: SERIES_LISTS_PAYLOAD_VERSION, lists };
  return JSON.stringify(payload);
}

function serializeStatuses(statuses: ReadonlyMap<string, SeriesTimelineStatus>): string | null {
  if (statuses.size === 0) {
    return null;
  }
  const sortedIds = [...statuses.keys()].sort((left, right) => Number(left) - Number(right));
  const payload: SeriesTimelineStatusesPayload = {
    version: SERIES_TIMELINE_STATUSES_PAYLOAD_VERSION,
    statuses: Object.fromEntries(
      sortedIds.map((igdbGameId) => [igdbGameId, statuses.get(igdbGameId) as SeriesTimelineStatus])
    ),
  };
  return JSON.stringify(payload);
}

function normalizeLists(values: unknown[]): SeriesList[] {
  const byId = new Map<string, SeriesList>();
  for (const value of values) {
    const list = normalizeList(value);
    if (list) {
      byId.set(list.id, list);
    }
  }

  return [...byId.values()].sort((left, right) => {
    const nameCompare = getSeriesListDisplayName(left).localeCompare(
      getSeriesListDisplayName(right),
      undefined,
      { sensitivity: 'base' }
    );
    return nameCompare !== 0 ? nameCompare : left.id.localeCompare(right.id);
  });
}

function normalizeList(value: unknown): SeriesList | null {
  if (!isRecord(value)) {
    return null;
  }

  const igdbCollectionId = value['igdbCollectionId'];
  const hasCollectionId =
    typeof igdbCollectionId === 'number' &&
    Number.isSafeInteger(igdbCollectionId) &&
    igdbCollectionId > 0;
  const customName = normalizeName(value['customName']);
  const igdbName = normalizeName(value['igdbName']) ?? '';
  const id = typeof value['id'] === 'string' ? value['id'].trim() : '';

  if (hasCollectionId) {
    if (id !== buildIgdbSeriesListId(igdbCollectionId)) {
      return null;
    }
  } else if (!id.startsWith('custom:') || customName === null) {
    return null;
  }

  const now = new Date().toISOString();
  return {
    id,
    igdbCollectionId: hasCollectionId ? igdbCollectionId : null,
    igdbName: hasCollectionId ? igdbName || `Series #${String(igdbCollectionId)}` : '',
    customName,
    showRemakes: value['showRemakes'] === true,
    showRemasters: value['showRemasters'] === true,
    showMobileGames: value['showMobileGames'] === true,
    manualOrder: normalizeGameIdList(value['manualOrder']),
    games: normalizeOverrides(value['games']),
    seenGameIds: hasCollectionId ? normalizeGameIdList(value['seenGameIds']) : null,
    // Stable when missing, so Recently tracked doesn't move the list on every read.
    createdAt:
      typeof value['createdAt'] === 'string'
        ? value['createdAt']
        : typeof value['updatedAt'] === 'string'
          ? value['updatedAt']
          : new Date(0).toISOString(),
    updatedAt: typeof value['updatedAt'] === 'string' ? value['updatedAt'] : now,
  };
}

function normalizeOverrides(value: unknown): SeriesListGameOverride[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const byId = new Map<string, SeriesListGameOverride>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const igdbGameId = normalizeGameId(entry['igdbGameId']);
    if (igdbGameId === null) {
      continue;
    }
    const visibility =
      entry['visibility'] === 'show' || entry['visibility'] === 'hide' ? entry['visibility'] : null;
    const override: SeriesListGameOverride = {
      igdbGameId,
      visibility,
      added: normalizeSnapshot(entry['added']),
    };
    if (!isEmptyOverride(override)) {
      byId.set(igdbGameId, override);
    }
  }
  return [...byId.values()];
}

function normalizeSnapshot(value: unknown): SeriesGameSnapshot | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = normalizeName(value['title']);
  if (title === null) {
    return null;
  }
  return {
    title,
    coverUrl: typeof value['coverUrl'] === 'string' && value['coverUrl'] ? value['coverUrl'] : null,
    releaseDate: normalizeIsoDate(value['releaseDate']),
    gameType: typeof value['gameType'] === 'string' && value['gameType'] ? value['gameType'] : null,
    platforms: normalizeSnapshotPlatforms(value['platforms']),
  };
}

function normalizeSnapshotPlatforms(value: unknown): SeriesPlatform[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const platforms: SeriesPlatform[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const name = normalizeName(entry['name']);
    const rawId = entry['igdbId'];
    const igdbId =
      typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? rawId : null;
    if (
      name === null ||
      platforms.some((known) => known.name === name && known.igdbId === igdbId)
    ) {
      continue;
    }
    platforms.push({ igdbId, name });
  }
  return platforms;
}

/** Any date Date.parse reads, stored as ISO so it sorts and compares like IGDB's dates. */
function normalizeIsoDate(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function normalizeStatuses(value: unknown): Map<string, SeriesTimelineStatus> {
  const statuses = new Map<string, SeriesTimelineStatus>();
  if (!isRecord(value)) {
    return statuses;
  }

  for (const [key, entry] of Object.entries(value)) {
    const igdbGameId = normalizeGameId(key);
    if (igdbGameId === null || !isRecord(entry)) {
      continue;
    }
    const status = entry['status'];
    if (
      typeof status !== 'string' ||
      !Object.prototype.hasOwnProperty.call(GAME_STATUS_LOOKUP, status)
    ) {
      continue;
    }
    statuses.set(igdbGameId, {
      status: status as GameStatus,
      updatedAt:
        typeof entry['updatedAt'] === 'string' ? entry['updatedAt'] : new Date().toISOString(),
    });
  }
  return statuses;
}

function normalizeGameIdList(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const ids = value
    .map((entry) => normalizeGameId(entry))
    .filter((entry): entry is string => entry !== null);
  return [...new Set(ids)];
}

function isEmptyOverride(override: SeriesListGameOverride): boolean {
  return override.visibility === null && override.added === null;
}

function normalizeGameId(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return /^\d+$/.test(normalized) && normalized !== '0' ? normalized : null;
}

function normalizeName(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
