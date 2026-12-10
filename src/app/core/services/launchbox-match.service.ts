import { HttpClient, HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { StrictHttpParameterCodec } from '../api/strict-http-parameter-codec';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from '../data/sync-outbox-writer';
import type { SourceCopyKind, SourceCopyStatus } from '../models/game.models';
import {
  CLIENT_WRITE_TOKEN_HEADER_NAME,
  ClientWriteAuthService,
} from './client-write-auth.service';

/** A LaunchBox entry as the review page shows it. */
export interface LaunchboxReviewEntry {
  id: string;
  title: string;
  platformName: string;
  kind: SourceCopyKind;
  label: string;
  status: SourceCopyStatus;
  /** File name only, or null for store links and empty paths. */
  fileName: string | null;
  hidden: boolean;
}

export interface LaunchboxReviewGame {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  platform: string | null;
}

export interface LaunchboxSuggestion {
  game: LaunchboxReviewGame;
  entry: LaunchboxReviewEntry;
  score: number | null;
  matchedVia: string | null;
  matchedName: string | null;
}

export interface LaunchboxFileMissingItem {
  game: LaunchboxReviewGame;
  entry: LaunchboxReviewEntry;
}

export interface LaunchboxCandidateGame extends LaunchboxReviewGame {
  score: number;
  /** The pair was rejected before; undoing a match restores that rejection. */
  rejected: boolean;
}

/** A LaunchBox entry a game could be matched to by hand, from the game's page. */
export interface LaunchboxCandidateEntry extends LaunchboxReviewEntry {
  score: number;
  /** The pair was rejected before; undoing a match restores that rejection. */
  rejected: boolean;
  /** Other Collection games the entry already counts as a copy of. */
  matchedTo: LaunchboxReviewGame[];
}

export interface LaunchboxReviewList<T> {
  total: number;
  items: T[];
}

export interface LaunchboxSourceStatus {
  lastScanAt: string | null;
  lastScanStatus: string | null;
  lastScanError: string | null;
  lastFullScanAt: string | null;
  lastSourceChangeAt: string | null;
  stale: boolean;
  staleAfterDays: number;
  fileCount: number | null;
  activeEntryCount: number | null;
  matchedGameCount: number | null;
  unknownPlatformNames: string[];
}

/**
 * Reads LaunchBox source health and review lists, and records match decisions. After a decision
 * the server rewrites the game's `sourceCopies`, so a sync right after brings the change to this
 * device. Mutations get the write token from the client-write-token interceptor; reads add it
 * here, since the interceptor only covers mutating methods.
 */
@Injectable({ providedIn: 'root' })
export class LaunchboxMatchService {
  private static readonly PARAM_ENCODER = new StrictHttpParameterCodec();
  private readonly httpClient = inject(HttpClient);
  private readonly clientWriteAuth = inject(ClientWriteAuthService);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });
  private readonly baseUrl = `${environment.gameApiBaseUrl.trim().replace(/\/+$/, '')}/v1/admin/launchbox`;
  private readonly url = `${this.baseUrl}/matches`;

  /** "Not this copy": rejects the match between a game and a LaunchBox entry. */
  async rejectMatch(igdbGameId: string, platformIgdbId: number, entryId: string): Promise<void> {
    await this.decide(igdbGameId, platformIgdbId, entryId, 'rejected');
  }

  /** Confirms a suggestion, or matches an entry to a game by hand. */
  async confirmMatch(igdbGameId: string, platformIgdbId: number, entryId: string): Promise<void> {
    await this.decide(igdbGameId, platformIgdbId, entryId, 'confirmed');
  }

  /**
   * Removes a decision (undo): a pair the scan matched goes back to the scan's state, and a
   * manual pair is removed.
   */
  async clearDecision(igdbGameId: string, platformIgdbId: number, entryId: string): Promise<void> {
    await firstValueFrom(
      this.httpClient.delete(this.url, {
        body: { igdbGameId, platformIgdbId, launchboxGameId: entryId },
      })
    );
    this.syncSoon();
  }

  async getStatus(): Promise<LaunchboxSourceStatus | null> {
    const response = await firstValueFrom(
      this.httpClient.get<{ status: LaunchboxSourceStatus | null }>(`${this.baseUrl}/status`, {
        headers: this.buildReadHeaders(),
      })
    );
    return response.status;
  }

  listSuggestions(
    excludePlatformIds: readonly number[]
  ): Promise<LaunchboxReviewList<LaunchboxSuggestion>> {
    return this.getList('suggestions', excludePlatformIds);
  }

  listFileMissing(
    excludePlatformIds: readonly number[]
  ): Promise<LaunchboxReviewList<LaunchboxFileMissingItem>> {
    return this.getList('file-missing', excludePlatformIds);
  }

  listUnmatchedEntries(
    excludePlatformIds: readonly number[],
    search = ''
  ): Promise<LaunchboxReviewList<LaunchboxReviewEntry>> {
    return this.getList('unmatched-entries', excludePlatformIds, search);
  }

  /** Collection games an entry could be matched to, closest title first. */
  async listCandidates(entryId: string, search = ''): Promise<LaunchboxCandidateGame[]> {
    const response = await firstValueFrom(
      this.httpClient.get<{ items: LaunchboxCandidateGame[] }>(
        `${this.baseUrl}/entries/${encodeURIComponent(entryId)}/candidates`,
        { headers: this.buildReadHeaders(), params: this.buildParams([], search) }
      )
    );
    return response.items;
  }

  /** LaunchBox entries a Collection game could be matched to, closest name first. */
  async listEntryCandidates(
    igdbGameId: string,
    platformIgdbId: number,
    search = ''
  ): Promise<LaunchboxCandidateEntry[]> {
    const response = await firstValueFrom(
      this.httpClient.get<{ items: LaunchboxCandidateEntry[] }>(
        `${this.baseUrl}/games/${encodeURIComponent(igdbGameId)}/${String(platformIgdbId)}/candidates`,
        { headers: this.buildReadHeaders(), params: this.buildParams([], search) }
      )
    );
    return response.items;
  }

  private async decide(
    igdbGameId: string,
    platformIgdbId: number,
    entryId: string,
    decision: 'confirmed' | 'rejected'
  ): Promise<void> {
    await firstValueFrom(
      this.httpClient.post(this.url, {
        igdbGameId,
        platformIgdbId,
        launchboxGameId: entryId,
        decision,
      })
    );
    this.syncSoon();
  }

  private getList<T>(
    path: string,
    excludePlatformIds: readonly number[],
    search = ''
  ): Promise<LaunchboxReviewList<T>> {
    return firstValueFrom(
      this.httpClient.get<LaunchboxReviewList<T>>(`${this.baseUrl}/${path}`, {
        headers: this.buildReadHeaders(),
        params: this.buildParams(excludePlatformIds, search),
      })
    );
  }

  private buildParams(excludePlatformIds: readonly number[], search: string): HttpParams {
    let params = new HttpParams({ encoder: LaunchboxMatchService.PARAM_ENCODER });
    if (excludePlatformIds.length > 0) {
      params = params.set('excludePlatformIds', excludePlatformIds.join(','));
    }
    if (search.trim()) {
      params = params.set('search', search.trim());
    }
    return params;
  }

  private syncSoon(): void {
    try {
      void this.outboxWriter?.syncNow?.().catch(() => undefined);
    } catch {
      // Syncing is best-effort; the next scheduled sync brings the change.
    }
  }

  private buildReadHeaders(): HttpHeaders {
    const token = this.clientWriteAuth.getToken();
    return token ? new HttpHeaders({ [CLIENT_WRITE_TOKEN_HEADER_NAME]: token }) : new HttpHeaders();
  }
}
