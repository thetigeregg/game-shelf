import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const ModalController = function ModalController() {
    return undefined;
  };
  const ToastController = function ToastController() {
    return undefined;
  };
  return {
    ModalController,
    ToastController,
    IonButton: {},
    IonItem: {},
    IonLabel: {},
    IonList: {},
  };
});

import { ModalController, ToastController } from '@ionic/angular';
import type { SeriesList, SeriesTimelineEntry } from '../core/models/series.models';
import { DebugLogService } from '../core/services/debug-log.service';
import { GameShelfService, type GameStatusChange } from '../core/services/game-shelf.service';
import { SeriesService } from '../core/services/series.service';
import { GameSeriesSectionComponent } from './game-series-section.component';
import {
  SeriesDataService,
  type GameSeriesInfo,
  type GameSeriesRow,
  type SeriesOverview,
} from './series-data.service';
import { CLOSES_FOR_SERIES_CLASS, openSeriesList } from './series-navigation';
import { SeriesNextUpToastService } from './series-next-up-toast.service';

function makeList(id: string, igdbCollectionId: number | null): SeriesList {
  return {
    id,
    igdbCollectionId,
    igdbName: id,
    customName: null,
    showRemakes: false,
    showRemasters: false,
    showMobileGames: false,
    manualOrder: null,
    games: [],
    seenGameIds: null,
  } as SeriesList;
}

function entry(
  igdbGameId: string,
  title: string,
  state: SeriesTimelineEntry['state'],
  visible = true
): SeriesTimelineEntry {
  return { igdbGameId, title, state, visible } as SeriesTimelineEntry;
}

function overview(
  list: SeriesList,
  entries: SeriesTimelineEntry[],
  extra: Partial<SeriesOverview> = {}
): SeriesOverview {
  return {
    list,
    name: `${list.id} name`,
    loading: false,
    error: false,
    newGameIds: new Set<string>(),
    timeline: {
      entries,
      totalCount: entries.length,
      finishedCount: 0,
      nextUp: entries.find((candidate) => candidate.state === 'nextUp') ?? null,
    },
    ...extra,
  };
}

function sheet(dismissed = true, closable = true) {
  return {
    classList: {
      contains: (name: string) => closable && name === CLOSES_FOR_SERIES_CLASS,
    },
    dismiss: vi.fn().mockResolvedValue(dismissed),
  };
}

