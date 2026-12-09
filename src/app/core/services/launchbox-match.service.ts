import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { SYNC_OUTBOX_WRITER, SyncOutboxWriter } from '../data/sync-outbox-writer';

/**
 * Records LaunchBox match decisions on the server. The server rewrites the game's
 * `sourceCopies` before replying, so a sync right after brings the change to this device.
 * The write token is added by the client-write-token interceptor (POST).
 */
@Injectable({ providedIn: 'root' })
export class LaunchboxMatchService {
  private readonly httpClient = inject(HttpClient);
  private readonly outboxWriter = inject<SyncOutboxWriter | null>(SYNC_OUTBOX_WRITER, {
    optional: true,
  });
  private readonly url = `${environment.gameApiBaseUrl.trim().replace(/\/+$/, '')}/v1/admin/launchbox/matches`;

  /** "Not this copy": rejects the match between a game and a LaunchBox entry. */
  async rejectMatch(igdbGameId: string, platformIgdbId: number, entryId: string): Promise<void> {
    await firstValueFrom(
      this.httpClient.post(this.url, {
        igdbGameId,
        platformIgdbId,
        launchboxGameId: entryId,
        decision: 'rejected',
      })
    );

    try {
      void this.outboxWriter?.syncNow?.().catch(() => undefined);
    } catch {
      // Syncing is best-effort; the next scheduled sync brings the change.
    }
  }
}
