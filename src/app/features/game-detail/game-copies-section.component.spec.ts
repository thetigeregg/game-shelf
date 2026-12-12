import { HttpErrorResponse } from '@angular/common/http';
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
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonIcon: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
    IonModal: {},
    IonSearchbar: {},
    IonSpinner: {},
    IonTitle: {},
    IonToolbar: {},
  };
});
vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
vi.mock('ionicons/icons', () => ({ add: {}, ban: {}, close: {}, search: {} }));

import { AlertController, ToastController } from '@ionic/angular';
import type { CopyLocation, GameEntry, SourceCopy } from '../../core/models/game.models';
import { CopySettingsService } from '../../core/services/copy-settings.service';
import { GameShelfService } from '../../core/services/game-shelf.service';
import {
  LaunchboxMatchService,
  type LaunchboxCandidateEntry,
} from '../../core/services/launchbox-match.service';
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

const CANDIDATE: LaunchboxCandidateEntry = {
  id: 'lb-9',
  title: 'Persona 3 Portable (UMD)',
  platformName: 'Sony PSP',
  kind: 'nas',
  label: 'LaunchBox',
  status: 'present',
  fileName: 'Persona 3 Portable (USA).iso',
  hidden: false,
  score: 0.9,
  rejected: false,
  matchedTo: [],
};