describe('openSeriesList', () => {
  it('closes open sheets, then opens the list', async () => {
    const sheets = [sheet()];
    const modalController = {
      getTop: vi.fn().mockImplementation(() => Promise.resolve(sheets.pop())),
    };
    const router = { navigate: vi.fn().mockResolvedValue(true) };

    await expect(
      openSeriesList(router as never, modalController as never, 'igdb:44')
    ).resolves.toBe(true);

    expect(modalController.getTop).toHaveBeenCalledTimes(2);
    expect(router.navigate).toHaveBeenCalledWith(['/tabs/series', 'igdb:44']);
  });

  it('stays put when a sheet refuses to close', async () => {
    const modalController = {
      getTop: vi.fn().mockResolvedValue(sheet(false)),
    };
    const router = { navigate: vi.fn() };

    await expect(
      openSeriesList(router as never, modalController as never, 'igdb:44')
    ).resolves.toBe(false);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('leaves an editor open, with its unsaved changes, and stays put', async () => {
    const editor = sheet(true, false);
    const modalController = { getTop: vi.fn().mockResolvedValue(editor) };
    const router = { navigate: vi.fn() };

    await expect(
      openSeriesList(router as never, modalController as never, 'igdb:44')
    ).resolves.toBe(false);
    expect(editor.dismiss).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('gives up closing after a few sheets that stay on top', async () => {
    const top = sheet();
    const modalController = { getTop: vi.fn().mockResolvedValue(top) };
    const router = { navigate: vi.fn().mockResolvedValue(true) };

    await openSeriesList(router as never, modalController as never, 'igdb:44');

    expect(top.dismiss).toHaveBeenCalledTimes(5);
    expect(router.navigate).toHaveBeenCalled();
  });
});

describe('SeriesNextUpToastService', () => {
  let statusChanges$: Subject<GameStatusChange>;
  let lists: SeriesList[];
  let overviews: Map<string, BehaviorSubject<SeriesOverview | null>>;
  let toast: { present: ReturnType<typeof vi.fn> };
  const toastController = { create: vi.fn() };
  const modalController = { getTop: vi.fn().mockResolvedValue(undefined) };
  const router = { url: '/tabs/collection', navigate: vi.fn().mockResolvedValue(true) };
  const debugLog = { error: vi.fn() };

  const metalGear = makeList('igdb:44', 44);
  const custom = { ...makeList('custom:a', null), manualOrder: ['1'] };
  const completedChange = (igdbGameId = '1', collectionIds = [44]): GameStatusChange => ({
    games: [{ igdbGameId, collectionIds }],
    status: 'completed',
  });

  function create(): SeriesNextUpToastService {
    const service = TestBed.inject(SeriesNextUpToastService);
    service.initialize();
    return service;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    statusChanges$ = new Subject();
    lists = [metalGear];
    overviews = new Map();
    toast = { present: vi.fn().mockResolvedValue(undefined) };
    toastController.create.mockReset().mockResolvedValue(toast);
    router.url = '/tabs/collection';
    router.navigate.mockClear();
    debugLog.error.mockClear();

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: GameShelfService, useValue: { statusChanges$ } },
        { provide: SeriesService, useValue: { listLists: () => lists } },
        {
          provide: SeriesDataService,
          useValue: {
            watchList: (id: string) => {
              const subject = overviews.get(id) ?? new BehaviorSubject<SeriesOverview | null>(null);
              overviews.set(id, subject);
              return subject;
            },
          },
        },
        { provide: ToastController, useValue: toastController },
        { provide: ModalController, useValue: modalController },
        { provide: Router, useValue: router },
        { provide: DebugLogService, useValue: debugLog },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setOverview(list: SeriesList, value: SeriesOverview | null): void {
    const subject = overviews.get(list.id);
    if (subject) {
      subject.next(value);
    } else {
      overviews.set(list.id, new BehaviorSubject(value));
    }
  }

  it('names the next game once the timeline shows the game completed', async () => {
    create();
    setOverview(metalGear, overview(metalGear, [], { loading: true, timeline: null }));

    statusChanges$.next(completedChange());
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'nextUp'),
        entry('2', 'Metal Gear 2', 'notPlayed'),
      ])
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(toastController.create).not.toHaveBeenCalled();

    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Next in igdb:44 name: Metal Gear 2', duration: 5000 })
    );
    expect(toast.present).toHaveBeenCalled();
  });

  it('counts the other series and opens the first one from View', async () => {
    lists = [metalGear, custom];
    create();
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );
    setOverview(
      custom,
      overview(custom, [entry('1', 'Metal Gear', 'completed'), entry('3', 'Snatcher', 'nextUp')])
    );

    statusChanges$.next(completedChange());
    await vi.advanceTimersByTimeAsync(0);

    const options = toastController.create.mock.calls[0][0] as {
      message: string;
      buttons: Array<{ handler: () => void }>;
    };
    expect(options.message).toBe('Next in igdb:44 name: Metal Gear 2 (+1 more series)');
    options.buttons[0].handler();
    await vi.advanceTimersByTimeAsync(0);
    expect(router.navigate).toHaveBeenCalledWith(['/tabs/series', 'igdb:44']);
  });

  it('shows nothing for a series that is finished, hides the game, or fails', async () => {
    lists = [metalGear, custom, makeList('igdb:9', 9)];
    create();
    setOverview(metalGear, overview(metalGear, [entry('1', 'Metal Gear', 'completed')]));
    setOverview(custom, overview(custom, [entry('1', 'Metal Gear', 'completed', false)]));
    setOverview(lists[2], overview(lists[2], [], { error: true, timeline: null }));

    statusChanges$.next(completedChange('1', [44, 9]));
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).not.toHaveBeenCalled();
  });

  it('gives up on a series that never loads', async () => {
    create();
    setOverview(metalGear, overview(metalGear, [], { loading: true, timeline: null }));

    statusChanges$.next(completedChange());
    await vi.advanceTimersByTimeAsync(15_000);

    expect(toastController.create).not.toHaveBeenCalled();
  });

  it('ignores other statuses, bulk changes, untracked games and series pages', async () => {
    create();
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );

    statusChanges$.next({ ...completedChange(), status: 'playing' });
    statusChanges$.next({
      games: [...completedChange().games, { igdbGameId: '2', collectionIds: [44] }],
      status: 'completed',
    });
    statusChanges$.next(completedChange('99', []));
    router.url = '/tabs/series/igdb:44';
    statusChanges$.next(completedChange());
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).not.toHaveBeenCalled();
  });

  it('starts once, and logs a toast that fails to show', async () => {
    const service = create();
    service.initialize();
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );
    toastController.create.mockRejectedValueOnce(new Error('boom'));

    statusChanges$.next(completedChange());
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).toHaveBeenCalledTimes(1);
    expect(debugLog.error).toHaveBeenCalledWith('series.next_up_toast.failed', expect.anything());

    // A failed notice doesn't stop the next one.
    statusChanges$.next(completedChange());
    await vi.advanceTimersByTimeAsync(0);
    expect(toastController.create).toHaveBeenCalledTimes(2);
    expect(toast.present).toHaveBeenCalledTimes(1);
  });

  it('drops a waiting notice when the game is no longer completed', async () => {
    create();
    setOverview(metalGear, overview(metalGear, [], { loading: true, timeline: null }));

    statusChanges$.next(completedChange());
    // Another game's change leaves the notice waiting.
    statusChanges$.next({ games: [{ igdbGameId: '7', collectionIds: [] }], status: 'playing' });
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'nextUp'),
        entry('2', 'Metal Gear 2', 'notPlayed'),
      ])
    );
    await vi.advanceTimersByTimeAsync(0);
    statusChanges$.next({ ...completedChange(), status: 'playing' });
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).not.toHaveBeenCalled();
  });

  it('shows nothing once the user is on a series page by the time the series loads', async () => {
    create();
    setOverview(metalGear, overview(metalGear, [], { loading: true, timeline: null }));

    statusChanges$.next(completedChange());
    router.url = '/tabs/series/igdb:44';
    setOverview(
      metalGear,
      overview(metalGear, [
        entry('1', 'Metal Gear', 'completed'),
        entry('2', 'Metal Gear 2', 'nextUp'),
      ])
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(toastController.create).not.toHaveBeenCalled();
  });
});

