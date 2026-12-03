import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef } from '@angular/core';
import { BehaviorSubject, NEVER, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const AlertController = function AlertController() {
    return undefined;
  };
  return {
    AlertController,
    IonButton: {},
    IonButtons: {},
    IonContent: {},
    IonHeader: {},
    IonSpinner: {},
    IonTitle: {},
    IonToolbar: {},
  };
});

// Game detail's own component tree is covered by its specs.
vi.mock('../features/game-detail/game-detail-content.component', () => ({
  GameDetailContentComponent: {},
}));
vi.mock('../features/game-search/add-to-library-workflow.service', () => ({
  AddToLibraryWorkflowService: function AddToLibraryWorkflowService() {
    return undefined;
  },
}));

import { AlertController } from '@ionic/angular';
import type { GameCatalogResult } from '../core/models/game.models';
import { AddToLibraryWorkflowService } from '../features/game-search/add-to-library-workflow.service';
import { SeriesDataService, type SeriesLibrarySnapshot } from './series-data.service';
import { SeriesGameDetailComponent } from './series-game-detail.component';

const GAME = { igdbGameId: '2', title: 'Metal Gear 2' } as GameCatalogResult;

function librarySnapshot(igdbGameIds: string[]): SeriesLibrarySnapshot {
  return {
    index: new Map(),
    targets: new Map(
      igdbGameIds.map((id) => [id, { listType: 'collection' as const, platformIgdbId: 18 }])
    ),
    identities: new Map(),
  };
}

describe('SeriesGameDetailComponent', () => {
  let library$: BehaviorSubject<SeriesLibrarySnapshot>;
  const dataMock = { getGame: vi.fn(), library$: undefined as unknown };
  const workflowMock = { addToLibrary: vi.fn() };
  let alertRole: string;
  let alertValue: string;
  const alertControllerMock = { create: vi.fn() };

  function create(): SeriesGameDetailComponent {
    const component = TestBed.runInInjectionContext(() => new SeriesGameDetailComponent());
    component.igdbGameId = '2';
    component.ngOnInit();
    return component;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    library$ = new BehaviorSubject(librarySnapshot([]));
    dataMock.library$ = library$;
    dataMock.getGame.mockReturnValue(of(GAME));
    workflowMock.addToLibrary.mockResolvedValue({ status: 'added' });
    alertRole = 'confirm';
    alertValue = 'collection';
    alertControllerMock.create.mockImplementation(
      (options: { buttons: Array<{ role?: string; handler?: (value: string) => void }> }) =>
        Promise.resolve({
          present: vi.fn().mockResolvedValue(undefined),
          onDidDismiss: vi.fn().mockImplementation(() => {
            if (alertRole === 'confirm') {
              options.buttons.find((button) => button.role === 'confirm')?.handler?.(alertValue);
            }
            return Promise.resolve({ role: alertRole });
          }),
        })
    );

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SeriesDataService, useValue: dataMock },
        { provide: AddToLibraryWorkflowService, useValue: workflowMock },
        { provide: AlertController, useValue: alertControllerMock },
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn() } },
      ],
    });
  });

  it("loads IGDB's details and follows whether the game is in the library", async () => {
    const component = create();
    await Promise.resolve();

    expect(dataMock.getGame).toHaveBeenCalledWith('2');
    expect(component.game).toBe(GAME);
    expect(component.loading).toBe(false);
    expect(component.isInLibrary).toBe(false);

    library$.next(librarySnapshot(['2']));
    expect(component.isInLibrary).toBe(true);
  });

  it('shows an error when the details fail to load, and loads again', async () => {
    dataMock.getGame.mockReturnValueOnce(throwError(() => new Error('boom')));
    const component = create();
    await Promise.resolve();
    expect(component.error).toBe(true);
    expect(component.loading).toBe(false);

    await component.load();
    expect(component.error).toBe(false);
    expect(component.game).toBe(GAME);
  });

  it('adds the game to the chosen list, then closes', async () => {
    const component = create();
    await Promise.resolve();
    const dismissed = vi.fn();
    component.dismissed.subscribe(dismissed);
    alertValue = 'wishlist';

    await component.addToLibrary();

    expect(workflowMock.addToLibrary).toHaveBeenCalledWith(GAME, 'wishlist');
    expect(dismissed).toHaveBeenCalledTimes(1);
    expect(component.isAdding).toBe(false);
  });

  it('stays open when the add is canceled or does not go through', async () => {
    const component = create();
    await Promise.resolve();
    const dismissed = vi.fn();
    component.dismissed.subscribe(dismissed);

    alertRole = 'cancel';
    await component.addToLibrary();
    expect(workflowMock.addToLibrary).not.toHaveBeenCalled();

    alertRole = 'confirm';
    workflowMock.addToLibrary.mockResolvedValueOnce({ status: 'cancelled' });
    await component.addToLibrary();
    expect(workflowMock.addToLibrary).toHaveBeenCalledWith(GAME, 'collection');
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('offers no add for a game already in the library or still loading', async () => {
    dataMock.getGame.mockReturnValue(NEVER);
    const loading = create();
    await loading.addToLibrary();

    dataMock.getGame.mockReturnValue(of(GAME));
    library$.next(librarySnapshot(['2']));
    const owned = create();
    await Promise.resolve();
    await owned.addToLibrary();

    expect(alertControllerMock.create).not.toHaveBeenCalled();
  });
});
