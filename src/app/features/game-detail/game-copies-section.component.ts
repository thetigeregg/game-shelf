import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  Input,
  OnChanges,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertController,
  IonButton,
  IonIcon,
  IonItem,
  IonLabel,
  IonList,
  ToastController,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add, ban, close } from 'ionicons/icons';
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
import { LaunchboxMatchService } from '../../core/services/launchbox-match.service';

addIcons({ add, ban, close });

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
 * LaunchBox (read-only, with "Not this copy"); manual copies are added and removed here.
 */
@Component({
  selector: 'app-game-copies-section',
  templateUrl: './game-copies-section.component.html',
  styleUrls: ['./game-copies-section.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonList, IonItem, IonLabel, IonButton, IonIcon],
})
export class GameCopiesSectionComponent implements OnChanges {
  @Input({ required: true }) game!: GameEntry;

  private readonly copySettings = inject(CopySettingsService);
  private readonly gameShelfService = inject(GameShelfService);
  private readonly launchboxMatchService = inject(LaunchboxMatchService);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly changeDetector = inject(ChangeDetectorRef);

  private locations: CopyLocation[] = [];
  private manualOnlyPlatformIds: number[] = [];
  private copies: GameCopy[] = [];
  /** Entries rejected here; hidden until the sync brings the server's rewritten copies. */
  private readonly rejectedEntryIds = new Set<string>();
  private gameKey = '';

  manualChips: ManualCopyChip[] = [];
  sourceRows: SourceCopyRow[] = [];
  manualOnly = false;
  canAddCopy = false;
  busy = false;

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
    this.sourceRows = (this.game.sourceCopies ?? [])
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
