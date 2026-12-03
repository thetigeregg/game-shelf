import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { ModalController, ToastController } from '@ionic/angular';
import { EMPTY, Observable, combineLatest, from, of } from 'rxjs';
import { catchError, filter, first, map, switchMap, takeUntil, timeout } from 'rxjs/operators';
import type { GameEntry } from '../core/models/game.models';
import { DebugLogService } from '../core/services/debug-log.service';
import { GameShelfService } from '../core/services/game-shelf.service';
import { SeriesService, seriesListHasGame } from '../core/services/series.service';
import { SeriesDataService } from './series-data.service';
import { openSeriesList } from './series-navigation';

/** How long to wait for a series to load and show the completed game before giving up. */
const NEXT_UP_WAIT_MS = 15_000;
const TOAST_DURATION_MS = 5_000;

export interface SeriesNextUpNotice {
  listId: string;
  listName: string;
  nextUpTitle: string;
}

/**
 * When the user marks a game completed, shows what to play next in each tracked list that has
 * the game: "Next in Metal Gear Solid: Metal Gear Solid 3". Not on a series page, which shows it.
 */
@Injectable({ providedIn: 'root' })
export class SeriesNextUpToastService {
  private readonly gameShelfService = inject(GameShelfService);
  private readonly seriesService = inject(SeriesService);
  private readonly seriesDataService = inject(SeriesDataService);
  private readonly toastController = inject(ToastController);
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);
  private readonly debugLogService = inject(DebugLogService);
  private started = false;

  initialize(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const changes$ = this.gameShelfService.statusChanges$;
    changes$
      .pipe(
        // One game at a time: a bulk change across games isn't playing through a series.
        filter((change) => change.status === 'completed' && change.games.length === 1),
        filter(() => !this.isOnSeriesPage()),
        // A newer completion replaces a notice still waiting for its series to load.
        switchMap((change) => {
          const igdbGameId = change.games[0].igdbGameId;
          return this.findNextUp(change.games[0]).pipe(
            // The game is no longer completed: its notice would be wrong.
            takeUntil(
              changes$.pipe(
                filter(
                  (next) =>
                    next.status !== 'completed' &&
                    next.games.some((game) => game.igdbGameId === igdbGameId)
                )
              )
            ),
            // Waiting for the series may have taken the user to a series page meanwhile.
            filter((notices) => notices.length > 0 && !this.isOnSeriesPage()),
            switchMap((notices) => from(this.present(notices))),
            // One failed notice must not end the notices for the rest of the session.
            catchError((error: unknown) => {
              this.debugLogService.error('series.next_up_toast.failed', { error });
              return EMPTY;
            })
          );
        })
      )
      .subscribe();
  }

  private isOnSeriesPage(): boolean {
    return this.router.url.startsWith('/tabs/series/');
  }

  /** The next game of each tracked list that has the game, once the list shows it completed. */
  findNextUp(
    game: Pick<GameEntry, 'igdbGameId' | 'collectionIds'>
  ): Observable<SeriesNextUpNotice[]> {
    const lists = this.seriesService
      .listLists()
      .filter((list) => seriesListHasGame(list, game.igdbGameId, game.collectionIds ?? []));
    if (lists.length === 0) {
      return of([]);
    }
    const notices = lists.map((list) =>
      this.seriesDataService.watchList(list.id).pipe(
        map((overview): SeriesNextUpNotice | null | undefined => {
          if (overview === null || overview.error) {
            return null;
          }
          if (overview.loading || overview.timeline === null) {
            return undefined;
          }
          const entry = overview.timeline.entries.find(
            (candidate) => candidate.igdbGameId === game.igdbGameId
          );
          if (!entry?.visible) {
            return null;
          }
          // Wait for the library change to reach the timeline.
          if (entry.state !== 'completed') {
            return undefined;
          }
          const nextUp = overview.timeline.nextUp;
          return nextUp
            ? { listId: overview.list.id, listName: overview.name, nextUpTitle: nextUp.title }
            : null;
        }),
        first((notice) => notice !== undefined),
        timeout(NEXT_UP_WAIT_MS),
        catchError(() => of(null))
      )
    );
    return combineLatest(notices).pipe(
      map((results) => results.filter((notice): notice is SeriesNextUpNotice => notice != null))
    );
  }

  private async present(notices: SeriesNextUpNotice[]): Promise<void> {
    const [lead, ...others] = notices;
    const more = others.length === 0 ? '' : ` (+${String(others.length)} more series)`;
    const toast = await this.toastController.create({
      message: `Next in ${lead.listName}: ${lead.nextUpTitle}${more}`,
      duration: TOAST_DURATION_MS,
      position: 'bottom',
      buttons: [
        {
          text: 'View',
          handler: () => {
            void openSeriesList(this.router, this.modalController, lead.listId);
          },
        },
      ],
    });
    await toast.present();
  }
}
