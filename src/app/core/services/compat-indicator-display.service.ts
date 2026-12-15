import { Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BehaviorSubject } from 'rxjs';
import { SyncEventsService } from './sync-events.service';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import { parsePlatformIdList } from '../data/emulation-compat-platforms';

// JSON array of platform IGDB ids whose Collection rows hide the compatibility
// status dot. Stored as a hide list so newly tracked platforms show by default.
export const COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY =
  'game-shelf:compat-indicator:hidden-platforms:v1';

/** Per-platform visibility of the emulator compatibility status dot on Collection rows. */
@Injectable({ providedIn: 'root' })
export class CompatIndicatorDisplayService {
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly syncEvents = inject(SyncEventsService);
  private readonly hiddenSubject = new BehaviorSubject<ReadonlySet<number>>(this.loadFromStorage());
  readonly hiddenPlatformIds$ = this.hiddenSubject.asObservable();

  constructor() {
    // Pulled setting changes land in storage; re-read so other devices' edits apply live.
    this.syncEvents.changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.refreshFromStorage();
    });
  }

  isShownForPlatform(platformIgdbId: number): boolean {
    return !this.hiddenSubject.value.has(platformIgdbId);
  }

  getHiddenPlatformIds(): number[] {
    return [...this.hiddenSubject.value].sort((left, right) => left - right);
  }

  setShownForPlatform(platformIgdbId: number, shown: boolean): void {
    const next = new Set(this.hiddenSubject.value);
    if (shown) {
      next.delete(platformIgdbId);
    } else {
      next.add(platformIgdbId);
    }
    this.setHiddenPlatformIds([...next]);
  }

  setHiddenPlatformIds(platformIds: readonly number[]): void {
    const normalized = parsePlatformIdList(JSON.stringify(platformIds));
    this.hiddenSubject.next(new Set(normalized));

    try {
      this.preferenceStorage.setItem(
        COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY,
        JSON.stringify(normalized)
      );
    } catch {
      // Ignore storage failures.
    }
  }

  refreshFromStorage(): void {
    this.hiddenSubject.next(this.loadFromStorage());
  }

  private loadFromStorage(): ReadonlySet<number> {
    try {
      return new Set(
        parsePlatformIdList(
          this.preferenceStorage.getItem(COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY)
        )
      );
    } catch {
      return new Set();
    }
  }
}
