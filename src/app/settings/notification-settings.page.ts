import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  IonBackButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonItem,
  IonLabel,
  IonList,
  IonSelect,
  IonSelectOption,
  IonTitle,
  IonToggle,
  IonToolbar,
  ToastController,
} from '@ionic/angular';
import { COMPAT_TRACKED_PLATFORMS } from '../core/data/emulation-compat-platforms';
import {
  NotificationService,
  ReleaseNotificationEventsPreference,
} from '../core/services/notification.service';
import { SyncEventsService } from '../core/services/sync-events.service';

/** Settings → Notifications: push opt-in, per-event toggles and compat platforms. */
@Component({
  selector: 'app-notification-settings-page',
  templateUrl: './notification-settings.page.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonList,
    IonItem,
    IonLabel,
    IonToggle,
    IonSelect,
    IonSelectOption,
  ],
})
export class NotificationSettingsPage {
  private readonly notificationService = inject(NotificationService);
  private readonly toastController = inject(ToastController);
  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly syncEvents = inject(SyncEventsService);

  readonly compatTrackedPlatforms = COMPAT_TRACKED_PLATFORMS;
  releaseNotificationsEnabled = this.notificationService.isReleaseNotificationsEnabled();
  releaseNotificationEvents: ReleaseNotificationEventsPreference =
    this.notificationService.readReleaseEventPreferences();
  compatNotificationPlatformIds: number[] = this.readCompatNotificationPlatformIds();

  constructor() {
    // Re-read after pulled setting changes so a later edit never saves a stale selection.
    this.syncEvents.changed$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.releaseNotificationsEnabled = this.notificationService.isReleaseNotificationsEnabled();
      this.releaseNotificationEvents = this.notificationService.readReleaseEventPreferences();
      this.compatNotificationPlatformIds = this.readCompatNotificationPlatformIds();
      this.changeDetectorRef.markForCheck();
    });
  }

  async onReleaseNotificationsEnabledChange(enabled: boolean): Promise<void> {
    const previousEnabledState = this.releaseNotificationsEnabled;
    const result = enabled
      ? await this.notificationService.enableReleaseNotifications()
      : await this.notificationService.disableReleaseNotifications();

    if (enabled) {
      this.releaseNotificationsEnabled = result.ok;
    } else {
      this.releaseNotificationsEnabled = result.ok ? false : previousEnabledState;
    }
    this.changeDetectorRef.markForCheck();
    await this.presentToast(result.message, result.ok ? 'primary' : 'warning');
  }

  onReleaseEventToggleChange(
    eventKey: keyof ReleaseNotificationEventsPreference,
    enabled: boolean
  ): void {
    this.releaseNotificationEvents = { ...this.releaseNotificationEvents, [eventKey]: enabled };
    this.notificationService.setReleaseEventPreferences(this.releaseNotificationEvents);
  }

  /** The select lists platforms that notify; storage keeps the inverse (muted) list. */
  onCompatNotificationPlatformsChange(value: unknown): void {
    const selected = new Set(
      Array.isArray(value) ? value.filter((id): id is number => typeof id === 'number') : []
    );
    const muted = this.compatTrackedPlatforms
      .map((platform) => platform.igdbId)
      .filter((igdbId) => !selected.has(igdbId));
    this.notificationService.setCompatMutedPlatformIds(muted);
    this.compatNotificationPlatformIds = this.readCompatNotificationPlatformIds();
  }

  private readCompatNotificationPlatformIds(): number[] {
    const muted = new Set(this.notificationService.readCompatMutedPlatformIds());
    return this.compatTrackedPlatforms
      .map((platform) => platform.igdbId)
      .filter((igdbId) => !muted.has(igdbId));
  }

  private async presentToast(message: string, color: 'primary' | 'warning'): Promise<void> {
    const toast = await this.toastController.create({
      message,
      duration: 1800,
      position: 'bottom',
      color,
    });
    await toast.present();
  }
}
