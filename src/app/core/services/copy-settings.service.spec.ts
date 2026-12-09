import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import {
  COPY_LOCATIONS_STORAGE_KEY,
  COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY,
  CopySettingsService,
} from './copy-settings.service';
import { SyncEventsService } from './sync-events.service';
import { SYNC_OUTBOX_WRITER } from '../data/sync-outbox-writer';
import { DEFAULT_COPY_LOCATIONS, DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS } from '../data/game-copies';

describe('CopySettingsService', () => {
  let changed$: Subject<void>;
  const outboxWriter = { enqueueOperation: vi.fn().mockResolvedValue(undefined) };

  function create(withOutbox = true): CopySettingsService {
    changed$ = new Subject<void>();
    TestBed.configureTestingModule({
      providers: [
        CopySettingsService,
        { provide: SyncEventsService, useValue: { changed$: changed$.asObservable() } },
        ...(withOutbox ? [{ provide: SYNC_OUTBOX_WRITER, useValue: outboxWriter }] : []),
      ],
    });
    return TestBed.inject(CopySettingsService);
  }

  beforeEach(() => {
    localStorage.removeItem(COPY_LOCATIONS_STORAGE_KEY);
    localStorage.removeItem(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY);
    vi.clearAllMocks();
  });

  it('starts from the defaults when nothing is stored or the value is unreadable', () => {
    localStorage.setItem(COPY_LOCATIONS_STORAGE_KEY, '{not json');
    const service = create();
    expect(service.getLocations()).toEqual(DEFAULT_COPY_LOCATIONS);
    expect(service.getManualOnlyPlatformIds()).toEqual(DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS);
  });

  it('stores, emits and queues normalized values, keeping an empty list distinct', () => {
    const service = create();
    const emitted: unknown[] = [];
    service.locations$.subscribe((value) => emitted.push(value));

    service.setLocations([{ id: 'shelf', name: 'Shelf', kind: 'other', platformIgdbIds: [7, 7] }]);
    service.setManualOnlyPlatformIds([]);

    const shelf = [{ id: 'shelf', name: 'Shelf', kind: 'other', platformIgdbIds: [7] }];
    expect(emitted.at(-1)).toEqual(shelf);
    expect(JSON.parse(localStorage.getItem(COPY_LOCATIONS_STORAGE_KEY) ?? 'null')).toEqual(shelf);
    expect(localStorage.getItem(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY)).toBe('[]');
    expect(service.getManualOnlyPlatformIds()).toEqual([]);
    expect(outboxWriter.enqueueOperation).toHaveBeenCalledWith({
      entityType: 'setting',
      operation: 'upsert',
      payload: { key: COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY, value: '[]' },
    });
  });

  it('picks up values written by a sync pull', () => {
    const service = create();
    localStorage.setItem(COPY_MANUAL_ONLY_PLATFORMS_STORAGE_KEY, '[46]');
    changed$.next();
    expect(service.getManualOnlyPlatformIds()).toEqual([46]);
  });

  it('still applies a change without an outbox writer', () => {
    const service = create(false);
    service.setManualOnlyPlatformIds([37]);
    expect(service.getManualOnlyPlatformIds()).toEqual([37]);
    expect(outboxWriter.enqueueOperation).not.toHaveBeenCalled();
  });
});
