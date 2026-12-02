import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { IonProgressBar } from '@ionic/angular';

/** Progress bar with a fixed-width percentage beside it and "x of y finished" below. */
@Component({
  selector: 'app-series-progress',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IonProgressBar],
  template: `
    <div class="series-progress-row">
      <ion-progress-bar [value]="value"></ion-progress-bar>
      <span class="series-progress-percent">{{ percent }}%</span>
    </div>
    <p class="series-progress-count">{{ finished }} of {{ total }} finished</p>
  `,
  styles: `
    :host {
      display: block;
    }

    .series-progress-row {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    ion-progress-bar {
      flex: 1;
      height: 6px;
      border-radius: 3px;
    }

    /* Fixed width with even-width digits: 0% and 100% leave the bar the same size. */
    .series-progress-percent {
      flex: 0 0 auto;
      width: 2.9em;
      text-align: right;
      font-size: 0.85rem;
      font-variant-numeric: tabular-nums;
      color: var(--ion-color-medium);
    }

    .series-progress-count {
      margin: 4px 0 0;
      font-size: 0.85rem;
      color: var(--ion-color-medium);
    }
  `,
})
export class SeriesProgressComponent {
  @Input({ required: true }) finished = 0;
  @Input({ required: true }) total = 0;

  get value(): number {
    return this.total > 0 ? Math.min(this.finished / this.total, 1) : 0;
  }

  get percent(): number {
    return Math.round(this.value * 100);
  }
}
