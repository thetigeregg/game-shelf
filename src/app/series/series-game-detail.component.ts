import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AlertController,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonSpinner,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { firstValueFrom } from 'rxjs';
import type { GameCatalogResult, ListType } from '../core/models/game.models';
import { GameDetailContentComponent } from '../features/game-detail/game-detail-content.component';
import { AddToLibraryWorkflowService } from '../features/game-search/add-to-library-workflow.service';
import { SeriesDataService } from './series-data.service';

/** IGDB's details for a timeline game outside the library, with Add to Library. */
@Component({
  selector: 'app-series-game-detail',
  templateUrl: './series-game-detail.component.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Modal content needs ion-page so the header and a full-height ion-content lay out.
  host: { class: 'ion-page' },
  imports: [
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonContent,
    IonSpinner,
    GameDetailContentComponent,
  ],
})
export class SeriesGameDetailComponent implements OnInit {
  @Input({ required: true }) igdbGameId = '';
  /** Shown in the header while IGDB's details load. */
  @Input() title = '';
  @Output() readonly dismissed = new EventEmitter<void>();

  private readonly seriesDataService = inject(SeriesDataService);
  private readonly addToLibraryWorkflow = inject(AddToLibraryWorkflowService);
  private readonly alertController = inject(AlertController);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  game: GameCatalogResult | null = null;
  loading = true;
  error = false;
  isInLibrary = false;
  isAdding = false;

  ngOnInit(): void {
    this.seriesDataService.library$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((library) => {
        this.isInLibrary = library.targets.has(this.igdbGameId);
        this.changeDetector.markForCheck();
      });
    void this.load();
  }

  async load(): Promise<void> {
    this.loading = true;
    this.error = false;
    this.changeDetector.markForCheck();
    try {
      this.game = await firstValueFrom(this.seriesDataService.getGame(this.igdbGameId));
    } catch {
      this.error = true;
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  async addToLibrary(): Promise<void> {
    if (!this.game || this.isInLibrary || this.isAdding) {
      return;
    }
    const listType = await this.pickListType();
    if (!listType) {
      return;
    }
    this.isAdding = true;
    this.changeDetector.markForCheck();
    try {
      const result = await this.addToLibraryWorkflow.addToLibrary(this.game, listType);
      if (result.status === 'added') {
        // The timeline row now opens the game's library detail instead.
        this.dismissed.emit();
      }
    } finally {
      this.isAdding = false;
      this.changeDetector.markForCheck();
    }
  }

  private async pickListType(): Promise<ListType | null> {
    let selected: ListType = 'collection';
    const alert = await this.alertController.create({
      header: 'Add to Library',
      message: 'Choose where to add this game.',
      inputs: [
        { type: 'radio', label: 'Collection', value: 'collection', checked: true },
        { type: 'radio', label: 'Wishlist', value: 'wishlist', checked: false },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Add',
          role: 'confirm',
          handler: (value: string) => {
            selected = value === 'wishlist' ? 'wishlist' : 'collection';
          },
        },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'confirm' ? selected : null;
  }
}
