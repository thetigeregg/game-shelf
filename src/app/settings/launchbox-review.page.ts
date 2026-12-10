import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonModal,
  IonRefresher,
  IonRefresherContent,
  IonSearchbar,
  IonSegment,
  IonSegmentButton,
  IonSpinner,
  IonTitle,
  IonToolbar,
  ToastController,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { ban, checkmark, link } from 'ionicons/icons';
import { describeSourceCopy } from '../core/data/game-copies';
import { CopySettingsService } from '../core/services/copy-settings.service';
import {
  LaunchboxMatchService,
  type LaunchboxCandidateGame,
  type LaunchboxFileMissingItem,
  type LaunchboxReviewEntry,
  type LaunchboxReviewList,
  type LaunchboxSourceStatus,
  type LaunchboxSuggestion,
} from '../core/services/launchbox-match.service';

addIcons({ ban, checkmark, link });

export type LaunchboxReviewTab = 'review' | 'fileMissing' | 'launchboxOnly';

/** A list on the page: null while loading, or 'error' when it failed to load. */
type ListState<T> = LaunchboxReviewList<T> | null | 'error';

/** Settings → Copies → LaunchBox: source health, the LaunchBox validation lists, and review. */
@Component({
  selector: 'app-launchbox-review-page',
  templateUrl: './launchbox-review.page.html',
  styleUrl: './launchbox-review.page.scss',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonButton,
    IonTitle,
    IonContent,
    IonRefresher,
    IonRefresherContent,
    IonList,
    IonListHeader,
    IonItem,
    IonLabel,
    IonIcon,
    IonSegment,
    IonSegmentButton,
    IonSearchbar,
    IonSpinner,
    IonModal,
  ],
})
export class LaunchboxReviewPage {
  private readonly launchbox = inject(LaunchboxMatchService);
  private readonly copySettings = inject(CopySettingsService);
  private readonly toastController = inject(ToastController);

  readonly tab = signal<LaunchboxReviewTab>('review');
  /** undefined while loading, null before the first scan, 'error' when it failed to load. */
  readonly status = signal<LaunchboxSourceStatus | null | undefined | 'error'>(undefined);
  readonly suggestions = signal<ListState<LaunchboxSuggestion>>(null);
  readonly fileMissing = signal<ListState<LaunchboxFileMissingItem>>(null);
  readonly unmatched = signal<ListState<LaunchboxReviewEntry>>(null);
  /** Keys of rows with a decision in flight, so their buttons can't be tapped twice. */
  readonly busy = signal<ReadonlySet<string>>(new Set());

  readonly pickerEntry = signal<LaunchboxReviewEntry | null>(null);
  readonly candidates = signal<LaunchboxCandidateGame[] | null | 'error'>(null);

  /** Kept in a signal so the searchbar shows it again when the tab is recreated. */
  readonly unmatchedSearch = signal('');

  readonly describeEntry = describeSourceCopy;
  private unmatchedRequest = 0;
  private candidateRequest = 0;

  ionViewWillEnter(): void {
    void this.loadAll();
  }

  async refresh(event: Event): Promise<void> {
    await this.loadAll();
    await (event.target as HTMLIonRefresherElement | null)?.complete();
  }

  async loadAll(): Promise<void> {
    await Promise.all([
      this.loadStatus(),
      this.loadSuggestions(),
      this.loadFileMissing(),
      this.loadUnmatched(),
    ]);
  }

  onTabChange(value: unknown): void {
    if (value === 'review' || value === 'fileMissing' || value === 'launchboxOnly') {
      this.tab.set(value);
    }
  }

  onUnmatchedSearch(value: unknown): void {
    this.unmatchedSearch.set(typeof value === 'string' ? value : '');
    void this.loadUnmatched();
  }

  /** "(12)" once a list has loaded, for the segment buttons. */
  countLabel(list: ListState<unknown>): string {
    return list === null || list === 'error' ? '' : `(${String(list.total)})`;
  }

  /** "Showing 200 of 340." when a list was cut off, otherwise null. */
  shownLabel(list: LaunchboxReviewList<unknown>): string | null {
    return list.total > list.items.length
      ? `Showing ${String(list.items.length)} of ${String(list.total)}.`
      : null;
  }

  isBusy(key: string): boolean {
    return this.busy().has(key);
  }

  /** Unique per game copy and entry; also used to track Missing rows. */
  suggestionKey(item: Pick<LaunchboxSuggestion, 'game' | 'entry'>): string {
    return `${item.game.igdbGameId}:${String(item.game.platformIgdbId)}:${item.entry.id}`;
  }

  /** "74% · alternate name "Osu! Tatakae! Ouendan"", or null without a score. */
  describeScore(item: LaunchboxSuggestion): string | null {
    if (item.score === null) {
      return null;
    }
    const percent = `${String(Math.round(item.score * 100))}% match`;
    if (item.matchedVia === 'alternateName' && item.matchedName) {
      return `${percent} · alternate name "${item.matchedName}"`;
    }
    if (item.matchedVia === 'fileName') {
      return `${percent} · file name`;
    }
    return percent;
  }

  async confirm(item: LaunchboxSuggestion): Promise<void> {
    await this.decide(item, 'confirmed');
  }

  async reject(item: LaunchboxSuggestion): Promise<void> {
    await this.decide(item, 'rejected');
  }

  openPicker(entry: LaunchboxReviewEntry): void {
    this.pickerEntry.set(entry);
    void this.loadCandidates('');
  }

