import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY,
  CompatIndicatorDisplayService,
} from './compat-indicator-display.service';
import { SyncEventsService } from './sync-events.service';

describe('CompatIndicatorDisplayService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [CompatIndicatorDisplayService] });
  });

  it('shows every platform when storage is empty', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    expect(service.isShownForPlatform(8)).toBe(true);
    expect(service.getHiddenPlatformIds()).toEqual([]);
  });

  it('hides and re-shows a single platform, persisting and emitting each change', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    const emitted: number[][] = [];
    service.hiddenPlatformIds$.subscribe((ids) => emitted.push([...ids]));

    service.setShownForPlatform(37, false);
    service.setShownForPlatform(8, false);

    expect(service.isShownForPlatform(8)).toBe(false);
    expect(service.isShownForPlatform(21)).toBe(true);
    expect(localStorage.getItem(COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY)).toBe('[8,37]');

    service.setShownForPlatform(8, true);
    expect(service.getHiddenPlatformIds()).toEqual([37]);
    expect(emitted).toEqual([[], [37], [8, 37], [37]]);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [CompatIndicatorDisplayService] });
    expect(TestBed.inject(CompatIndicatorDisplayService).getHiddenPlatformIds()).toEqual([37]);
  });

  it('re-reads storage when a sync pull changes settings', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    localStorage.setItem(COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY, '[46]');

    TestBed.inject(SyncEventsService).emitChanged();

    expect(service.isShownForPlatform(46)).toBe(false);
  });

  it('refreshes from storage and ignores malformed values', () => {
    const service = TestBed.inject(CompatIndicatorDisplayService);
    localStorage.setItem(COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY, '[5]');
    service.refreshFromStorage();
    expect(service.isShownForPlatform(5)).toBe(false);

    localStorage.setItem(COMPAT_INDICATOR_HIDDEN_PLATFORMS_STORAGE_KEY, 'garbage');
    service.refreshFromStorage();
    expect(service.isShownForPlatform(5)).toBe(true);
  });
});
