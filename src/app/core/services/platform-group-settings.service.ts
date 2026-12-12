import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject } from 'rxjs';
import { SyncEventsService } from './sync-events.service';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from '../data/sync-outbox-writer';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import {
  normalizePrimaryPlatforms,
  normalizeUngroupedGameIds,
  type GamePlatformGroupSettings,
} from '../data/game-platform-groups';

/** JSON object: igdbGameId → the platformIgdbId picked as primary. */
export const PLATFORM_GROUP_PRIMARY_STORAGE_KEY = 'game-shelf:multi-platform:primary';
/** JSON array of igdbGameIds the user chose not to group. */
export const PLATFORM_GROUP_UNGROUPED_STORAGE_KEY = 'game-shelf:multi-platform:ungrouped';

/**
 * The synced multi-platform grouping choices (docs/multi-platform-games.md). One value per game,
 * so two devices can't both mark different rows primary.
 */
@Injectable({ providedIn: 'root' })
export class PlatformGroupSettingsService {
  private readonly syncEvents = inject(SyncEventsService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });
  private readonly settingsSubject = new BehaviorSubject<GamePlatformGroupSettings>(this.read());

  readonly settings$ = this.settingsSubject.asObservable();

  constructor() {
    this.syncEvents.changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.refreshFromStorage();
    });
  }

  refreshFromStorage(): void {
    this.settingsSubject.next(this.read());
  }

  getSettings(): GamePlatformGroupSettings {
    return this.settingsSubject.value;
  }

  /** Picks the primary platform for a game; null clears the pick so the default rule applies. */
  setPrimaryPlatform(igdbGameId: string, platformIgdbId: number | null): void {
    const id = igdbGameId.trim();
    const next = Object.fromEntries(
      Object.entries(this.settingsSubject.value.primaryPlatforms).filter(([key]) => key !== id)
    );
    if (platformIgdbId !== null) {
      next[id] = platformIgdbId;
    }
    this.writePrimaryPlatforms(next);
  }

  setGrouped(igdbGameId: string, grouped: boolean): void {
    const id = igdbGameId.trim();
    const current = this.settingsSubject.value.ungroupedGameIds.filter((entry) => entry !== id);
    this.writeUngroupedGameIds(grouped ? current : [...current, id]);
  }

  /** Writes the stored primary map again, normalized; used after a settings import. */
  writePrimaryPlatforms(primaryPlatforms: Record<string, number>): void {
    const normalized = normalizePrimaryPlatforms(primaryPlatforms);
    this.persist(PLATFORM_GROUP_PRIMARY_STORAGE_KEY, JSON.stringify(normalized));
    this.settingsSubject.next({ ...this.settingsSubject.value, primaryPlatforms: normalized });
  }

  /** Writes the stored ungrouped list again, normalized; used after a settings import. */
  writeUngroupedGameIds(ungroupedGameIds: string[]): void {
    const normalized = normalizeUngroupedGameIds(ungroupedGameIds);
    this.persist(PLATFORM_GROUP_UNGROUPED_STORAGE_KEY, JSON.stringify(normalized));
    this.settingsSubject.next({ ...this.settingsSubject.value, ungroupedGameIds: normalized });
  }

  private read(): GamePlatformGroupSettings {
    return {
      primaryPlatforms: normalizePrimaryPlatforms(
        this.readJson(PLATFORM_GROUP_PRIMARY_STORAGE_KEY)
      ),
      ungroupedGameIds: normalizeUngroupedGameIds(
        this.readJson(PLATFORM_GROUP_UNGROUPED_STORAGE_KEY)
      ),
    };
  }

  private readJson(key: string): unknown {
    try {
      const raw = this.preferenceStorage.getItem(key);
      return raw === null ? undefined : (JSON.parse(raw) as unknown);
    } catch {
      return undefined;
    }
  }

  private persist(key: string, value: string): void {
    try {
      this.preferenceStorage.setItem(key, value);
    } catch {
      // Ignore storage failures; the in-memory value still applies.
    }

    if (!this.outboxWriter) {
      return;
    }

    void this.outboxWriter.enqueueOperation({
      entityType: 'setting',
      operation: 'upsert',
      payload: { key, value },
    });
  }
}
