import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import {
  IonButton,
  IonButtons,
  IonCheckbox,
  IonContent,
  IonHeader,
  IonItem,
  IonList,
  IonModal,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { GameEntry, Tag, TagChanges } from '../../core/models/game.models';
import {
  BulkTagRow,
  buildBulkTagRows,
  collectTagChanges,
  describeBulkTagRow,
  getNextBulkTagState,
  isBulkTagRowChanged,
} from './bulk-tag-selection';

@Component({
  selector: 'app-bulk-tag-modal',
  standalone: true,
  templateUrl: './bulk-tag-modal.component.html',
  styleUrls: ['./bulk-tag-modal.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonModal,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonContent,
    IonList,
    IonItem,
    IonCheckbox,
  ],
})
export class BulkTagModalComponent implements OnChanges {
  @Input() isOpen = false;
  @Input() isApplying = false;
  @Input() tags: readonly Tag[] = [];
  @Input() games: readonly GameEntry[] = [];
  /** Names what the tags change, such as "2 games (3 platforms) selected"; defaults to a game count. */
  @Input() subject = '';
  @Output() dismiss = new EventEmitter<void>();
  @Output() applyChanges = new EventEmitter<TagChanges>();

  rows: BulkTagRow[] = [];

  ngOnChanges(changes: SimpleChanges): void {
    // Only on open: a list refresh while the picker is up must not reset pending picks.
    if ('isOpen' in changes && this.isOpen) {
      this.rows = buildBulkTagRows(this.tags, this.games);
    }
  }

  get hasChanges(): boolean {
    return this.rows.some((row) => isBulkTagRowChanged(row));
  }

  describeRow(row: BulkTagRow): string {
    return describeBulkTagRow(row);
  }

  isRowChanged(row: BulkTagRow): boolean {
    return isBulkTagRowChanged(row);
  }

  onRowToggle(row: BulkTagRow, event: Event): void {
    row.state = getNextBulkTagState(row);

    // ion-checkbox flips `checked` itself and resets `indeterminate` after emitting ionChange,
    // so write our state back once its toggle has finished.
    const checkbox = event.target as HTMLIonCheckboxElement;
    queueMicrotask(() => {
      checkbox.checked = row.state === 'checked';
      checkbox.indeterminate = row.state === 'mixed';
    });
  }

  onApply(): void {
    if (this.hasChanges && !this.isApplying) {
      this.applyChanges.emit(collectTagChanges(this.rows));
    }
  }
}
