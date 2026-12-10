import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { environment } from '../../../environments/environment';
import { SYNC_OUTBOX_WRITER } from '../data/sync-outbox-writer';
import {
  CLIENT_WRITE_TOKEN_HEADER_NAME,
  ClientWriteAuthService,
} from './client-write-auth.service';
import { LaunchboxMatchService } from './launchbox-match.service';

describe('LaunchboxMatchService', () => {
  let http: HttpTestingController;
  const outboxWriter = { enqueueOperation: vi.fn(), syncNow: vi.fn() };
  const base = `${environment.gameApiBaseUrl.replace(/\/+$/, '')}/v1/admin/launchbox`;
  const url = `${base}/matches`;
  let token: string | null = null;

  function create(withOutbox = true): LaunchboxMatchService {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        ...(withOutbox ? [{ provide: SYNC_OUTBOX_WRITER, useValue: outboxWriter }] : []),
        { provide: ClientWriteAuthService, useValue: { getToken: () => token } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    return TestBed.inject(LaunchboxMatchService);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    token = null;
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

  it('confirms a match and clears a decision, syncing after each', async () => {
    const service = create();
    const confirmed = service.confirmMatch('15', 6, 'lb-1');
    const post = http.expectOne(url);
    expect(post.request.body).toEqual({
      igdbGameId: '15',
      platformIgdbId: 6,
      launchboxGameId: 'lb-1',
      decision: 'confirmed',
    });
    post.flush({ ok: true });
    await confirmed;

    const cleared = service.clearDecision('15', 6, 'lb-1');
    const del = http.expectOne(url);
    expect(del.request.method).toBe('DELETE');
    expect(del.request.body).toEqual({
      igdbGameId: '15',
      platformIgdbId: 6,
      launchboxGameId: 'lb-1',
    });
    del.flush({ ok: true, cleared: true });
    await cleared;
    expect(outboxWriter.syncNow).toHaveBeenCalledTimes(2);
  });

  it('reads the status with the write token when there is one', async () => {
    token = 'device-token';
    const service = create();
    const status = service.getStatus();
    const request = http.expectOne(`${base}/status`);
    expect(request.request.method).toBe('GET');
    expect(request.request.headers.get(CLIENT_WRITE_TOKEN_HEADER_NAME)).toBe('device-token');
    request.flush({ status: null });
    await expect(status).resolves.toBeNull();
  });

  it('sends excluded platforms and the search to the list routes', async () => {
    const service = create();
    const list = { total: 0, items: [] };

    const suggestions = service.listSuggestions([46, 38]);
    const first = http.expectOne((request) => request.url === `${base}/suggestions`);
    expect(first.request.params.get('excludePlatformIds')).toBe('46,38');
    expect(first.request.params.has('search')).toBe(false);
    expect(first.request.headers.has(CLIENT_WRITE_TOKEN_HEADER_NAME)).toBe(false);
    first.flush(list);
    await expect(suggestions).resolves.toEqual(list);

    const missing = service.listFileMissing([]);
    const second = http.expectOne((request) => request.url === `${base}/file-missing`);
    expect(second.request.params.keys()).toEqual([]);
    second.flush(list);
    await missing;

    const entries = service.listUnmatchedEntries([7], ' zelda ');
    const third = http.expectOne((request) => request.url === `${base}/unmatched-entries`);
    expect(third.request.params.get('search')).toBe('zelda');
    expect(third.request.params.get('excludePlatformIds')).toBe('7');
    third.flush(list);
    await entries;
  });

  it('lists candidate games for an entry', async () => {
    const service = create();
    const games = service.listCandidates('lb/1', 'clock');
    const request = http.expectOne((req) => req.url === `${base}/entries/lb%2F1/candidates`);
    expect(request.request.params.get('search')).toBe('clock');
    request.flush({ entry: {}, items: [{ igdbGameId: '1', title: 'Clock Tower' }] });
    await expect(games).resolves.toEqual([{ igdbGameId: '1', title: 'Clock Tower' }]);
  });

  it('lists candidate entries for a game', async () => {
    const service = create();
    const entries = service.listEntryCandidates('42', 19, ' brain ');
    const request = http.expectOne((req) => req.url === `${base}/games/42/19/candidates`);
    expect(request.request.method).toBe('GET');
    expect(request.request.params.get('search')).toBe('brain');
    request.flush({ game: {}, items: [{ id: 'lb-1', title: 'Brain Lord' }] });
    await expect(entries).resolves.toEqual([{ id: 'lb-1', title: 'Brain Lord' }]);
  });
});
