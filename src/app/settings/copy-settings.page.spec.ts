import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const AlertController = function AlertController() {
    return undefined;
  };
  const ActionSheetController = function ActionSheetController() {
    return undefined;
  };
  return {
    AlertController,
    ActionSheetController,
    IonBackButton: {},
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonIcon: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
    IonListHeader: {},
    IonText: {},
    IonTitle: {},
    IonToolbar: {},
  };
});
vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
vi.mock('ionicons/icons', () => ({ add: {} }));

import { Router } from '@angular/router';
import { ActionSheetController, AlertController } from '@ionic/angular';
import type { CopyLocation } from '../core/models/game.models';
import { CopySettingsService } from '../core/services/copy-settings.service';
import { CopySettingsPage, describePlatformIds } from './copy-settings.page';

const VITA: CopyLocation = {
  id: 'ps-vita',
  name: 'PS Vita',
  kind: 'hardware',
  platformIgdbIds: [46],
};

describe('CopySettingsPage', () => {
  let locations: CopyLocation[];
  let manualOnly: number[];
  const settingsMock = {
    locations$: null,
    manualOnlyPlatformIds$: null,
    getLocations: vi.fn(() => locations),
    getManualOnlyPlatformIds: vi.fn(() => manualOnly),
    setLocations: vi.fn((next: CopyLocation[]) => {
      locations = next;
    }),
    setManualOnlyPlatformIds: vi.fn((next: number[]) => {
      manualOnly = next;
    }),
  };
  /** Each alert resolves with the next queued result. */
  let alertResults: Array<{ role: string; data?: unknown }>;
  let sheetChoice: string | undefined;
  const alertMock = { create: vi.fn() };
  const sheetMock = { create: vi.fn() };
  const routerMock = { navigateByUrl: vi.fn(() => Promise.resolve(true)) };

  function create(): CopySettingsPage {
    return TestBed.runInInjectionContext(() => new CopySettingsPage());
  }

  beforeEach(() => {
    vi.clearAllMocks();
    locations = [VITA];
    manualOnly = [46];
    alertResults = [];
    sheetChoice = undefined;
    alertMock.create.mockImplementation(() =>
      Promise.resolve({
        present: vi.fn().mockResolvedValue(undefined),
        onDidDismiss: vi.fn(() => Promise.resolve(alertResults.shift() ?? { role: 'cancel' })),
      })
    );
    sheetMock.create.mockImplementation(() =>
      Promise.resolve({
        present: vi.fn().mockResolvedValue(undefined),
        onDidDismiss: vi.fn(() => Promise.resolve({ data: sheetChoice })),
      })
    );
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: CopySettingsService, useValue: settingsMock },
        { provide: AlertController, useValue: alertMock },
        { provide: ActionSheetController, useValue: sheetMock },
        { provide: Router, useValue: routerMock },
      ],
    });
  });

  it('opens the LaunchBox review page', () => {
    create().openLaunchboxReview();
    expect(routerMock.navigateByUrl).toHaveBeenCalledWith('/settings/copies/launchbox');
  });

  it('describes platforms by name', () => {
    expect(describePlatformIds([46, 38])).toBe('PlayStation Vita, PlayStation Portable');
    expect(describePlatformIds([])).toBe('No platforms');
    expect(describePlatformIds([999999])).toBe('Platform 999999');
  });

  it('adds a location with a unique id and the chosen platforms', async () => {
    alertResults = [
      { role: 'confirm', data: { values: { name: ' PS Vita ' } } },
      { role: 'confirm', data: { values: [46, 'x'] } },
    ];
    await create().addLocation();
    expect(locations.at(-1)).toEqual({
      id: 'ps-vita-2',
      name: 'PS Vita',
      kind: 'other',
      platformIgdbIds: [46],
    });
  });

  it('stops adding when the name or platforms are cancelled', async () => {
    const page = create();
    alertResults = [{ role: 'confirm', data: { values: { name: '  ' } } }];
    await page.addLocation();
    alertResults = [{ role: 'confirm', data: { values: { name: 'Shelf' } } }, { role: 'cancel' }];
    await page.addLocation();
    expect(settingsMock.setLocations).not.toHaveBeenCalled();
  });

  it('renames, changes platforms, and deletes a location after confirmation', async () => {
    const page = create();

    sheetChoice = 'rename';
    alertResults = [{ role: 'confirm', data: { values: { name: 'Vita' } } }];
    await page.editLocation(VITA);
    expect(locations[0]?.name).toBe('Vita');

    sheetChoice = 'platforms';
    alertResults = [{ role: 'confirm', data: { values: [46, 38] } }];
    await page.editLocation(locations[0]);
    expect(locations[0]?.platformIgdbIds).toEqual([46, 38]);

    sheetChoice = 'delete';
    alertResults = [{ role: 'cancel' }];
    await page.editLocation(locations[0]);
    expect(locations).toHaveLength(1);
    alertResults = [{ role: 'confirm' }];
    await page.editLocation(locations[0]);
    expect(locations).toEqual([]);
  });

  it('ignores a dismissed action sheet and cancelled edits', async () => {
    const page = create();
    await page.editLocation(VITA);
    sheetChoice = 'rename';
    await page.editLocation(VITA);
    sheetChoice = 'platforms';
    await page.editLocation(VITA);
    expect(settingsMock.setLocations).not.toHaveBeenCalled();
  });

  it('edits manual-only platforms, pre-checking the current ones', async () => {
    const page = create();
    alertResults = [{ role: 'confirm', data: { values: [37] } }];
    await page.editManualOnlyPlatforms();

    const inputs = (
      alertMock.create.mock.calls[0]?.[0] as { inputs: Array<{ value: number; checked: boolean }> }
    ).inputs;
    expect(inputs.find((input) => input.value === 46)?.checked).toBe(true);
    expect(inputs.find((input) => input.value === 37)?.checked).toBe(false);
    expect(manualOnly).toEqual([37]);

    alertResults = [{ role: 'confirm', data: {} }];
    await page.editManualOnlyPlatforms();
    expect(manualOnly).toEqual([]);

    alertResults = [{ role: 'cancel' }];
    await page.editManualOnlyPlatforms();
    expect(settingsMock.setManualOnlyPlatformIds).toHaveBeenCalledTimes(2);
  });
});
