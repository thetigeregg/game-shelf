import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const ToastController = function ToastController() {
    return undefined;
  };
  return {
    ToastController,
    IonBackButton: {},
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
    IonSelect: {},
    IonSelectOption: {},
    IonTitle: {},
    IonToggle: {},
    IonToolbar: {},
  };
});

import { ToastController } from '@ionic/angular';
import { COMPAT_TRACKED_PLATFORMS } from '../core/data/emulation-compat-platforms';
import {
  NotificationService,
  ReleaseNotificationEventsPreference,
} from '../core/services/notification.service';
import { SyncEventsService } from '../core/services/sync-events.service';
import { NotificationSettingsPage } from './notification-settings.page';

const ALL_EVENTS: ReleaseNotificationEventsPreference = {
  set: true,
  changed: true,
  removed: true,
  day: true,
  sale: true,
  compatibilityChanged: true,
};

describe('NotificationSettingsPage', () => {
  let mutedPlatformIds: number[];
  const notificationServiceMock = {
    isReleaseNotificationsEnabled: vi.fn(() => true),
    readReleaseEventPreferences: vi.fn(() => ({ ...ALL_EVENTS })),
    setReleaseEventPreferences: vi.fn(),
    enableReleaseNotifications: vi.fn(),
    disableReleaseNotifications: vi.fn(),
    readCompatMutedPlatformIds: vi.fn(() => mutedPlatformIds),
    setCompatMutedPlatformIds: vi.fn((ids: number[]) => {
      mutedPlatformIds = ids;
    }),
  };
  const toastPresent = vi.fn().mockResolvedValue(undefined);
  const toastCreate = vi.fn().mockResolvedValue({ present: toastPresent });

  beforeEach(() => {
    vi.clearAllMocks();
    mutedPlatformIds = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: NotificationService, useValue: notificationServiceMock },
        { provide: ToastController, useValue: { create: toastCreate } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
      ],
    });
  });

  function createPage(): NotificationSettingsPage {
    return TestBed.runInInjectionContext(() => new NotificationSettingsPage());
  }

  it('loads stored preferences, listing unmuted compat platforms as selected', () => {
    mutedPlatformIds = [8];
    const page = createPage();

    expect(page.releaseNotificationsEnabled).toBe(true);
    expect(page.releaseNotificationEvents).toEqual(ALL_EVENTS);
    expect(page.compatNotificationPlatformIds).toEqual(
      COMPAT_TRACKED_PLATFORMS.map((platform) => platform.igdbId).filter((id) => id !== 8)
    );
  });

  it('re-reads every preference when a sync pull changes settings', () => {
    const page = createPage();
    mutedPlatformIds = [9];
    notificationServiceMock.isReleaseNotificationsEnabled.mockReturnValueOnce(false);
    notificationServiceMock.readReleaseEventPreferences.mockReturnValueOnce({
      ...ALL_EVENTS,
      day: false,
    });

    TestBed.inject(SyncEventsService).emitChanged();

    expect(page.releaseNotificationsEnabled).toBe(false);
    expect(page.releaseNotificationEvents.day).toBe(false);
    expect(page.compatNotificationPlatformIds).not.toContain(9);
  });

  it('persists a single event toggle', () => {
    const page = createPage();

    page.onReleaseEventToggleChange('sale', false);

    expect(page.releaseNotificationEvents.sale).toBe(false);
    expect(notificationServiceMock.setReleaseEventPreferences).toHaveBeenCalledWith({
      ...ALL_EVENTS,
      sale: false,
    });
  });

  it('stores deselected compat platforms as muted', () => {
    const page = createPage();
    const allIds = COMPAT_TRACKED_PLATFORMS.map((platform) => platform.igdbId);

    page.onCompatNotificationPlatformsChange(allIds.filter((id) => id !== 8 && id !== 37));

    expect(notificationServiceMock.setCompatMutedPlatformIds).toHaveBeenCalledWith([8, 37]);
    expect(page.compatNotificationPlatformIds).toEqual(
      allIds.filter((id) => id !== 8 && id !== 37)
    );

    page.onCompatNotificationPlatformsChange(null);
    expect(page.compatNotificationPlatformIds).toEqual([]);
  });

  it('reflects the enable result and shows its message', async () => {
    notificationServiceMock.isReleaseNotificationsEnabled.mockReturnValueOnce(false);
    notificationServiceMock.enableReleaseNotifications.mockResolvedValueOnce({
      ok: false,
      message: 'denied',
    });
    const page = createPage();

    await page.onReleaseNotificationsEnabledChange(true);

    expect(page.releaseNotificationsEnabled).toBe(false);
    expect(toastCreate).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'denied', color: 'warning' })
    );
    expect(toastPresent).toHaveBeenCalledOnce();
  });

  it('turns off on successful disable and rolls back when disable fails', async () => {
    const page = createPage();

    notificationServiceMock.disableReleaseNotifications.mockResolvedValueOnce({
      ok: false,
      message: 'failed',
    });
    await page.onReleaseNotificationsEnabledChange(false);
    expect(page.releaseNotificationsEnabled).toBe(true);

    notificationServiceMock.disableReleaseNotifications.mockResolvedValueOnce({
      ok: true,
      message: 'disabled',
    });
    await page.onReleaseNotificationsEnabledChange(false);
    expect(page.releaseNotificationsEnabled).toBe(false);
    expect(toastCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'disabled', color: 'primary' })
    );
  });
});
