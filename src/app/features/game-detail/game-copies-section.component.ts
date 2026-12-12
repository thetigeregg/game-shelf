import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  inject,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertController,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  IonModal,
  IonSearchbar,
  IonSpinner,
  IonTitle,
  IonToolbar,
  ToastController,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add, ban, close, search } from 'ionicons/icons';
import { combineLatest } from 'rxjs';
import {
  addableCopyLocations,
  describeSourceCopy,
  effectivePlatformIgdbId,
  isManualOnlyPlatform,
  isSourceCopyCounted,
  normalizeGameCopies,
} from '../../core/data/game-copies';
import type { CopyLocation, GameCopy, GameEntry, SourceCopy } from '../../core/models/game.models';
import { CopySettingsService } from '../../core/services/copy-settings.service';
import { GameShelfService } from '../../core/services/game-shelf.service';
import {
  LaunchboxMatchService,
  type LaunchboxCandidateEntry,
} from '../../core/services/launchbox-match.service';

addIcons({ add, ban, close, search });

export interface ManualCopyChip {
  locationId: string;
  name: string;
}

export interface SourceCopyRow {
  copy: SourceCopy;
  description: string;
  counted: boolean;
}

/**
 * The Copies section of game detail: where the user has the game. Automatic copies come from
 * LaunchBox (with "Not this copy", and "Find in LaunchBox" to match an entry by hand); manual
 * copies are added and removed here.
 */
@Component({
  selector: 'app-game-copies-section',
  templateUrl: './game-copies-section.component.html',
  styleUrls: ['./game-copies-section.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonList,
    IonItem,
    IonLabel,
    IonButton,
    IonButtons,
    IonIcon,
    IonModal,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonContent,
    IonSearchbar,
    IonSpinner,
  ],
})
export class GameCopiesSectionComponent implements OnChanges {
  @Input({ required: true }) game!: GameEntry;
  /**
   * The game after a manual copy is saved. The host must pass it back as `game`: an input
   * still holding the old copies would undo the change on its next update.
   */
  @Output() gameChange = new EventEmitter<GameEntry>();

  private readonly copySettings = inject(CopySettingsService);
  private readonly gameShelfService = inject(GameShelfService);
  private readonly launchboxMatchService = inject(LaunchboxMatchService);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly changeDetector = inject(ChangeDetectorRef);

  private locations: CopyLocation[] = [];
  private manualOnlyPlatformIds: number[] = [];
  private copies: GameCopy[] = [];
  /** Entries rejected or undone here; hidden until the sync brings the rewritten copies. */
  private readonly rejectedEntryIds = new Set<string>();
  /** Entries matched here; shown until the sync brings the rewritten copies. */
  private pendingCopies: SourceCopy[] = [];
  private gameKey = '';
  private candidateRequest = 0;
  private candidateSearch = '';

  manualChips: ManualCopyChip[] = [];
  sourceRows: SourceCopyRow[] = [];
  manualOnly = false;
  canAddCopy = false;
  busy = false;

  pickerOpen = false;
  /** null while loading. */
  candidates: LaunchboxCandidateEntry[] | null | 'error' = null;
  readonly describeEntry = describeSourceCopy;

  constructor() {
    combineLatest([this.copySettings.locations$, this.copySettings.manualOnlyPlatformIds$])
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(([locations, manualOnlyPlatformIds]) => {
        this.locations = locations;
        this.manualOnlyPlatformIds = manualOnlyPlatformIds;
        this.rebuild();
      });
  }

  ngOnChanges(): void {
    const key = `${this.game.igdbGameId}::${String(this.game.platformIgdbId)}`;
    if (key !== this.gameKey) {
      this.gameKey = key;
      this.rejectedEntryIds.clear();
      this.pendingCopies = [];
      this.closePicker();
    }
    this.copies = normalizeGameCopies(this.game.copies);
    this.rebuild();
  }

  get isEmpty(): boolean {
    return this.manualChips.length === 0 && this.sourceRows.length === 0;
  }

