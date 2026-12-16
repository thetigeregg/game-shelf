import { TestBed } from '@angular/core/testing';
import { GAME_SEARCH_API } from '../api/game-search-api';
import { GAME_REPOSITORY } from '../data/game-repository';
import type { GameCatalogResult, GameEntry, GameStatus } from '../models/game.models';
import type { SeriesTimelineStatus } from '../models/series.models';
import { DebugLogService } from './debug-log.service';
import { GameShelfService, type GameStatusChange } from './game-shelf.service';
import { ImageCacheService } from './image-cache.service';
import { SeriesService } from './series.service';

function makeEntry(overrides: Partial<GameEntry> = {}): GameEntry {
  return {
    igdbGameId: '100',
    title: 'Metal Gear',
    coverUrl: null,
    coverSource: 'none',
    platform: 'NES',
    platformIgdbId: 18,
    releaseDate: null,
    releaseYear: 1987,
    listType: 'collection',
    status: null,
    collectionIds: [44],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const CATALOG: GameCatalogResult = {
  igdbGameId: '100',
  title: 'Metal Gear',
  coverUrl: null,
  coverSource: 'none',
  platforms: ['NES'],
  platform: 'NES',
  platformIgdbId: 18,
  releaseDate: null,
  releaseYear: 1987,
};

describe('GameShelfService series statuses', () => {
  let repository: Record<string, ReturnType<typeof vi.fn>>;
  let seriesService: {
    getTimelineStatuses: ReturnType<typeof vi.fn>;
    setTimelineStatus: ReturnType<typeof vi.fn>;
    isGameInTrackedList: ReturnType<typeof vi.fn>;
  };
  let debugLog: { warn: ReturnType<typeof vi.fn> };
  let service: GameShelfService;

  function timelineStatuses(
    entries: Record<string, GameStatus>
  ): Map<string, SeriesTimelineStatus> {
    return new Map(
      Object.entries(entries).map(([igdbGameId, status]) => [
        igdbGameId,
        { status, updatedAt: '2026-01-01T00:00:00.000Z' },
      ])
    );
  }

  beforeEach(() => {
    repository = {
      upsertFromCatalog: vi.fn(),
      setGameStatus: vi.fn(),
      setGameTimestamps: vi.fn().mockResolvedValue(undefined),
      exists: vi.fn(),
      remove: vi.fn().mockResolvedValue(undefined),
      listAll: vi.fn().mockResolvedValue([]),
      listTags: vi.fn().mockResolvedValue([]),
      listByType: vi.fn().mockResolvedValue([]),
    };
    seriesService = {
      getTimelineStatuses: vi.fn().mockReturnValue(new Map()),
      setTimelineStatus: vi.fn(),
      isGameInTrackedList: vi.fn().mockReturnValue(true),
    };
    debugLog = { warn: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        GameShelfService,
        { provide: GAME_REPOSITORY, useValue: repository },
        { provide: GAME_SEARCH_API, useValue: {} },
        { provide: ImageCacheService, useValue: { purgeGameCache: vi.fn() } },
        { provide: SeriesService, useValue: seriesService },
        {
          provide: DebugLogService,
          useValue: { warn: debugLog.warn, trace: vi.fn(), error: vi.fn(), info: vi.fn() },
        },
      ],
    });
    service = TestBed.inject(GameShelfService);
  });

  describe('adding a game', () => {
    it('takes the timeline status and clears the timeline copy', async () => {
      repository['upsertFromCatalog'].mockResolvedValue(makeEntry());
      repository['setGameStatus'].mockResolvedValue(makeEntry({ status: 'completed' }));
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'completed' }));

      const entry = await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(repository['setGameStatus']).toHaveBeenCalledWith('100', 18, 'completed');
      expect(seriesService.setTimelineStatus).toHaveBeenCalledWith('100', null);
      expect(entry.status).toBe('completed');
    });

    it('dates a carried-over completion from the timeline, not today', async () => {
      const today = '2026-12-16T00:00:00.000Z';
      repository['upsertFromCatalog'].mockResolvedValue(makeEntry());
      repository['setGameStatus'].mockResolvedValue(
        makeEntry({ status: 'completed', completedAt: today })
      );
      repository['setGameTimestamps'].mockResolvedValue(
        makeEntry({ status: 'completed', completedAt: '2026-01-01T00:00:00.000Z' })
      );
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'completed' }));

      const entry = await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(repository['setGameTimestamps']).toHaveBeenCalledWith('100', 18, {
        completedAt: '2026-01-01T00:00:00.000Z',
      });
      expect(entry.completedAt).toBe('2026-01-01T00:00:00.000Z');

      // Replay has no completion date to carry; the update failing keeps the status result.
      repository['setGameStatus'].mockResolvedValue(
        makeEntry({ status: 'replay', completedAt: null })
      );
      repository['setGameTimestamps'].mockClear();
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'replay' }));
      await service.addGame(CATALOG, 'collection', { enrichInBackground: false });
      expect(repository['setGameTimestamps']).not.toHaveBeenCalled();
    });

    it('keeps the status of an entry that already has one, dropping the timeline copy', async () => {
      repository['upsertFromCatalog'].mockResolvedValue(makeEntry({ status: 'playing' }));
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'completed' }));

      const entry = await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(repository['setGameStatus']).not.toHaveBeenCalled();
      expect(seriesService.setTimelineStatus).toHaveBeenCalledWith('100', null);
      expect(entry.status).toBe('playing');
    });

    it('does nothing when the timeline has no status for the game', async () => {
      repository['upsertFromCatalog'].mockResolvedValue(makeEntry());

      await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(repository['setGameStatus']).not.toHaveBeenCalled();
    });

    it('keeps the timeline copy when the entry disappears before the status is set', async () => {
      const added = makeEntry();
      repository['upsertFromCatalog'].mockResolvedValue(added);
      repository['setGameStatus'].mockResolvedValue(undefined);
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'paused' }));

      const entry = await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
      expect(entry).toBe(added);
    });

    it('logs and still adds the game when copying the status fails', async () => {
      const added = makeEntry();
      repository['upsertFromCatalog'].mockResolvedValue(added);
      repository['setGameStatus'].mockRejectedValue(new Error('db'));
      seriesService.getTimelineStatuses.mockReturnValue(timelineStatuses({ '100': 'paused' }));

      const entry = await service.addGame(CATALOG, 'collection', { enrichInBackground: false });

      expect(entry).toBe(added);
      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
      expect(debugLog.warn).toHaveBeenCalledWith(
        'game-shelf.series-status.carry_over_failed',
        expect.objectContaining({ igdbGameId: '100' })
      );
    });
  });

  describe('removing a game', () => {
    it('keeps the status in the timeline when the last entry goes', async () => {
      repository['exists'].mockResolvedValue(makeEntry({ status: 'completed' }));

      await service.removeGame('100', 18);

      expect(seriesService.isGameInTrackedList).toHaveBeenCalledWith('100', [44]);
      expect(seriesService.setTimelineStatus).toHaveBeenCalledWith('100', 'completed');
    });

    it('keeps nothing while another entry of the game remains', async () => {
      repository['exists'].mockResolvedValue(makeEntry({ status: 'completed' }));
      repository['listAll'].mockResolvedValue([makeEntry({ platformIgdbId: 6 })]);

      await service.removeGame('100', 18);

      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
    });

    it('keeps nothing for a game no tracked series has', async () => {
      repository['exists'].mockResolvedValue(makeEntry({ status: 'completed' }));
      seriesService.isGameInTrackedList.mockReturnValue(false);

      await service.removeGame('100', 18);

      expect(repository['listAll']).not.toHaveBeenCalled();
      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
    });

    it('keeps nothing for an entry without a status', async () => {
      repository['exists'].mockResolvedValue(makeEntry());

      await service.removeGame('100', 18);

      expect(seriesService.isGameInTrackedList).not.toHaveBeenCalled();
      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
    });

    it('keeps the most advanced status when several entries go at once', async () => {
      repository['exists']
        .mockResolvedValueOnce(makeEntry({ status: 'playing' }))
        .mockResolvedValueOnce(makeEntry({ platformIgdbId: 6, status: 'completed' }))
        .mockResolvedValueOnce(undefined);

      await service.removeGames([
        { igdbGameId: '100', platformIgdbId: 18 },
        { igdbGameId: '100', platformIgdbId: 6 },
        { igdbGameId: '200', platformIgdbId: 6 },
      ]);

      expect(seriesService.setTimelineStatus).toHaveBeenCalledTimes(1);
      expect(seriesService.setTimelineStatus).toHaveBeenCalledWith('100', 'completed');
    });

    it('logs and still removes when the remaining entries cannot be read', async () => {
      repository['exists'].mockResolvedValue(makeEntry({ status: 'completed' }));
      repository['listAll'].mockRejectedValue(new Error('db'));

      await expect(service.removeGame('100', 18)).resolves.toBeUndefined();

      expect(repository['remove']).toHaveBeenCalledWith('100', 18);
      expect(seriesService.setTimelineStatus).not.toHaveBeenCalled();
      expect(debugLog.warn).toHaveBeenCalledWith(
        'game-shelf.series-status.keep_failed',
        expect.anything()
      );
    });
  });

  describe('statusChanges$', () => {
    let changes: GameStatusChange[];

    beforeEach(() => {
      changes = [];
      service.statusChanges$.subscribe((change) => changes.push(change));
    });

    it('reports a single game status change', async () => {
      repository['setGameStatus'].mockResolvedValue(makeEntry({ status: 'completed' }));

      await service.setGameStatus('100', 18, 'completed');

      expect(changes).toEqual([
        { games: [{ igdbGameId: '100', collectionIds: [44] }], status: 'completed' },
      ]);
    });

    it('reports nothing when the entry no longer exists', async () => {
      repository['setGameStatus'].mockResolvedValue(undefined);

      await expect(service.setGameStatus('100', 18, 'completed')).rejects.toThrow();

      expect(changes).toEqual([]);
    });

    it('reports each game once across its platform entries', async () => {
      repository['setGameStatus']
        .mockResolvedValueOnce(makeEntry({ status: 'dropped' }))
        .mockResolvedValueOnce(makeEntry({ platformIgdbId: 6, status: 'dropped' }))
        .mockResolvedValueOnce(
          makeEntry({ igdbGameId: '200', collectionIds: [], status: 'dropped' })
        );

      await service.setGameStatusForGames(
        [
          { igdbGameId: '100', platformIgdbId: 18 },
          { igdbGameId: '100', platformIgdbId: 6 },
          { igdbGameId: '200', platformIgdbId: 6 },
        ],
        'dropped'
      );

      expect(changes).toEqual([
        {
          games: [
            { igdbGameId: '100', collectionIds: [44] },
            { igdbGameId: '200', collectionIds: [] },
          ],
          status: 'dropped',
        },
      ]);
    });

    it('reports the games updated before a failure', async () => {
      repository['setGameStatus']
        .mockResolvedValueOnce(makeEntry({ status: 'paused' }))
        .mockResolvedValueOnce(undefined);

      await expect(
        service.setGameStatusForGames(
          [
            { igdbGameId: '100', platformIgdbId: 18 },
            { igdbGameId: '200', platformIgdbId: 6 },
          ],
          'paused'
        )
      ).rejects.toThrow();

      expect(changes).toEqual([
        { games: [{ igdbGameId: '100', collectionIds: [44] }], status: 'paused' },
      ]);
    });

    it('reports nothing when no game was updated', async () => {
      repository['setGameStatus'].mockResolvedValue(undefined);

      await expect(
        service.setGameStatusForGames([{ igdbGameId: '100', platformIgdbId: 18 }], 'paused')
      ).rejects.toThrow();

      expect(changes).toEqual([]);
    });
  });
});
