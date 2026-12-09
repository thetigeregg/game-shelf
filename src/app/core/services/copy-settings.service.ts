import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject } from 'rxjs';
import { SyncEventsService } from './sync-events.service';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from '../data/sync-outbox-writer';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import { normalizeCopyLocations, normalizeManualOnlyPlatformIds } from '../data/game-copies';
import type { CopyLocation } from '../models/game.models';

/** JSON array of `CopyLocation`. Missing means the default list. */
export const COPY_LOCATIONS_STORAGE_KEY = 'game-shelf:copies:locations';
/** JSON array of platform IGDB ids where only manual copies count. Missing means the default. */
export const COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY = 'game-shelf:copies:manual-only-platforms';

/**
 * The synced copy settings: where manual copies live, and which platforms only count manual
 * copies. An empty list is stored as `[]`, so it stays distinct from "never set" (the defaults).
 */
@Injectable({ providedIn: 'root' })
export class CopySettingsService {
  private readonly syncEvents = inject(SyncEventsService);
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });
  private readonly locationsSubject = new BehaviorSubject<CopyLocation[]>(this.readLocations());
  private readonly manualOnlySubject = new BehaviorSubject<number[]>(this.readManualOnly());

  readonly locations$ = this.locationsSubject.asObservable();
  readonly manualOnlyPlatformIds$ = this.manualOnlySubject.asObservable();

  constructor() {
    this.syncEvents.changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.refreshFromStorage();
    });
  }

  refreshFromStorage(): void {
    this.locationsSubject.next(this.readLocations());
    this.manualOnlySubject.next(this.readManualOnly());
  }

  getLocations(): CopyLocation[] {
    return this.locationsSubject.value;
  }

  getManualOnlyPlatformIds(): number[] {
    return this.manualOnlySubject.value;
  }

  setLocations(locations: CopyLocation[]): void {
    const normalized = normalizeCopyLocations(locations);
    this.persist(COPY_LOCATIONS_STORAGE_KEY, JSON.stringify(normalized));
    this.locationsSubject.next(normalized);
  }

  setManualOnlyPlatformIds(platformIgdbIds: number[]): void {
    const normalized = normalizeManualOnlyPlatformIds(platformIgdbIds);
    this.persist(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY, JSON.stringify(normalized));
    this.manualOnlySubject.next(normalized);
  }

  private readLocations(): CopyLocation[] {
    return normalizeCopyLocations(this.readJson(COPY_LOCATIONS_STORAGE_KEY));
  }

  private readManualOnly(): number[] {
    return normalizeManualOnlyPlatformIds(this.readJson(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY));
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