  async addCopy(): Promise<void> {
    const addable = addableCopyLocations(this.locations, this.platformIgdbId, this.copies);
    if (addable.length === 0 || this.busy) {
      return;
    }

    // Busy while the dialog is open too, so a double tap can't stack two of them.
    this.setBusy(true);
    const alert = await this.alertController.create({
      header: 'Add copy',
      message: 'Where do you have this game?',
      inputs: addable.map((location) => ({
        type: 'checkbox' as const,
        label: location.name,
        value: location.id,
      })),
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Add', role: 'confirm' },
      ],
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss<{ values?: unknown }>();
    this.setBusy(false);
    const selected = Array.isArray(data?.values)
      ? data.values.filter((value): value is string => typeof value === 'string')
      : [];
    if (role !== 'confirm' || selected.length === 0) {
      return;
    }

    await this.updateCopies(selected, true);
  }

  async removeCopy(chip: ManualCopyChip): Promise<void> {
    await this.updateCopies([chip.locationId], false);
  }

  async rejectSourceCopy(row: SourceCopyRow): Promise<void> {
    if (this.busy) {
      return;
    }
    this.setBusy(true);
    const alert = await this.alertController.create({
      header: 'Not this copy?',
      message: `"${row.copy.title}" (${row.copy.label}) will no longer count as a copy of this game, and LaunchBox scans won't match it again.`,
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Not this copy', role: 'confirm', cssClass: 'alert-button-danger' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role !== 'confirm') {
      this.setBusy(false);
      return;
    }

    try {
      await this.launchboxMatchService.rejectMatch(
        this.game.igdbGameId,
        this.game.platformIgdbId,
        row.copy.entryId
      );
      this.rejectedEntryIds.add(row.copy.entryId);
      this.rebuild();
      await this.presentToast('Copy removed.');
    } catch {
      await this.presentToast('Unable to remove this copy. Check your connection.', 'danger');
    } finally {
      this.setBusy(false);
    }
  }

  openPicker(): void {
    if (this.busy || this.manualOnly) {
      return;
    }
    this.pickerOpen = true;
    void this.loadCandidates('');
  }

  closePicker(): void {
    this.pickerOpen = false;
    this.candidates = null;
    this.candidateRequest += 1;
    this.changeDetector.markForCheck();
  }

  onCandidateSearch(value: unknown): void {
    void this.loadCandidates(typeof value === 'string' ? value : '');
  }

  /** "Mega Man X5" or "Mega Man X5 and 2 more", for entries that already count elsewhere. */
  describeMatchedTo(entry: LaunchboxCandidateEntry): string {
    const titles = entry.matchedTo.map((game) => game.title);
    return titles.length > 1
      ? `${titles[0]} and ${String(titles.length - 1)} more`
      : titles.join('');
  }

  /**
   * Matches a LaunchBox entry to this game. An entry that already counts for another game (a
   * bundle, or the wrong pick) asks first; the other game keeps its match either way.
   */
  async matchEntry(entry: LaunchboxCandidateEntry): Promise<void> {
    if (this.busy) {
      return;
    }
    this.setBusy(true);
    if (entry.matchedTo.length > 0) {
      const others = entry.matchedTo.map((game) => game.title).join(', ');
      const alert = await this.alertController.create({
        header: 'Already a copy',
        message: `"${entry.title}" already counts as a copy of ${others}. Match it to ${this.gameTitle} too?`,
        buttons: [
          { text: 'Cancel', role: 'cancel' },
          { text: 'Match', role: 'confirm' },
        ],
      });
      await alert.present();
      const { role } = await alert.onDidDismiss();
      if (role !== 'confirm') {
        this.setBusy(false);
        return;
      }
    }

    const { igdbGameId, platformIgdbId } = this.game;
    const matchedGameKey = this.gameKey;
    try {
      await this.launchboxMatchService.confirmMatch(igdbGameId, platformIgdbId, entry.id);
    } catch (error) {
      // 400: the server refused the pair, e.g. a scan removed the entry while the list was open.
      if (error instanceof HttpErrorResponse && error.status === 400) {
        await this.presentToast(
          'This entry can no longer be matched. The list was refreshed.',
          'danger'
        );
        void this.loadCandidates(this.candidateSearch);
      } else {
        await this.presentToast('Unable to match this entry. Check your connection.', 'danger');
      }
      return;
    } finally {
      this.setBusy(false);
    }

    this.closePicker();
    this.rejectedEntryIds.delete(entry.id);
    this.pendingCopies = [
      ...this.pendingCopies.filter((copy) => copy.entryId !== entry.id),
      {
        source: 'launchbox',
        entryId: entry.id,
        title: entry.title,
        kind: entry.kind,
        label: entry.label,
        status: entry.status,
        ...(entry.fileName ? { fileName: entry.fileName } : {}),
      },
    ];
    this.rebuild();
    await this.presentUndoToast(`Matched "${entry.title}".`, async () => {
      // A pair rejected before goes back to rejected; clearing would let the scan match it again.
      if (entry.rejected) {
        await this.launchboxMatchService.rejectMatch(igdbGameId, platformIgdbId, entry.id);
      } else {
        await this.launchboxMatchService.clearDecision(igdbGameId, platformIgdbId, entry.id);
      }
      // The toast can outlive the page: another game's copies must not change.
      if (this.gameKey !== matchedGameKey) {
        return;
      }
      this.pendingCopies = this.pendingCopies.filter((copy) => copy.entryId !== entry.id);
      this.rejectedEntryIds.add(entry.id);
      this.rebuild();
    });
  }

  private get gameTitle(): string {
    return this.game.customTitle?.trim() || this.game.title;
  }

  private async loadCandidates(searchText: string): Promise<void> {
    const request = ++this.candidateRequest;
    this.candidateSearch = searchText;
    this.candidates = null;
    this.changeDetector.markForCheck();
    let result: LaunchboxCandidateEntry[] | 'error';
    try {
      result = await this.launchboxMatchService.listEntryCandidates(
        this.game.igdbGameId,
        this.game.platformIgdbId,
        searchText
      );
    } catch {
      result = 'error';
    }
    if (request === this.candidateRequest) {
      this.candidates = result;
      this.changeDetector.markForCheck();
    }
  }

  private get platformIgdbId(): number {
    return effectivePlatformIgdbId(this.game);
  }

  private async updateCopies(locationIds: string[], present: boolean): Promise<void> {
    this.setBusy(true);
    try {
      for (const locationId of locationIds) {
        const updated = await this.gameShelfService.setGameCopy(
          this.game.igdbGameId,
          this.game.platformIgdbId,
          locationId,
          present
        );
        // Show each saved copy right away, so a later failure doesn't hide the earlier ones.
        this.copies = normalizeGameCopies(updated.copies);
        this.rebuild();
        this.gameChange.emit(updated);
      }
    } catch {
      await this.presentToast('Unable to update copies.', 'danger');
    } finally {
      this.setBusy(false);
    }
  }

  private rebuild(): void {
    if (!this.gameKey) {
      return;
    }
    const namesById = new Map(this.locations.map((location) => [location.id, location.name]));
    this.manualChips = this.copies.map((copy) => ({
      locationId: copy.locationId,
      name: namesById.get(copy.locationId) ?? 'Unknown location',
    }));
    this.manualOnly = isManualOnlyPlatform(this.platformIgdbId, this.manualOnlyPlatformIds);
    const synced = this.game.sourceCopies ?? [];
    const syncedIds = new Set(synced.map((copy) => copy.entryId));
    this.sourceRows = [
      ...synced,
      ...this.pendingCopies.filter((copy) => !syncedIds.has(copy.entryId)),
    ]
      .filter((copy) => !this.rejectedEntryIds.has(copy.entryId))
      .map((copy) => ({
        copy,
        description: describeSourceCopy(copy),
        counted: isSourceCopyCounted(copy, this.manualOnly),
      }));
    this.canAddCopy =
      addableCopyLocations(this.locations, this.platformIgdbId, this.copies).length > 0;
    this.changeDetector.markForCheck();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.changeDetector.markForCheck();
  }

  private async presentUndoToast(message: string, undo: () => Promise<void>): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 5000,
      position: 'bottom',
      color: 'success',
      buttons: [
        {
          text: 'Undo',
          handler: () => {
            void undo().catch(() => this.presentToast('Unable to undo. Try again.', 'danger'));
          },
        },
      ],
    });
    await toast.present();
  }

  private async presentToast(
    message: string,
    color: 'primary' | 'danger' = 'primary'
  ): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 1600,
      position: 'bottom',
      color,
    });
    await toast.present();
  }
}
