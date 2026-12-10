import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const ToastController = function ToastController() {
    return undefined;
  };
  return {
    ToastController,
    IonBackButton: {},
    IonButton: {},
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonIcon: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
    IonListHeader: {},
    IonModal: {},
    IonNote: {},
    IonRefresher: {},
    IonRefresherContent: {},
    IonSearchbar: {},
    IonSegment: {},
    IonSegmentButton: {},
    IonSpinner: {},
    IonTitle: {},
    IonToolbar: {},
  };
});
vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
vi.mock('ionicons/icons', () => ({ ban: {}, checkmark: {}, link: {} }));

import { ToastController } from '@ionic/angular';
import { CopySettingsService } from '../core/services/copy-settings.service';
import {
  LaunchboxMatchService,
  type LaunchboxReviewEntry,
  type LaunchboxSuggestion,
} from '../core/services/launchbox-match.service';
import { LaunchboxReviewPage } from './launchbox-review.page';

const ENTRY: LaunchboxReviewEntry = {
  id: 'lb-1',
  title: 'Final Fantasy Tactics: The Lion War',
  platformName: 'Sony Playstation',
  kind: 'nas',
  label: 'LaunchBox',
  status: 'present',
  fileName: 'Final Fantasy Tactics.chd',
  hidden: false,
};

const SUGGESTION: LaunchboxSuggestion = {
  game: { igdbGameId: '428', platformIgdbId: 7, title: 'Final Fantasy Tactics', platform: 'PS1' },
  entry: ENTRY,
  score: 0.74,
  matchedVia: 'title',
  matchedName: 'Final Fantasy Tactics: The Lion War',
};

const GAME = {
  igdbGameId: '19287',
  platformIgdbId: 7,
  title: 'Clock Tower',
  platform: 'PS1',
  score: 0.8,
  rejected: false,
};

interface ToastOptions {
  message: string;
  color: string;
  buttons?: Array<{ text: string; handler: () => void }>;
}

