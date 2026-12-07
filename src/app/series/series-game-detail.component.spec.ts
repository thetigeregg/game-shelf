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
    IonFab: {},
    IonFabButton: {},
    IonFabList: {},
    IonHeader: {},
    IonIcon: {},
    IonSpinner: {},
    IonTitle: {},
    IonToolbar: {},
  };
});

vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
vi.mock('../core/utils/open-external-url', () => ({ openExternalUrl: vi.fn() }));
// The websites and videos modals are covered by their own specs.
vi.mock('../features/game-detail/detail-videos-modal.component', () => ({
  DetailVideosModalComponent: {},
}));
vi.mock('../features/game-detail/detail-websites-modal.component', () => ({
  DetailWebsitesModalComponent: {},
}));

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
import { openExternalUrl } from '../core/utils/open-external-url';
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

  it("offers the game's websites and search links, and its YouTube videos", async () => {
    dataMock.getGame.mockReturnValue(
      of({
        ...GAME,
        websites: [
          {
            provider: 'steam',
            providerLabel: 'Steam',
            url: 'https://store.steampowered.com/app/1',
            typeId: 13,
            typeName: 'Steam',
            trusted: true,
          },
        ],
        videos: [
          { id: 1, name: 'Bad', videoId: 'nope', url: 'https://example.com' },
          { id: 2, name: 'Trailer', videoId: 'dQw4w9WgXcQ', url: 'https://youtu.be/dQw4w9WgXcQ' },
        ],
      } as GameCatalogResult)
    );
    const component = create();
    await Promise.resolve();

    const urls = component.websiteItems.map((item) => item.url);
    expect(urls).toContain('https://store.steampowered.com/app/1');
    // Compare parsed hosts, not substrings, so the check means what it says.
    const googleSearch = urls
      .map((url) => new URL(url))
      .find((url) => url.hostname === 'www.google.com');
    expect(googleSearch?.searchParams.get('q')).toContain('Metal Gear 2');
    expect(component.hasVideos).toBe(true);

    component.openWebsitesModal();
    expect(component.isWebsitesModalOpen).toBe(true);
    const steam = component.websiteItems.find(
      (item) => item.url === 'https://store.steampowered.com/app/1'
    );
    if (!steam) {
      throw new Error('missing Steam item');
    }
    component.openWebsite(steam);
    expect(component.isWebsitesModalOpen).toBe(false);
    expect(openExternalUrl).toHaveBeenCalledWith('https://store.steampowered.com/app/1');

    component.openVideosModal();
    expect(component.isVideosModalOpen).toBe(true);
    component.closeVideosModal();
    expect(component.isVideosModalOpen).toBe(false);
  });

  it('opens no videos without a playable one, and no websites without any', async () => {
    const component = create();
    await Promise.resolve();
    expect(component.hasVideos).toBe(false);
    component.openVideosModal();
    expect(component.isVideosModalOpen).toBe(false);

    component.websiteItems = [];
    component.openWebsitesModal();
    expect(component.isWebsitesModalOpen).toBe(false);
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
