import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const AlertController = function AlertController() {
    return undefined;
  };
  const ToastController = function ToastController() {
    return undefined;
  };
  return {
    AlertController,
    ToastController,
    IonButton: {},
    IonIcon: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
  };
});
vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
vi.mock('ionicons/icons', () => ({ add: {}, ban: {}, close: {} }));

import { AlertController, ToastController } from '@ionic/angular';
import type { CopyLocation, GameEntry, SourceCopy } from '../../core/models/game.models';
import { CopySettingsService } from '../../core/services/copy-settings.service';
import { GameShelfService } from '../../core/services/game-shelf.service';
import { LaunchboxMatchService } from '../../core/services/launchbox-match.service';
import { GameCopiesSectionComponent } from './game-copies-section.component';

const VITA: CopyLocation = {
  id: 'ps-vita',
  name: 'PS Vita',
  kind: 'hardware',
  platformIgdbIds: [46, 38],
};
const PSP: CopyLocation = { id: 'psp', name: 'PSP', kind: 'hardware', platformIgdbIds: [38] };
const DS: CopyLocation = {
  id: 'nintendo-ds',
  name: 'Nintendo DS',
  kind: 'hardware',
  platformIgdbIds: [20],
};

const SOURCE: SourceCopy = {
  source: 'launchbox',
  entryId: 'lb-1',
  title: 'Persona 3 Portable',
  kind: 'nas',
  label: 'LaunchBox',
  status: 'present',
};

function game(overrides: Partial<GameEntry> = {}): GameEntry {
  return {
    igdbGameId: '15',
    title: 'Persona 3 Portable',
    coverUrl: null,
    coverSource: 'none',
    platform: 'PSP',
    platformIgdbId: 38,
    releaseDate: null,
    releaseYear: null,
    listType: 'collection',
    createdAt: 'x',
    updatedAt: 'x',
    ...overrides,
  };
}

