import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { Router } from '@angular/router';
import {
  ActionSheetController,
  AlertController,
  IonBackButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonIcon,
  IonText,
  IonItem,
  IonLabel,
  IonList,
  IonListHeader,
  IonTitle,
  IonToolbar,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import { add } from 'ionicons/icons';
import { buildCopyLocationId } from '../core/data/game-copies';
import { PLATFORM_CATALOG } from '../core/data/platform-catalog';
import type { CopyLocation } from '../core/models/game.models';
import { CopySettingsService } from '../core/services/copy-settings.service';

addIcons({ add });

const PLATFORMS = PLATFORM_CATALOG.filter(
  (platform): platform is typeof platform & { id: number } => typeof platform.id === 'number'
);
const PLATFORM_NAMES = new Map(PLATFORMS.map((platform) => [platform.id, platform.name]));

/** Platform names for display, in the order given; unknown ids show their number. */
export function describePlatformIds(platformIgdbIds: readonly number[]): string {
  if (platformIgdbIds.length === 0) {
    return 'No platforms';
  }
  return platformIgdbIds.map((id) => PLATFORM_NAMES.get(id) ?? `Platform ${String(id)}`).join(', ');
}

/** Settings → Copies: where manual copies live, and platforms where only those count. */
@Component({
  selector: 'app-copy-settings-page',
  templateUrl: './copy-settings.page.html',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonBackButton,
    IonTitle,
    IonContent,
    IonList,
    IonListHeader,
    IonItem,
    IonLabel,
    IonIcon,
    IonText,
  ],
})
export class CopySettingsPage {
  private readonly copySettings = inject(CopySettingsService);
  private readonly alertController = inject(AlertController);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly router = inject(Router);

  readonly locations$ = this.copySettings.locations$;
  readonly manualOnlyPlatformIds$ = this.copySettings.manualOnlyPlatformIds$;
  readonly describePlatforms = describePlatformIds;

  openLaunchboxReview(): void {
    void this.router.navigateByUrl('/settings/copies/launchbox');
  }

  async addLocation(): Promise<void> {
    const name = await this.promptName('Add location', '');
    if (name === null) {
      return;
    }
    const platformIgdbIds = await this.promptPlatforms(`Platforms for ${name}`, []);
    if (platformIgdbIds === null) {
      return;
    }
    const locations = this.copySettings.getLocations();
    this.copySettings.setLocations([
      ...locations,
      { id: buildCopyLocationId(name, locations), name, kind: 'other', platformIgdbIds },
    ]);
  }

  async editLocation(location: CopyLocation): Promise<void> {
    const sheet = await this.actionSheetController.create({
      header: location.name,
      buttons: [
        { text: 'Rename', data: 'rename' },
        { text: 'Platforms', data: 'platforms' },
        { text: 'Delete', role: 'destructive', data: 'delete' },
        { text: 'Cancel', role: 'cancel' },
      ],
    });
    await sheet.present();
    const { data } = await sheet.onDidDismiss<string>();

    if (data === 'rename') {
      const name = await this.promptName('Rename location', location.name);
      if (name !== null) {
        this.replaceLocation({ ...location, name });
      }
    } else if (data === 'platforms') {
      const platformIgdbIds = await this.promptPlatforms(
        `Platforms for ${location.name}`,
        location.platformIgdbIds
      );
      if (platformIgdbIds !== null) {
        this.replaceLocation({ ...location, platformIgdbIds });
      }
    } else if (data === 'delete') {
      await this.deleteLocation(location);
    }
  }

  async editManualOnlyPlatforms(): Promise<void> {
    const platformIgdbIds = await this.promptPlatforms(
      'Manual-only platforms',
      this.copySettings.getManualOnlyPlatformIds()
    );
    if (platformIgdbIds !== null) {
      this.copySettings.setManualOnlyPlatformIds(platformIgdbIds);
    }
  }

  private replaceLocation(updated: CopyLocation): void {
    this.copySettings.setLocations(
      this.copySettings
        .getLocations()
        .map((location) => (location.id === updated.id ? updated : location))
    );
  }

  private async deleteLocation(location: CopyLocation): Promise<void> {
    const alert = await this.alertController.create({
      header: `Delete ${location.name}?`,
      message:
        'Copies already marked at this location stay on their games and show as "Unknown location".',
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Delete', role: 'confirm', cssClass: 'alert-button-danger' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    if (role === 'confirm') {
      this.copySettings.setLocations(
        this.copySettings.getLocations().filter((candidate) => candidate.id !== location.id)
      );
    }
  }

  private async promptName(header: string, value: string): Promise<string | null> {
    const alert = await this.alertController.create({
      header,
      inputs: [{ name: 'name', type: 'text', value, placeholder: 'e.g. PS Vita' }],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Save', role: 'confirm' },
      ],
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss<{ values?: { name?: unknown } }>();
    const name = typeof data?.values?.name === 'string' ? data.values.name.trim() : '';
    return role === 'confirm' && name.length > 0 ? name : null;
  }

  private async promptPlatforms(
    header: string,
    selected: readonly number[]
  ): Promise<number[] | null> {
    const chosen = new Set(selected);
    const alert = await this.alertController.create({
      header,
      inputs: PLATFORMS.map((platform) => ({
        type: 'checkbox' as const,
        label: platform.name,
        value: platform.id,
        checked: chosen.has(platform.id),
      })),
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Save', role: 'confirm' },
      ],
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss<{ values?: unknown }>();
    if (role !== 'confirm') {
      return null;
    }
    return Array.isArray(data?.values)
      ? data.values.filter((value): value is number => typeof value === 'number')
      : [];
  }
}