interface ToastOptions {
  message: string;
  color: string;
  buttons?: Array<{ text: string; handler: () => void }>;
}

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
  const launchboxMock = {
    rejectMatch: vi.fn(),
    confirmMatch: vi.fn(),
    clearDecision: vi.fn(),
    listEntryCandidates: vi.fn(),
  };
  const toasts: ToastOptions[] = [];

  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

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
    toasts.length = 0;
    toastControllerMock.create.mockImplementation((options: ToastOptions) => {
      toasts.push(options);
      return Promise.resolve({ present: vi.fn().mockResolvedValue(undefined) });
    });
    gameShelfMock.setGameCopy.mockImplementation(
      (_id: string, _platform: number, locationId: string, present: boolean) =>
        Promise.resolve(game({ copies: present ? [{ locationId, addedAt: 'now' }] : [] }))
    );
    launchboxMock.rejectMatch.mockResolvedValue(undefined);
    launchboxMock.confirmMatch.mockResolvedValue(undefined);
    launchboxMock.clearDecision.mockResolvedValue(undefined);
    launchboxMock.listEntryCandidates.mockResolvedValue([CANDIDATE]);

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
    const emitted: GameEntry[] = [];
    component.gameChange.subscribe((entry) => emitted.push(entry));
    alertValues = ['ps-vita', 'psp'];

    await component.addCopy();

    expect(component.manualChips.map((chip) => chip.locationId)).toEqual(['ps-vita']);
    expect(emitted.map((entry) => entry.copies)).toEqual([
      [{ locationId: 'ps-vita', addedAt: 'now' }],
    ]);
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

  it('keeps the file name on automatic copies', () => {
    const component = create(game({ sourceCopies: [{ ...SOURCE, fileName: 'P3P.iso' }] }));
    expect(component.sourceRows[0]?.copy.fileName).toBe('P3P.iso');
  });

  it('opens the LaunchBox picker and searches entries', async () => {
    const component = create(game());
    component.openPicker();
    expect(component.pickerOpen).toBe(true);
    expect(component.candidates).toBeNull();
    await flush();
    expect(launchboxMock.listEntryCandidates).toHaveBeenCalledWith('15', 38, '');
    expect(component.candidates).toEqual([CANDIDATE]);

    component.onCandidateSearch('persona');
    await flush();
    expect(launchboxMock.listEntryCandidates).toHaveBeenLastCalledWith('15', 38, 'persona');
    component.onCandidateSearch(undefined);
    await flush();
    expect(launchboxMock.listEntryCandidates).toHaveBeenLastCalledWith('15', 38, '');

    component.closePicker();
    expect(component.pickerOpen).toBe(false);
    expect(component.candidates).toBeNull();
  });

  it('drops picker results that arrive late and shows load errors', async () => {
    let resolveFirst: ((items: unknown[]) => void) | undefined;
    launchboxMock.listEntryCandidates.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    const component = create(game());
    component.openPicker();
    component.closePicker();
    resolveFirst?.([CANDIDATE]);
    await flush();
    expect(component.candidates).toBeNull();

    launchboxMock.listEntryCandidates.mockRejectedValueOnce(new Error('down'));
    component.openPicker();
    await flush();
    expect(component.candidates).toBe('error');
  });

  it('does not open the picker while another action is running', async () => {
    const component = create(game());
    const adding = component.addCopy();
    component.openPicker();
    await adding;
    expect(component.pickerOpen).toBe(false);
  });

  it('matches an entry, shows it until the sync, and can undo', async () => {
    const component = create(game({ sourceCopies: [SOURCE] }));
    component.openPicker();
    await flush();
    await component.matchEntry(CANDIDATE);

    expect(alertControllerMock.create).not.toHaveBeenCalled();
    expect(launchboxMock.confirmMatch).toHaveBeenCalledWith('15', 38, 'lb-9');
    expect(component.pickerOpen).toBe(false);
    expect(component.sourceRows.map((row) => row.copy)).toEqual([
      SOURCE,
      {
        source: 'launchbox',
        entryId: 'lb-9',
        title: 'Persona 3 Portable (UMD)',
        kind: 'nas',
        label: 'LaunchBox',
        status: 'present',
        fileName: 'Persona 3 Portable (USA).iso',
      },
    ]);
    expect(toasts[0].message).toBe('Matched "Persona 3 Portable (UMD)".');

    // The synced copy replaces the pending one instead of doubling it.
    const synced: SourceCopy = { ...SOURCE, entryId: 'lb-9', title: 'Synced' };
    component.game = game({ sourceCopies: [SOURCE, synced] });
    component.ngOnChanges();
    expect(component.sourceRows.map((row) => row.copy.title)).toEqual([
      'Persona 3 Portable',
      'Synced',
    ]);

    toasts[0].buttons?.[0].handler();
    await flush();
    expect(launchboxMock.clearDecision).toHaveBeenCalledWith('15', 38, 'lb-9');
    expect(launchboxMock.rejectMatch).not.toHaveBeenCalled();
    expect(component.sourceRows.map((row) => row.copy.entryId)).toEqual(['lb-1']);
  });

  it('restores an earlier rejection on undo and reports a failed undo', async () => {
    launchboxMock.rejectMatch.mockRejectedValueOnce(new Error('down'));
    const component = create(game());
    await component.matchEntry({ ...CANDIDATE, rejected: true });

    toasts[0].buttons?.[0].handler();
    await flush();
    expect(launchboxMock.rejectMatch).toHaveBeenCalledWith('15', 38, 'lb-9');
    expect(launchboxMock.clearDecision).not.toHaveBeenCalled();
    expect(toasts[1]).toMatchObject({ message: 'Unable to undo. Try again.', color: 'danger' });
    expect(component.sourceRows).toHaveLength(1);
  });

  it('asks before matching an entry that already counts for another game', async () => {
    const component = create(game({ customTitle: 'P3P' }));
    const bundled = {
      ...CANDIDATE,
      matchedTo: [
        { igdbGameId: '1', platformIgdbId: 38, title: 'Persona 3', platform: 'PSP' },
        { igdbGameId: '2', platformIgdbId: 38, title: 'Persona 3 FES', platform: 'PSP' },
      ],
    };
    expect(component.describeMatchedTo(bundled)).toBe('Persona 3 and 1 more');
    expect(component.describeMatchedTo({ ...bundled, matchedTo: [bundled.matchedTo[0]] })).toBe(
      'Persona 3'
    );

    alertRole = 'cancel';
    await component.matchEntry(bundled);
    expect(alertControllerMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          '"Persona 3 Portable (UMD)" already counts as a copy of Persona 3, Persona 3 FES. Match it to P3P too?',
      })
    );
    expect(launchboxMock.confirmMatch).not.toHaveBeenCalled();
    expect(component.busy).toBe(false);

    alertRole = 'confirm';
    await component.matchEntry(bundled);
    expect(launchboxMock.confirmMatch).toHaveBeenCalledWith('15', 38, 'lb-9');
  });

  it('brings back an entry rejected earlier in the session when it is matched again', async () => {
    const component = create(game({ sourceCopies: [{ ...SOURCE, entryId: 'lb-9' }] }));
    await component.rejectSourceCopy(component.sourceRows[0]);
    expect(component.sourceRows).toEqual([]);
    await component.matchEntry(CANDIDATE);
    expect(component.sourceRows.map((row) => row.copy.entryId)).toEqual(['lb-9']);
  });

  it('keeps the picker open and reports a failed match, ignoring taps while busy', async () => {
    let fail: (() => void) | undefined;
    launchboxMock.confirmMatch.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          fail = () => {
            reject(new Error('down'));
          };
        })
    );
    const component = create(game());
    component.openPicker();
    const first = component.matchEntry(CANDIDATE);
    await component.matchEntry(CANDIDATE);
    expect(launchboxMock.confirmMatch).toHaveBeenCalledTimes(1);
    fail?.();
    await first;
    expect(component.pickerOpen).toBe(true);
    expect(component.sourceRows).toEqual([]);
    expect(toasts[0]).toMatchObject({
      message: 'Unable to match this entry. Check your connection.',
      color: 'danger',
    });
    expect(component.busy).toBe(false);
  });

  it('leaves another game alone when Undo is tapped after switching games', async () => {
    const component = create(game());
    await component.matchEntry(CANDIDATE);

    // Game B also counts lb-9 (a bundle) and is open when the toast's Undo is tapped.
    component.game = game({ igdbGameId: '16', sourceCopies: [{ ...SOURCE, entryId: 'lb-9' }] });
    component.ngOnChanges();
    toasts[0].buttons?.[0].handler();
    await flush();

    expect(launchboxMock.clearDecision).toHaveBeenCalledWith('15', 38, 'lb-9');
    expect(component.sourceRows.map((row) => row.copy.entryId)).toEqual(['lb-9']);
  });

  it('does not offer the picker on manual-only platforms', () => {
    manualOnly$.next([38]);
    const component = create(game());
    component.openPicker();
    expect(component.pickerOpen).toBe(false);
    expect(launchboxMock.listEntryCandidates).not.toHaveBeenCalled();
  });

  it('refreshes the list when the server refuses a match', async () => {
    launchboxMock.confirmMatch.mockRejectedValueOnce(
      new HttpErrorResponse({ status: 400, error: { error: 'No LaunchBox entry lb-9' } })
    );
    const component = create(game());
    component.openPicker();
    await flush();
    component.onCandidateSearch('persona');
    await flush();
    launchboxMock.listEntryCandidates.mockResolvedValueOnce([]);

    await component.matchEntry(CANDIDATE);
    await flush();

    expect(toasts[0]).toMatchObject({
      message: 'This entry can no longer be matched. The list was refreshed.',
      color: 'danger',
    });
    expect(launchboxMock.listEntryCandidates).toHaveBeenLastCalledWith('15', 38, 'persona');
    expect(component.candidates).toEqual([]);
    expect(component.pickerOpen).toBe(true);
  });
});
