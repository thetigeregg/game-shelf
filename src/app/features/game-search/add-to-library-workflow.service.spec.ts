import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertController, ToastController } from '@ionic/angular';

import { AddToLibraryWorkflowService } from './add-to-library-workflow.service';
import { GameShelfService } from '../../core/services/game-shelf.service';
import { PlatformOrderService } from '../../core/services/platform-order.service';
import { PlatformCustomizationService } from '../../core/services/platform-customization.service';
import type { GameCatalogResult } from '../../core/models/game.models';

interface AlertOptions {
  header: string;
  message: string;
  inputs?: { label: string; value: string }[];
  buttons: (string | { role?: string; handler?: (value: string) => void })[];
}

describe('AddToLibraryWorkflowService', () => {
  let service: AddToLibraryWorkflowService;
  let alerts: AlertOptions[];
  let pickerValue: string | null;

  const gameShelfService = {
    findGameByIdentity: vi.fn(),
    addGame: vi.fn(),
    searchBoxArtByTitle: vi.fn(() => of([])),
    shouldUseIgdbCoverForPlatform: vi.fn(() => false),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    alerts = [];
    pickerValue = null;
    gameShelfService.findGameByIdentity.mockResolvedValue(undefined);
    gameShelfService.addGame.mockImplementation((catalog: GameCatalogResult) =>
      Promise.resolve({ igdbGameId: catalog.igdbGameId, platformIgdbId: catalog.platformIgdbId })
    );

    const alertController = {
      create: vi.fn((options: AlertOptions) => {
        alerts.push(options);
        let role: string | undefined;
        return Promise.resolve({
          present: () => {
            if (options.inputs && pickerValue !== null) {
              const confirm = options.buttons.find(
                (button) => typeof button !== 'string' && button.role === 'confirm'
              );

              if (confirm && typeof confirm !== 'string') {
                confirm.handler?.(pickerValue);
                role = 'confirm';
              }
            }

            return Promise.resolve();
          },
          onDidDismiss: () => Promise.resolve({ role }),
        });
      }),
    };
    const toastController = {
      create: vi.fn(() => Promise.resolve({ present: () => Promise.resolve() })),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        AddToLibraryWorkflowService,
        { provide: GameShelfService, useValue: gameShelfService },
        { provide: PlatformOrderService, useValue: { comparePlatformNames: () => 0 } },
        {
          provide: PlatformCustomizationService,
          useValue: { getDisplayNameWithoutAlias: (name: string | null) => name ?? '' },
        },
        { provide: AlertController, useValue: alertController },
        { provide: ToastController, useValue: toastController },
      ],
    });

    service = TestBed.inject(AddToLibraryWorkflowService);
  });

  function makeResult(overrides: Partial<GameCatalogResult> = {}): GameCatalogResult {
    return {
      igdbGameId: '100',
      title: 'Policenauts',
      coverUrl: null,
      coverSource: 'igdb',
      platforms: ['PlayStation', 'Sega Saturn'],
      platformOptions: [
        { id: 7, name: 'PlayStation' },
        { id: 32, name: 'Sega Saturn' },
      ],
      platform: null,
      platformIgdbId: null,
      releaseDate: null,
      releaseYear: 1994,
      ...overrides,
    };
  }

  it('offers only platforms not already in the library', async () => {
    gameShelfService.findGameByIdentity.mockImplementation((_id: string, platformId: number) =>
      Promise.resolve(platformId === 7 ? { igdbGameId: '100', platformIgdbId: 7 } : undefined)
    );
    pickerValue = '0';

    const outcome = await service.addToLibrary(makeResult(), 'collection');

    expect(alerts[0].header).toBe('Choose platform');
    expect(alerts[0].inputs?.map((input) => input.label)).toEqual(['Sega Saturn']);
    expect(outcome.status).toBe('added');
    expect(gameShelfService.addGame).toHaveBeenCalledWith(
      expect.objectContaining({ platformIgdbId: 32, platform: 'Sega Saturn' }),
      'collection'
    );
  });

  it('reports a duplicate without prompting when every platform is in the library', async () => {
    gameShelfService.findGameByIdentity.mockResolvedValue({ igdbGameId: '100' });

    const outcome = await service.addToLibrary(makeResult(), 'collection');

    expect(outcome.status).toBe('duplicate');
    expect(alerts.map((alert) => alert.header)).toEqual(['Duplicate Game']);
    expect(alerts[0].message).toBe('Policenauts is already in your game shelf.');
    expect(gameShelfService.addGame).not.toHaveBeenCalled();
  });

  it('offers every platform when none are in the library', async () => {
    pickerValue = '1';

    const outcome = await service.addToLibrary(makeResult(), 'wishlist');

    expect(alerts[0].inputs?.map((input) => input.label)).toEqual(['PlayStation', 'Sega Saturn']);
    expect(outcome.status).toBe('added');
    expect(gameShelfService.addGame).toHaveBeenCalledWith(
      expect.objectContaining({ platformIgdbId: 32 }),
      'wishlist'
    );
  });

  it('returns cancelled when the platform picker is dismissed', async () => {
    const outcome = await service.addToLibrary(makeResult(), 'collection');

    expect(outcome.status).toBe('cancelled');
    expect(gameShelfService.addGame).not.toHaveBeenCalled();
  });

  it('adds a single-platform game directly and still guards duplicates', async () => {
    const single = makeResult({ platformOptions: [{ id: 7, name: 'PlayStation' }] });

    expect((await service.addToLibrary(single, 'collection')).status).toBe('added');
    expect(alerts).toEqual([]);

    gameShelfService.findGameByIdentity.mockResolvedValue({ igdbGameId: '100' });

    expect((await service.addToLibrary(single, 'collection')).status).toBe('duplicate');
    expect(alerts[0].message).toBe('Policenauts on PlayStation is already in your game shelf.');
  });
});
