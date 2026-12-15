import { Injectable, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { PreferenceStorageService } from '../storage/preference-storage.service';
import { coercePreferenceBoolean } from '../utils/preference-bool';

export const COMPAT_INDICATOR_DISPLAY_STORAGE_KEY = 'game-shelf:compat-indicator-display:v1';

/** Whether Collection rows show the emulator compatibility status dot. */
@Injectable({ providedIn: 'root' })
export class CompatIndicatorDisplayService {
  private readonly preferenceStorage = inject(PreferenceStorageService);
  private readonly preferenceSubject = new BehaviorSubject<boolean>(this.loadFromStorage());
  readonly enabled$ = this.preferenceSubject.asObservable();

  isEnabled(): boolean {
    return this.preferenceSubject.value;
  }

  setEnabled(enabled: boolean): void {
    this.preferenceSubject.next(enabled);

    try {
      this.preferenceStorage.setItem(COMPAT_INDICATOR_DISPLAY_STORAGE_KEY, String(enabled));
    } catch {
      // Ignore storage failures.
    }
  }

  refreshFromStorage(): void {
    this.preferenceSubject.next(this.loadFromStorage());
  }

  normalize(value: unknown): boolean {
    return coercePreferenceBoolean(value, true);
  }

  private loadFromStorage(): boolean {
    try {
      return this.normalize(this.preferenceStorage.getItem(COMPAT_INDICATOR_DISPLAY_STORAGE_KEY));
    } catch {
      return true;
    }
  }
}