describe('LaunchboxReviewPage', () => {
  const launchbox = {
    getStatus: vi.fn(),
    listSuggestions: vi.fn(),
    listFileMissing: vi.fn(),
    listUnmatchedEntries: vi.fn(),
    listCandidates: vi.fn(),
    confirmMatch: vi.fn(),
    rejectMatch: vi.fn(),
    clearDecision: vi.fn(),
  };
  const settings = { getManualOnlyPlatformIds: vi.fn(() => [46]) };
  const toasts: ToastOptions[] = [];
  const toastController = {
    create: vi.fn((options: ToastOptions) => {
      toasts.push(options);
      return Promise.resolve({ present: vi.fn().mockResolvedValue(undefined) });
    }),
  };

  function create(): LaunchboxReviewPage {
    return TestBed.runInInjectionContext(() => new LaunchboxReviewPage());
  }

  async function flush(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    toasts.length = 0;
    launchbox.getStatus.mockResolvedValue(null);
    launchbox.listSuggestions.mockResolvedValue({ total: 1, items: [SUGGESTION] });
    launchbox.listFileMissing.mockResolvedValue({ total: 0, items: [] });
    launchbox.listUnmatchedEntries.mockResolvedValue({ total: 1, items: [ENTRY] });
    launchbox.listCandidates.mockResolvedValue([GAME]);
    launchbox.confirmMatch.mockResolvedValue(undefined);
    launchbox.rejectMatch.mockResolvedValue(undefined);
    launchbox.clearDecision.mockResolvedValue(undefined);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: LaunchboxMatchService, useValue: launchbox },
        { provide: CopySettingsService, useValue: settings },
        { provide: ToastController, useValue: toastController },
      ],
    });
  });

  it('loads the status and every list, leaving manual-only platforms out', async () => {
    const page = create();
    page.ionViewWillEnter();
    await flush();

    expect(page.status()).toBeNull();
    expect(page.suggestions()).toEqual({ total: 1, items: [SUGGESTION] });
    expect(page.fileMissing()).toEqual({ total: 0, items: [] });
    expect(launchbox.listSuggestions).toHaveBeenCalledWith([46]);
    expect(launchbox.listFileMissing).toHaveBeenCalledWith([46]);
    expect(launchbox.listUnmatchedEntries).toHaveBeenCalledWith([46], '');
    expect(page.countLabel(page.suggestions())).toBe('(1)');
  });

  it('shows an error state for whatever failed to load', async () => {
    launchbox.getStatus.mockRejectedValue(new Error('down'));
    launchbox.listSuggestions.mockRejectedValue(new Error('down'));
    const page = create();
    await page.loadAll();

    expect(page.status()).toBe('error');
    expect(page.suggestions()).toBe('error');
    expect(page.countLabel(page.suggestions())).toBe('');
    expect(page.countLabel(null)).toBe('');
    expect(page.unmatched()).toEqual({ total: 1, items: [ENTRY] });
  });

  it('completes the refresher after reloading', async () => {
    const page = create();
    const complete = vi.fn().mockResolvedValue(undefined);
    await page.refresh({ target: { complete } } as unknown as Event);
    expect(complete).toHaveBeenCalled();
    expect(launchbox.getStatus).toHaveBeenCalled();
  });

  it('switches tabs only to known values', () => {
    const page = create();
    page.onTabChange('fileMissing');
    expect(page.tab()).toBe('fileMissing');
    page.onTabChange('bogus');
    expect(page.tab()).toBe('fileMissing');
  });

  it('describes scores and cut-off lists', () => {
    const page = create();
    expect(page.describeScore(SUGGESTION)).toBe('74% match');
    expect(
      page.describeScore({ ...SUGGESTION, matchedVia: 'alternateName', matchedName: 'Alt' })
    ).toBe('74% match · alternate name "Alt"');
    expect(page.describeScore({ ...SUGGESTION, matchedVia: 'fileName' })).toBe(
      '74% match · file name'
    );
    expect(page.describeScore({ ...SUGGESTION, score: null })).toBeNull();
    expect(page.shownLabel({ total: 340, items: [SUGGESTION] })).toBe('Showing 1 of 340.');
    expect(page.shownLabel({ total: 1, items: [SUGGESTION] })).toBeNull();
  });

  it("confirms a suggestion, drops the entry's other suggestions, and can undo", async () => {
    const otherGame = { ...SUGGESTION, game: { ...SUGGESTION.game, igdbGameId: '999' } };
    const otherEntry = { ...SUGGESTION, entry: { ...ENTRY, id: 'lb-2' } };
    launchbox.listSuggestions.mockResolvedValue({
      total: 3,
      items: [SUGGESTION, otherGame, otherEntry],
    });
    const page = create();
    await page.loadAll();
    await page.confirm(SUGGESTION);

    expect(launchbox.confirmMatch).toHaveBeenCalledWith('428', 7, 'lb-1');
    expect(page.suggestions()).toEqual({ total: 1, items: [otherEntry] });
    // Missing and Unmatched can change once the entry counts, so they reload.
    expect(launchbox.listFileMissing).toHaveBeenCalledTimes(2);
    expect(launchbox.listUnmatchedEntries).toHaveBeenCalledTimes(2);
    expect(toasts[0].message).toBe(
      'Confirmed "Final Fantasy Tactics: The Lion War" for Final Fantasy Tactics.'
    );
    expect(page.isBusy(page.suggestionKey(SUGGESTION))).toBe(false);

    toasts[0].buttons?.[0].handler();
    await flush();
    expect(launchbox.clearDecision).toHaveBeenCalledWith('428', 7, 'lb-1');
    expect(launchbox.listSuggestions).toHaveBeenCalledTimes(2);
  });

  it("rejects only the one suggestion, leaving the entry's others", async () => {
    const otherGame = { ...SUGGESTION, game: { ...SUGGESTION.game, igdbGameId: '999' } };
    launchbox.listSuggestions.mockResolvedValue({ total: 2, items: [SUGGESTION, otherGame] });
    const page = create();
    await page.loadAll();
    await page.reject(SUGGESTION);
    expect(page.suggestions()).toEqual({ total: 1, items: [otherGame] });
    expect(launchbox.listFileMissing).toHaveBeenCalledTimes(1);
  });

  it('reports a failed toast without calling the saved decision a failure', async () => {
    const page = create();
    await page.loadAll();
    toastController.create.mockRejectedValueOnce(new Error('no toast'));
    await expect(page.confirm(SUGGESTION)).rejects.toThrow('no toast');
    expect(toasts).toEqual([]);
    expect(page.isBusy(page.suggestionKey(SUGGESTION))).toBe(false);
  });

  it('rejects a suggestion and reports a failed undo', async () => {
    launchbox.clearDecision.mockRejectedValue(new Error('down'));
    const page = create();
    await page.loadAll();
    await page.reject(SUGGESTION);

    expect(launchbox.rejectMatch).toHaveBeenCalledWith('428', 7, 'lb-1');
    expect(toasts[0].message).toMatch(/^Rejected/);
    toasts[0].buttons?.[0].handler();
    await flush();
    expect(toasts[1]).toMatchObject({ message: 'Unable to undo. Try again.', color: 'danger' });
  });

  it('keeps a suggestion when the decision fails, and ignores a second tap', async () => {
    let finish: (() => void) | undefined;
    launchbox.confirmMatch.mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          finish = () => {
            reject(new Error('down'));
          };
        })
    );
    const page = create();
    await page.loadAll();
    const first = page.confirm(SUGGESTION);
    await page.confirm(SUGGESTION);
    expect(launchbox.confirmMatch).toHaveBeenCalledTimes(1);

    finish?.();
    await first;
    expect(page.suggestions()).toEqual({ total: 1, items: [SUGGESTION] });
    expect(toasts[0]).toMatchObject({
      message: 'Unable to save the decision. Try again.',
      color: 'danger',
    });
  });

  it('searches LaunchBox entries and keeps the term for the searchbar', async () => {
    const page = create();
    page.onUnmatchedSearch('clock');
    await flush();
    expect(launchbox.listUnmatchedEntries).toHaveBeenLastCalledWith([46], 'clock');
    expect(page.unmatchedSearch()).toBe('clock');
    page.onUnmatchedSearch(undefined);
    await flush();
    expect(launchbox.listUnmatchedEntries).toHaveBeenLastCalledWith([46], '');
    expect(page.unmatchedSearch()).toBe('');
  });

  it('drops LaunchBox search results that arrive after a newer search', async () => {
    const resolvers: Array<(list: unknown) => void> = [];
    const rejecters: Array<(error: Error) => void> = [];
    launchbox.listUnmatchedEntries.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          resolvers.push(resolve);
          rejecters.push(reject);
        })
    );
    const newer = { total: 0, items: [] };
    const page = create();
    page.onUnmatchedSearch('mar');
    page.onUnmatchedSearch('mario');
    resolvers[1](newer);
    await flush();
    resolvers[0]({ total: 1, items: [ENTRY] });
    rejecters[0](new Error('late'));
    await flush();
    expect(page.unmatched()).toBe(newer);

    page.onUnmatchedSearch('zelda');
    page.onUnmatchedSearch('zeldas');
    rejecters[2](new Error('late'));
    rejecters[3](new Error('down'));
    await flush();
    expect(page.unmatched()).toBe('error');
  });

  it('matches an entry to a picked game and can undo', async () => {
    const page = create();
    await page.loadAll();
    page.openPicker(ENTRY);
    await flush();
    expect(launchbox.listCandidates).toHaveBeenCalledWith('lb-1', '');
    expect(page.candidates()).toEqual([GAME]);

    page.onCandidateSearch('clock');
    await flush();
    expect(launchbox.listCandidates).toHaveBeenLastCalledWith('lb-1', 'clock');

    await page.matchTo(GAME);
    expect(launchbox.confirmMatch).toHaveBeenCalledWith('19287', 7, 'lb-1');
    expect(page.pickerEntry()).toBeNull();
    expect(page.unmatched()).toEqual({ total: 0, items: [] });
    expect(toasts[0].message).toBe('Matched "Final Fantasy Tactics: The Lion War" to Clock Tower.');

    toasts[0].buttons?.[0].handler();
    await flush();
    expect(launchbox.clearDecision).toHaveBeenCalledWith('19287', 7, 'lb-1');
    expect(launchbox.listUnmatchedEntries).toHaveBeenCalledTimes(2);
    expect(launchbox.listFileMissing).toHaveBeenCalledTimes(3);
  });

  it('restores an earlier rejection when a manual match is undone', async () => {
    const page = create();
    page.openPicker(ENTRY);
    await flush();
    await page.matchTo({ ...GAME, rejected: true });
    toasts[0].buttons?.[0].handler();
    await flush();
    expect(launchbox.rejectMatch).toHaveBeenCalledWith('19287', 7, 'lb-1');
    expect(launchbox.clearDecision).not.toHaveBeenCalled();
  });

  it('keeps the picker open when matching fails', async () => {
    launchbox.confirmMatch.mockRejectedValue(new Error('down'));
    const page = create();
    page.openPicker(ENTRY);
    await page.matchTo(GAME);
    expect(page.pickerEntry()).toEqual(ENTRY);
    expect(toasts[0].message).toBe('Unable to match this entry. Try again.');
  });

  it('does nothing when matching with no entry open', async () => {
    const page = create();
    await page.matchTo(GAME);
    page.onCandidateSearch('x');
    expect(launchbox.confirmMatch).not.toHaveBeenCalled();
    expect(launchbox.listCandidates).not.toHaveBeenCalled();
  });

  it('drops candidate results that arrive after the picker closed or the search changed', async () => {
    let resolveFirst: ((games: unknown[]) => void) | undefined;
    launchbox.listCandidates.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );
    const page = create();
    page.openPicker(ENTRY);
    page.closePicker();
    resolveFirst?.([GAME]);
    await flush();
    expect(page.candidates()).toBeNull();

    let rejectFirst: ((error: Error) => void) | undefined;
    launchbox.listCandidates.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject;
        })
    );
    page.openPicker(ENTRY);
    page.onCandidateSearch('clock');
    rejectFirst?.(new Error('down'));
    await flush();
    expect(page.candidates()).toEqual([GAME]);

    launchbox.listCandidates.mockRejectedValueOnce(new Error('down'));
    page.onCandidateSearch('x');
    await flush();
    expect(page.candidates()).toBe('error');
  });
});