  closePicker(): void {
    this.pickerEntry.set(null);
    this.candidates.set(null);
    this.candidateRequest += 1;
  }

  onCandidateSearch(value: unknown): void {
    void this.loadCandidates(typeof value === 'string' ? value : '');
  }

  async matchTo(game: LaunchboxCandidateGame): Promise<void> {
    const entry = this.pickerEntry();
    if (!entry || this.isBusy(entry.id)) {
      return;
    }
    this.setBusy(entry.id, true);
    try {
      await this.launchbox.confirmMatch(game.igdbGameId, game.platformIgdbId, entry.id);
    } catch {
      await this.showError('Unable to match this entry. Try again.');
      return;
    } finally {
      this.setBusy(entry.id, false);
    }
    this.closePicker();
    this.unmatched.update((list) => removeItem(list, (item) => item.id === entry.id));
    void this.loadFileMissing();
    await this.showUndoToast(`Matched "${entry.title}" to ${game.title}.`, async () => {
      // A pair rejected before goes back to rejected; clearing would let the scan match it again.
      if (game.rejected) {
        await this.launchbox.rejectMatch(game.igdbGameId, game.platformIgdbId, entry.id);
      } else {
        await this.launchbox.clearDecision(game.igdbGameId, game.platformIgdbId, entry.id);
      }
      await this.loadAll();
    });
  }

  private async decide(
    item: LaunchboxSuggestion,
    decision: 'confirmed' | 'rejected'
  ): Promise<void> {
    const key = this.suggestionKey(item);
    if (this.isBusy(key)) {
      return;
    }
    const { igdbGameId, platformIgdbId } = item.game;
    this.setBusy(key, true);
    try {
      if (decision === 'confirmed') {
        await this.launchbox.confirmMatch(igdbGameId, platformIgdbId, item.entry.id);
      } else {
        await this.launchbox.rejectMatch(igdbGameId, platformIgdbId, item.entry.id);
      }
    } catch {
      await this.showError('Unable to save the decision. Try again.');
      return;
    } finally {
      this.setBusy(key, false);
    }
    if (decision === 'confirmed') {
      // The entry now belongs to this game, so its other suggestions are no longer offered.
      this.suggestions.update((list) => removeItem(list, (row) => row.entry.id === item.entry.id));
      void Promise.all([this.loadFileMissing(), this.loadUnmatched()]);
    } else {
      this.suggestions.update((list) => removeItem(list, (row) => this.suggestionKey(row) === key));
    }
    const verb = decision === 'confirmed' ? 'Confirmed' : 'Rejected';
    await this.showUndoToast(`${verb} "${item.entry.title}" for ${item.game.title}.`, async () => {
      await this.launchbox.clearDecision(igdbGameId, platformIgdbId, item.entry.id);
      await this.loadAll();
    });
  }

  private async loadStatus(): Promise<void> {
    try {
      this.status.set(await this.launchbox.getStatus());
    } catch {
      this.status.set('error');
    }
  }

  private async loadSuggestions(): Promise<void> {
    await this.loadList(this.suggestions, () =>
      this.launchbox.listSuggestions(this.excludedPlatformIds())
    );
  }

  private async loadFileMissing(): Promise<void> {
    await this.loadList(this.fileMissing, () =>
      this.launchbox.listFileMissing(this.excludedPlatformIds())
    );
  }

  private async loadUnmatched(): Promise<void> {
    // Searches can overlap, so only the latest request may set the list.
    const request = ++this.unmatchedRequest;
    try {
      const list = await this.launchbox.listUnmatchedEntries(
        this.excludedPlatformIds(),
        this.unmatchedSearch()
      );
      if (request === this.unmatchedRequest) {
        this.unmatched.set(list);
      }
    } catch {
      if (request === this.unmatchedRequest) {
        this.unmatched.set('error');
      }
    }
  }

  private async loadList<T>(
    target: WritableSignal<ListState<T>>,
    load: () => Promise<LaunchboxReviewList<T>>
  ): Promise<void> {
    try {
      target.set(await load());
    } catch {
      target.set('error');
    }
  }

  private async loadCandidates(search: string): Promise<void> {
    const entry = this.pickerEntry();
    if (!entry) {
      return;
    }
    const request = ++this.candidateRequest;
    this.candidates.set(null);
    try {
      const games = await this.launchbox.listCandidates(entry.id, search);
      if (request === this.candidateRequest) {
        this.candidates.set(games);
      }
    } catch {
      if (request === this.candidateRequest) {
        this.candidates.set('error');
      }
    }
  }

  /** Manual-only platforms: their LaunchBox copies don't count, so they'd only be noise here. */
  private excludedPlatformIds(): number[] {
    return this.copySettings.getManualOnlyPlatformIds();
  }

  private setBusy(key: string, busy: boolean): void {
    this.busy.update((current) => {
      const next = new Set(current);
      if (busy) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }

  private async showUndoToast(message: string, undo: () => Promise<void>): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 5000,
      color: 'success',
      buttons: [
        {
          text: 'Undo',
          handler: () => {
            void undo().catch(() => this.showError('Unable to undo. Try again.'));
          },
        },
      ],
    });
    await toast.present();
  }

  private async showError(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 3000, color: 'danger' });
    await toast.present();
  }
}

function removeItem<T>(list: ListState<T>, matches: (item: T) => boolean): ListState<T> {
  if (list === null || list === 'error') {
    return list;
  }
  const items = list.items.filter((item) => !matches(item));
  return { total: Math.max(0, list.total - (list.items.length - items.length)), items };
}
