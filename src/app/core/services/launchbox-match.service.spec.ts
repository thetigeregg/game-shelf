import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { SYNC_OUTBOX_WRITER } from '../data/sync-outbox-writer';
import { LaunchboxMatchService } from './launchbox-match.service';

describe('LaunchboxMatchService', () => {
  let http: HttpTestingController;
  const outboxWriter = { enqueueOperation: vi.fn(), syncNow: vi.fn() };
  const url = `${environment.gameApiBaseUrl.replace(/\/+$/, '')}/v1/admin/launchbox/matches`;

  function create(withOutbox = true): LaunchboxMatchService {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        ...(withOutbox ? [{ provide: SYNC_OUTBOX_WRITER, useValue: outboxWriter }] : []),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.inject(LaunchboxMatchService);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    outboxWriter.syncNow.mockResolvedValue(undefined);
  });

  afterEach(() => {
    http.verify();
  });

  it('posts a rejection and syncs so the rewritten copies arrive', async () => {
    const service = create();
    const done = service.rejectMatch('15', 6, 'lb-1');
    const request = http.expectOne(url);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({
      igdbGameId: '15',
      platformIgdbId: 6,
      launchboxGameId: 'lb-1',
      decision: 'rejected',
    });
    request.flush({ ok: true });
    await done;
    expect(outboxWriter.syncNow).toHaveBeenCalledTimes(1);
  });

  it('throws when the server refuses, without syncing', async () => {
    const service = create();
    const done = service.rejectMatch('15', 6, 'lb-1');
    http.expectOne(url).flush({ error: 'no' }, { status: 400, statusText: 'Bad Request' });
    await expect(done).rejects.toBeTruthy();
    expect(outboxWriter.syncNow).not.toHaveBeenCalled();
  });

  it('works without a sync writer and when syncing throws', async () => {
    const withoutWriter = create(false);
    const first = withoutWriter.rejectMatch('15', 6, 'lb-1');
    http.expectOne(url).flush({ ok: true });
    await expect(first).resolves.toBeUndefined();

    TestBed.resetTestingModule();
    outboxWriter.syncNow.mockImplementation(() => {
      throw new Error('not ready');
    });
    const service = create();
    const second = service.rejectMatch('15', 6, 'lb-1');
    http.expectOne(url).flush({ ok: true });
    await expect(second).resolves.toBeUndefined();
  });
});
