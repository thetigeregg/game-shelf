import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  COMPAT_INDICATOR_DISPLAY_STORAGE_KEY,
  CompatIndicatorDisplayService,
} from './compat-indicator-display.service';

describe('CompatIndicatorDisplayService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [CompatIndicatorDisplayService] });
  });

  it('defaults to shown when storage is empty', () => {
    expect(TestBed.inject(CompatIndicatorDisplayService).isEnabled()).toBe(true);
  });

  it('persists, emits and reloads the hidden state', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    const emitted: boolean[] = [];
    service.enabled$.subscribe((value) => emitted.push(value));

    service.setEnabled(false);

    expect(emitted).toEqual([true, false]);
    expect(localStorage.getItem(COMPAT_INDICATOR_DISPLAY_STORAGE_KEY)).toBe('false');

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [CompatIndicatorDisplayService] });
    expect(TestBed.inject(CompatIndicatorDisplayService).isEnabled()).toBe(false);
  });

  it('refreshes from storage and treats invalid values as shown', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    localStorage.setItem(COMPAT_INDICATOR_DISPLAY_STORAGE_KEY, 'false');
    service.refreshFromStorage();
    expect(service.isEnabled()).toBe(false);

    localStorage.setItem(COMPAT_INDICATOR_DISPLAY_STORAGE_KEY, 'garbage');
    service.refreshFromStorage();
    expect(service.isEnabled()).toBe(true);
  });
});