describe('GameSeriesSectionComponent', () => {
  const seriesService = { trackIgdbSeries: vi.fn() };
  const watchGameSeries = vi.fn();
  const router = { navigate: vi.fn().mockResolvedValue(true) };
  const modalController = { getTop: vi.fn().mockResolvedValue(undefined) };

  function row(extra: Partial<GameSeriesRow> = {}): GameSeriesRow {
    return {
      listId: 'igdb:44',
      name: 'Metal Gear',
      state: 'ready',
      position: 3,
      total: 11,
      hidden: false,
      previousTitle: null,
      nextTitle: null,
      ...extra,
    };
  }

  function create(): GameSeriesSectionComponent {
    return TestBed.runInInjectionContext(() => new GameSeriesSectionComponent());
  }

  beforeEach(() => {
    vi.clearAllMocks();
    watchGameSeries.mockReturnValue(of<GameSeriesInfo>({ tracked: [], untracked: [] }));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SeriesService, useValue: seriesService },
        { provide: SeriesDataService, useValue: { watchGameSeries } },
        { provide: Router, useValue: router },
        { provide: ModalController, useValue: modalController },
      ],
    });
  });

  it('watches the game, again only when the game or its series change', () => {
    const component = create();
    component.igdbGameId = '1';
    component.collectionIds = [44];
    component.ngOnChanges();
    component.collectionIds = [44];
    component.ngOnChanges();
    expect(watchGameSeries).toHaveBeenCalledTimes(1);
    expect(watchGameSeries).toHaveBeenCalledWith('1', [44]);

    component.collectionIds = [44, 7];
    component.ngOnChanges();
    component.igdbGameId = '2';
    component.ngOnChanges();
    expect(watchGameSeries).toHaveBeenCalledTimes(3);
    expect(watchGameSeries).toHaveBeenLastCalledWith('2', [44, 7]);
  });

  it('labels the position in each state', () => {
    const component = create();

    expect(component.getPositionLabel(row())).toBe('3 of 11');
    expect(component.getPositionLabel(row({ state: 'loading' }))).toBe('Loading...');
    expect(component.getPositionLabel(row({ state: 'error' }))).toBe('Unable to load this series.');
    expect(component.getPositionLabel(row({ position: null, hidden: true }))).toBe(
      'Hidden in this list'
    );
    expect(component.getPositionLabel(row({ position: null }))).toBe('Not in this list');
  });

  it('counts the games of an untracked series', () => {
    const component = create();

    expect(component.getGameCountLabel({ igdbCollectionId: 7, name: 'A', gameCount: 1 })).toBe(
      '1 game'
    );
    expect(component.getGameCountLabel({ igdbCollectionId: 7, name: 'A', gameCount: 6 })).toBe(
      '6 games'
    );
  });

  it('tracks a series, and opens a tracked one', async () => {
    const component = create();

    component.track({ igdbCollectionId: 7, name: 'Metal Gear Acid', gameCount: 2 });
    expect(seriesService.trackIgdbSeries).toHaveBeenCalledWith({
      igdbCollectionId: 7,
      name: 'Metal Gear Acid',
    });

    await component.openList(row());
    expect(router.navigate).toHaveBeenCalledWith(['/tabs/series', 'igdb:44']);
  });
});
