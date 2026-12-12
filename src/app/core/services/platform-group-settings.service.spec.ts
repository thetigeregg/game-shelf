import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import {
  PLATFORM_GROUP_PRIMARY_STORAGE_KEY,
  PLATFORM_GROUP_UNGROUPED_STORAGE_KEY,
  PlatformGroupSettingsService,
} from './platform-group-settings.service';
import { SyncEventsService } from './sync-events.service';
import { SYNC_OUTBOX_WRITER } from '../data/sync-outbox-writer';
import type { GamePlatformGroupSettings } from '../data/game-platform-groups';

describe('PlatformGroupSettingsService', () => {
  let changed$: Subject<void>;
  const outboxWriter = { enqueueOperation: vi.fn().mockResolvedValue(undefined) };

  function create(withOutbox = true): PlatformGroupSettingsService {
    changed$ = new Subject<void>();
    TestBed.configureTestingModule({
      providers: [
        PlatformGroupSettingsService,
        { provide: SyncEventsService, useValue: { changed$: changed$.asObservable() } },
        ...(withOutbox ? [{ provide: SYNC_OUTBOX_WRITER, useValue: outboxWriter }] : []),
      ],
    });
    return TestBed.inject(PlatformGroupSettingsService);
  }

  beforeEach(() => {
    localStorage.removeItem(PLATFORM_GROUP_PRIMARY_STORAGE_KEY);
    localStorage.removeItem(PLATFORM_GROUP_UNGROUPED_STORAGE_KEY);
    vi.clearAllMocks();
  });

  it('starts empty when nothing is stored or the value is unreadable', () => {
    localStorage.setItem(PLATFORM_GROUP_PRIMARY_STORAGE_KEY, '{not json');
    const service = create();
    expect(service.getSettings()).toEqual({ primaryPlatforms: {}, ungroupedGameIds: [] });
  });

  it('stores, emits and queues a primary pick, and clears it with null', () => {
    const service = create();
    const emitted: GamePlatformGroupSettings[] = [];
    service.settings$.subscribe((value) => emitted.push(value));

    service.setPrimaryPlatform('botw', 41);
    expect(emitted.at(-1)?.primaryPlatforms).toEqual({ botw: 41 });
    expect(localStorage.getItem(PLATFORM_GROUP_PRIMARY_STORAGE_KEY)).toBe('{"botw":41}');
    expect(outboxWriter.enqueueOperation).toHaveBeenCalledWith({
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: PLATFORM_GROUP_PRIMARY_STORAGE_KEY, value: '{"botw":41}' },
    });

    service.setPrimaryPlatform('botw', null);
    expect(service.getSettings().primaryPlatforms).toEqual({});
    expect(localStorage.getItem(PLATFORM_GROUP_PRIMARY_STORAGE_KEY)).toBe('{}');
  });

  it('adds and removes ungrouped games without duplicates', () => {
    const service = create();
    service.setGrouped('cotton', false);
    service.setGrouped('cotton', false);
    service.setGrouped('pocket', false);
    expect(service.getSettings().ungroupedGameIds).toEqual(['cotton', 'pocket']);

    service.setGrouped('cotton', true);
    expect(service.getSettings().ungroupedGameIds).toEqual(['pocket']);
    expect(localStorage.getItem(PLATFORM_GROUP_UNGROUPED_STORAGE_KEY)).toBe('["pocket"]');
  });

  it('keeps one setting when the other changes', () => {
    const service = create();
    service.setPrimaryPlatform('lis', 48);
    service.setGrouped('cotton', false);
    expect(service.getSettings()).toEqual({
      primaryPlatforms: { lis: 48 },
      ungroupedGameIds: ['cotton'],
    });
  });

  it('picks up values written by a sync pull', () => {
    const service = create();
    localStorage.setItem(PLATFORM_GROUP_PRIMARY_STORAGE_KEY, '{"botw":41}');
    localStorage.setItem(PLATFORM_GROUP_UNGROUPED_STORAGE_KEY, '["cotton"]');
    changed$.next();
    expect(service.getSettings()).toEqual({
      primaryPlatforms: { botw: 41 },
      ungroupedGameIds: ['cotton'],
    });
  });

  it('still applies a change without an outbox writer', () => {
    const service = create(false);
    service.setPrimaryPlatform('botw', 41);
    expect(service.getSettings().primaryPlatforms).toEqual({ botw: 41 });
    expect(outboxWriter.enqueueOperation).not.toHaveBeenCalled();
  });
});