describe('GameCopiesSectionComponent', () => {
  let locations$: BehaviorSubject<CopyLocation[]>;
  let manualOnly$: BehaviorSubject<number[]>;
  let alertRole: string;
  let alertValues: unknown;
  const alertControllerMock = { create: vi.fn() };
  const toastControllerMock = { create: vi.fn() };
  const gameShelfMock = { setGameCopy: vi.fn() };
  const launchboxMock = { rejectMatch: vi.fn() };

  function create(entry: GameEntry): GameCopiesSectionComponent {
    const component = TestBed.runInInjectionContext(() => new GameCopiesSectionComponent());
    component.game = entry;
    component.ngOnChanges();
    return component;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    locations$ = new BehaviorSubject([VITA, PSP, DS]);
    manualOnly$ = new BehaviorSubject<number[]>([]);
    alertRole = 'confirm';
    alertValues = ['ps-vita'];
    alertControllerMock.create.mockImplementation(() =>
      Promise.resolve({
        present: vi.fn().mockResolvedValue(undefined),
        onDidDismiss: vi
          .fn()
          .mockImplementation(() =>
            Promise.resolve({ role: alertRole, data: { values: alertValues } })
          ),
      })
    );
    toastControllerMock.create.mockResolvedValue({ present: vi.fn().mockResolvedValue(undefined) });
    gameShelfMock.setGameCopy.mockImplementation(
      (_id: string, _platform: number, locationId: string, present: boolean) =>
        Promise.resolve(game({ copies: present ? [{ locationId, addedAt: 'now' }] : [] }))
    );
    launchboxMock.rejectMatch.mockResolvedValue(undefined);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: CopySettingsService,
          useValue: { locations$, manualOnlyPlatformIds$: manualOnly$ },
        },
        { provide: GameShelfService, useValue: gameShelfMock },
        { provide: LaunchboxMatchService, useValue: launchboxMock },
        { provide: AlertController, useValue: alertControllerMock },
        { provide: ToastController, useValue: toastControllerMock },
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
      ],
    });
  });

  it('lists manual copies by location name and automatic copies with their status', () => {
    const component = create(
      game({
        copies: [
          { locationId: 'psp', addedAt: 'x' },
          { locationId: 'old-shelf', addedAt: 'x' },
        ],
        sourceCopies: [SOURCE, { ...SOURCE, entryId: 'lb-2', status: 'fileMissing' }],
      })
    );

    expect(component.manualChips).toEqual([
      { locationId: 'psp', name: 'PSP' },
      { locationId: 'old-shelf', name: 'Unknown location' },
    ]);
    expect(component.sourceRows.map((row) => [row.description, row.counted])).toEqual([
      ['LaunchBox · file found', true],
      ['LaunchBox · file missing', false],
    ]);
    expect(component.canAddCopy).toBe(true); // PS Vita still fits a PSP game
    expect(component.isEmpty).toBe(false);
  });

  it('dims automatic copies on manual-only platforms and follows setting changes', () => {
    const component = create(game({ sourceCopies: [SOURCE] }));
    expect(component.sourceRows[0]?.counted).toBe(true);

    manualOnly$.next([38]);
    expect(component.manualOnly).toBe(true);
    expect(component.sourceRows[0]?.counted).toBe(false);
  });

  it('shows the empty state when a game has no copies and no location fits', () => {
    const component = create(game({ platformIgdbId: 6, platform: 'PC' }));
    expect(component.isEmpty).toBe(true);
    expect(component.canAddCopy).toBe(false);
  });

  it('adds the chosen locations and removes a copy', async () => {
    const component = create(game());
    alertValues = ['ps-vita', 'psp'];

    await component.addCopy();

    expect(alertControllerMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        inputs: [
          { type: 'checkbox', label: 'PS Vita', value: 'ps-vita' },
          { type: 'checkbox', label: 'PSP', value: 'psp' },
        ],
      })
    );
    expect(gameShelfMock.setGameCopy).toHaveBeenCalledWith('15', 38, 'ps-vita', true);
    expect(gameShelfMock.setGameCopy).toHaveBeenCalledWith('15', 38, 'psp', true);
    expect(component.manualChips.map((chip) => chip.locationId)).toEqual(['psp']);

    await component.removeCopy({ locationId: 'psp', name: 'PSP' });
    expect(gameShelfMock.setGameCopy).toHaveBeenLastCalledWith('15', 38, 'psp', false);
    expect(component.manualChips).toEqual([]);
    expect(component.busy).toBe(false);
  });

  it('does nothing when adding is cancelled, empty, or no location fits', async () => {
    const component = create(game());
    alertRole = 'cancel';
    await component.addCopy();
    alertRole = 'confirm';
    alertValues = undefined;
    await component.addCopy();
    expect(gameShelfMock.setGameCopy).not.toHaveBeenCalled();

    const pcGame = create(game({ platformIgdbId: 6 }));
    alertControllerMock.create.mockClear();
    await pcGame.addCopy();
    expect(alertControllerMock.create).not.toHaveBeenCalled();
  });

  it('shows copies saved before a later one fails', async () => {
    gameShelfMock.setGameCopy
      .mockResolvedValueOnce(game({ copies: [{ locationId: 'ps-vita', addedAt: 'now' }] }))
      .mockRejectedValueOnce(new Error('gone'));
    const component = create(game());
    alertValues = ['ps-vita', 'psp'];

    await component.addCopy();

    expect(component.manualChips.map((chip) => chip.locationId)).toEqual(['ps-vita']);
    expect(toastControllerMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'danger' })
    );
  });

  it('opens one dialog at a time', async () => {
    const component = create(game({ sourceCopies: [SOURCE] }));
    const [row] = component.sourceRows;
    const first = component.addCopy();
    await component.addCopy();
    await component.rejectSourceCopy(row);
    await first;
    expect(alertControllerMock.create).toHaveBeenCalledTimes(1);
    expect(component.busy).toBe(false);
  });

  it('reports a failed copy update', async () => {
    gameShelfMock.setGameCopy.mockRejectedValue(new Error('gone'));
    const component = create(game());
    await component.addCopy();
    expect(toastControllerMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Unable to update copies.', color: 'danger' })
    );
    expect(component.busy).toBe(false);
  });

  it('rejects an automatic copy after confirmation and hides it', async () => {
    const component = create(game({ sourceCopies: [SOURCE] }));
    const [row] = component.sourceRows;

    alertRole = 'cancel';
    await component.rejectSourceCopy(row);
    expect(launchboxMock.rejectMatch).not.toHaveBeenCalled();

    alertRole = 'confirm';
    await component.rejectSourceCopy(row);
    expect(launchboxMock.rejectMatch).toHaveBeenCalledWith('15', 38, 'lb-1');
    expect(component.sourceRows).toEqual([]);

    // Still hidden when the parent passes the not-yet-synced game again.
    component.game = game({ sourceCopies: [SOURCE] });
    component.ngOnChanges();
    expect(component.sourceRows).toEqual([]);

    // A different game starts fresh.
    component.game = game({ igdbGameId: '16', sourceCopies: [SOURCE] });
    component.ngOnChanges();
    expect(component.sourceRows).toHaveLength(1);
  });

  it('keeps the copy and reports a failed rejection', async () => {
    launchboxMock.rejectMatch.mockRejectedValue(new Error('offline'));
    const component = create(game({ sourceCopies: [SOURCE] }));
    const [row] = component.sourceRows;

    await component.rejectSourceCopy(row);

    expect(component.sourceRows).toHaveLength(1);
    expect(toastControllerMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'danger' })
    );
    expect(component.busy).toBe(false);
  });
});
