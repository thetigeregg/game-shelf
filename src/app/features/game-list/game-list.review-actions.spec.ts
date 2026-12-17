import { BehaviorSubject, Observable, Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GAME_LIST_FILTERS,
  type GameCatalogResult,
  type GameEntry,
  type GameListFilters,
} from '../../core/models/game.models';

vi.mock('@ionic/angular', () => {
  const Stub = () => null;
  return {
    AlertController: Stub,
    IonItemSliding: Stub,
    LoadingController: Stub,
    PopoverController: Stub,
    ToastController: Stub,
    IonList: Stub,
    IonDatetime: Stub,
    IonListHeader: Stub,
    IonItem: Stub,
    IonLabel: Stub,
    IonAccordionGroup: Stub,
    IonAccordion: Stub,
    IonIcon: Stub,
    IonBadge: Stub,
    IonItemOptions: Stub,
    IonItemOption: Stub,
    IonPopover: Stub,
    IonContent: Stub,
    IonModal: Stub,
    IonFooter: Stub,
    IonHeader: Stub,
    IonToolbar: Stub,
    IonTitle: Stub,
    IonButtons: Stub,
    IonButton: Stub,
    IonCard: Stub,
    IonCardHeader: Stub,
    IonCardTitle: Stub,
    IonSegment: Stub,
    IonSegmentButton: Stub,
    IonSelect: Stub,
    IonSelectOption: Stub,
    IonSearchbar: Stub,
    IonSpinner: Stub,
    IonGrid: Stub,
    IonRow: Stub,
    IonCol: Stub,
    IonText: Stub,
    IonRange: Stub,
    IonNote: Stub,
    IonThumbnail: Stub,
    IonFab: Stub,
    IonFabButton: Stub,
    IonFabList: Stub,
    IonInput: Stub,
    IonCheckbox: Stub,
    IonMenu: Stub,
    IonSplitPane: Stub,
    IonInfiniteScroll: Stub,
    IonInfiniteScrollContent: Stub,
  };
});

vi.mock('ionicons', () => ({ addIcons: vi.fn() }));
// The Copies section of game detail is covered by its own spec.
vi.mock('../game-detail/game-copies-section.component', () => ({
  GameCopiesSectionComponent: {},
}));

vi.mock('ionicons/icons', () => ({
  star: {},
  ellipsisHorizontal: {},
  close: {},
  closeCircle: {},
  starOutline: {},
  play: {},
  trashBin: {},
  trophy: {},
  bookmark: {},
  pause: {},
  refresh: {},
  globe: {},
  search: {},
  logoGoogle: {},
  logoYoutube: {},
  chevronBack: {},
  documentText: {},
  book: {},
  arrowUp: {},
  arrowDown: {},
  remove: {},
}));
vi.mock('ngx-tiptap', () => ({
  TiptapEditorDirective: class {
    value = true;
  },
}));
vi.mock('@tiptap/core', () => ({
  Editor: class {
    value = true;
  },
}));
vi.mock('@tiptap/starter-kit', () => ({ default: {} }));
vi.mock('@tiptap/extension-underline', () => ({ default: {} }));
vi.mock('@tiptap/extension-list', () => ({ TaskItem: {}, TaskList: {} }));
vi.mock('@tiptap/extension-details', () => ({
  Details: {},
  DetailsContent: {},
  DetailsSummary: {},
}));

import { GameListComponent } from './game-list.component';
import { GameListFilteringEngine } from './game-list-filtering';

function createGame(partial: Partial<GameEntry> = {}): GameEntry {
  const now = new Date().toISOString();
  return {
    igdbGameId: partial.igdbGameId ?? '1',
    title: partial.title ?? 'Test Game',
    coverUrl: partial.coverUrl ?? null,
    coverSource: partial.coverSource ?? 'none',
    customCoverUrl: partial.customCoverUrl ?? null,
    platform: partial.platform ?? 'Unknown',
    platformIgdbId: partial.platformIgdbId ?? 999999,
    releaseDate: partial.releaseDate ?? null,
    releaseYear: partial.releaseYear ?? null,
    listType: partial.listType ?? 'collection',
    createdAt: partial.createdAt ?? now,
    updatedAt: partial.updatedAt ?? now,
    status: partial.status ?? null,
    priority: partial.priority ?? null,
    rating: partial.rating ?? null,
    reviewScore: partial.reviewScore ?? null,
    metacriticScore: partial.metacriticScore ?? null,
    priceAmount: partial.priceAmount ?? null,
    priceCurrency: partial.priceCurrency ?? null,
    priceIsFree: partial.priceIsFree ?? null,
  };
}

describe('game-list review actions', () => {
  it('keeps detail element ids apart for two lists of the same type', () => {
    // A Collection tab and the Series tab's detail-only list are both open at once.
    const make = (instanceId: number): GameListComponent =>
      Object.assign(Object.create(GameListComponent.prototype) as GameListComponent, {
        listType: 'collection',
        instanceId,
      });
    const tab = make(1);
    const series = make(2);

    expect(tab.detailPrimaryPaneContentId).toBe('game-detail-primary-content-collection-1');
    expect(series.detailPrimaryPaneContentId).toBe('game-detail-primary-content-collection-2');
    expect(tab.notesMenuId).not.toBe(series.notesMenuId);
    expect(tab.getDetailActionsTriggerId()).not.toBe(series.getDetailActionsTriggerId());
    expect(tab.getDetailActionsPopoverId()).not.toBe(series.getDetailActionsPopoverId());
  });

  it('gives More Like This tiles medium TheGamesDB art and custom covers as they are', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const medium = 'https://cdn.thegamesdb.net/images/medium/boxart/front/7-1.jpg';

    expect(
      page.getSimilarTileCoverUrl(
        createGame({ coverUrl: 'https://cdn.thegamesdb.net/images/large/boxart/front/7-1.jpg' })
      )
    ).toBe(`/v1/images/proxy?url=${encodeURIComponent(medium)}`);
    expect(
      page.getSimilarTileCoverUrl(
        createGame({
          coverUrl: 'https://cdn.thegamesdb.net/images/large/boxart/front/7-1.jpg',
          customCoverUrl: 'data:image/png;base64,AAA',
        })
      )
    ).toBe('data:image/png;base64,AAA');
    expect(page.getSimilarTileCoverUrl(createGame({ coverUrl: null }))).toBe(
      'assets/icon/placeholder.png'
    );
  });

  it('formats row release dates using the configured display preference', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      rowReleaseDateDisplay: 'year' | 'monthYear' | 'fullDate';
    };
    const releaseDate = new Date(2020, 0, 10);
    const game = createGame({
      releaseDate: '2020-01-10T00:00:00.000Z',
      releaseYear: 2020,
    });

    page.rowReleaseDateDisplay = 'year';
    expect(page.getGameReleaseDateLabel(game)).toBe('2020');

    page.rowReleaseDateDisplay = 'monthYear';
    expect(page.getGameReleaseDateLabel(game)).toBe(
      new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' }).format(releaseDate)
    );

    page.rowReleaseDateDisplay = 'fullDate';
    expect(page.getGameReleaseDateLabel(game)).toBe(
      new Intl.DateTimeFormat(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(releaseDate)
    );
  });

  it('falls back from missing or invalid release dates to year and unknown year', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      rowReleaseDateDisplay: 'year' | 'monthYear' | 'fullDate';
    };

    page.rowReleaseDateDisplay = 'fullDate';
    expect(page.getGameReleaseDateLabel(createGame({ releaseDate: null, releaseYear: 1999 }))).toBe(
      '1999'
    );
    expect(
      page.getGameReleaseDateLabel(createGame({ releaseDate: 'bad-date', releaseYear: 2001 }))
    ).toBe('2001');
    expect(page.getGameReleaseDateLabel(createGame({ releaseDate: null, releaseYear: null }))).toBe(
      'Unknown year'
    );
  });

  it('formats full date labels with localized month, day, and year values', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      rowReleaseDateDisplay: 'year' | 'monthYear' | 'fullDate';
    };
    const formatter = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });

    page.rowReleaseDateDisplay = 'fullDate';

    expect(
      page.getGameReleaseDateLabel(
        createGame({ releaseDate: '2020-01-01T00:00:00.000Z', releaseYear: 2020 })
      )
    ).toBe(formatter.format(new Date(2020, 0, 1)));
    expect(
      page.getGameReleaseDateLabel(
        createGame({ releaseDate: '2020-01-02T00:00:00.000Z', releaseYear: 2020 })
      )
    ).toBe(formatter.format(new Date(2020, 0, 2)));
    expect(
      page.getGameReleaseDateLabel(
        createGame({ releaseDate: '2020-01-03T00:00:00.000Z', releaseYear: 2020 })
      )
    ).toBe(formatter.format(new Date(2020, 0, 3)));
    expect(
      page.getGameReleaseDateLabel(
        createGame({ releaseDate: '2020-01-11T00:00:00.000Z', releaseYear: 2020 })
      )
    ).toBe(formatter.format(new Date(2020, 0, 11)));
    expect(
      page.getGameReleaseDateLabel(
        createGame({ releaseDate: '2020-01-23T00:00:00.000Z', releaseYear: 2020 })
      )
    ).toBe(formatter.format(new Date(2020, 0, 23)));
  });

  it('treats ISO timestamps as date-only values so labels stay stable across timezones', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      rowReleaseDateDisplay: 'year' | 'monthYear' | 'fullDate';
    };
    const utcMidnightGame = createGame({
      releaseDate: '2020-01-10T00:00:00.000Z',
      releaseYear: 2020,
    });
    const dateOnlyGame = createGame({
      releaseDate: '2020-01-10',
      releaseYear: 2020,
    });

    page.rowReleaseDateDisplay = 'monthYear';
    expect(page.getGameReleaseDateLabel(utcMidnightGame)).toBe(
      page.getGameReleaseDateLabel(dateOnlyGame)
    );

    page.rowReleaseDateDisplay = 'fullDate';
    expect(page.getGameReleaseDateLabel(utcMidnightGame)).toBe(
      new Intl.DateTimeFormat(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(2020, 0, 10))
    );
    expect(page.getGameReleaseDateLabel(utcMidnightGame)).toBe(
      page.getGameReleaseDateLabel(dateOnlyGame)
    );
  });

  it('uses custom covers only when they pass shared custom cover sanitization', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const getDisplayCoverUrl = (
      page as unknown as { getDisplayCoverUrl: (game: GameEntry) => string | null }
    ).getDisplayCoverUrl.bind(page);

    expect(
      getDisplayCoverUrl(
        createGame({
          customCoverUrl: 'data:image/png;base64,abc',
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg',
        })
      )
    ).toBe('data:image/png;base64,abc');

    expect(
      getDisplayCoverUrl(
        createGame({
          customCoverUrl: 'https://images.example.com/custom-cover.jpg',
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg',
        })
      )
    ).toBe('https://images.example.com/custom-cover.jpg');

    expect(
      getDisplayCoverUrl(
        createGame({
          customCoverUrl: 'http://images.example.com/custom-cover.jpg',
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg',
        })
      )
    ).toBe('http://images.example.com/custom-cover.jpg');

    expect(
      getDisplayCoverUrl(
        createGame({
          customCoverUrl: '//images.example.com/custom-cover.jpg',
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg',
        })
      )
    ).toBe('https://images.example.com/custom-cover.jpg');

    expect(
      getDisplayCoverUrl(
        createGame({
          customCoverUrl: 'https://user:pass@images.example.com/custom-cover.jpg',
          coverUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg',
        })
      )
    ).toBe('https://images.igdb.com/igdb/image/upload/t_cover_big/fallback.jpg');
  });

  it('paginates similar library games in pages of 5', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      similarLibraryGames: Array<{
        game: GameEntry;
        similarity: number;
        reasons: { summary: string };
      }>;
      visibleSimilarLibraryGamesCount: number;
    };
    const games = Array.from({ length: 11 }, (_, index) => ({
      game: createGame({ igdbGameId: String(index + 1), platformIgdbId: 6 }),
      similarity: 0.8,
      reasons: { summary: 'same series' },
    }));

    Object.assign(page, {
      similarLibraryGames: games,
      visibleSimilarLibraryGamesCount: 5,
    });

    expect(page.getVisibleSimilarLibraryGames()).toHaveLength(5);
    expect(page.canLoadMoreSimilarLibraryGames()).toBe(true);

    page.loadMoreSimilarLibraryGames();
    expect(page.getVisibleSimilarLibraryGames()).toHaveLength(10);
  });

  it('saves an edited completion date for the open game and reports failures', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const game = createGame({ igdbGameId: '7', platformIgdbId: 6, status: 'completed' });
    const updated = { ...game, completedAt: '2024-05-05T12:00:00.000Z' };
    const setGameTimestamps = vi
      .fn()
      .mockResolvedValueOnce(updated)
      .mockResolvedValueOnce(undefined);
    const applyUpdatedGame = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    Object.assign(page, {
      selectedGame: null,
      gameShelfService: { setGameTimestamps },
      applyUpdatedGame,
      presentToast,
    });

    await page.onSelectedGameCompletedAtChange('2024-05-05T12:00:00.000Z');
    expect(setGameTimestamps).not.toHaveBeenCalled();

    Object.assign(page, { selectedGame: game });
    await page.onSelectedGameCompletedAtChange('2024-05-05T12:00:00.000Z');
    expect(setGameTimestamps).toHaveBeenCalledWith('7', 6, {
      completedAt: '2024-05-05T12:00:00.000Z',
    });
    expect(applyUpdatedGame).toHaveBeenCalledWith(updated);

    // An unchanged date returns nothing to apply.
    await page.onSelectedGameCompletedAtChange(null);
    expect(applyUpdatedGame).toHaveBeenCalledOnce();

    setGameTimestamps.mockRejectedValueOnce(new Error('failed'));
    await page.onSelectedGameCompletedAtChange(null);
    expect(presentToast).toHaveBeenCalledWith('Unable to update the completion date.', 'danger');
  });

  it('bulk review update processes all selected platforms with review copy', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
    };
    const unsupported = createGame({
      igdbGameId: '1',
      platformIgdbId: 999999,
      title: 'Old Console',
    });
    const supported = createGame({ igdbGameId: '2', platformIgdbId: 6, title: 'PC Game' });
    const runBulkAction = vi.fn().mockResolvedValue([
      { game: unsupported, ok: true, value: createGame({ igdbGameId: '1', reviewScore: 91 }) },
      { game: supported, ok: false, value: null },
    ]);
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      displayedGames: [unsupported, supported],
      selectedGameKeys: new Set(['1::999999', '2::6']),
      runBulkAction,
      clearSelectionMode,
      presentToast,
    });

    await (
      page as unknown as { updateReviewForSelectedGames: () => Promise<void> }
    ).updateReviewForSelectedGames();

    const firstCall = runBulkAction.mock.calls[0] as [GameEntry[]];
    expect(firstCall[0].map((game) => game.igdbGameId)).toEqual(['1', '2']);
    expect(presentToast).toHaveBeenCalledWith('Updated review data for 1 game.');
    expect(presentToast).toHaveBeenCalledWith(
      'Unable to update review data for 1 selected game.',
      'danger'
    );
    expect(clearSelectionMode).toHaveBeenCalledOnce();
  });

  it('bulk review update counts recovered retries as updated even when one result has no match data', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
    };
    const first = createGame({ igdbGameId: '10', platformIgdbId: 6, title: 'First' });
    const second = createGame({ igdbGameId: '11', platformIgdbId: 6, title: 'Second' });
    const runBulkAction = vi.fn().mockResolvedValue([
      { game: first, ok: true, value: createGame({ igdbGameId: '10', reviewScore: 88 }) },
      { game: second, ok: true, value: createGame({ igdbGameId: '11', reviewScore: null }) },
    ]);
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      displayedGames: [first, second],
      selectedGameKeys: new Set(['10::6', '11::6']),
      runBulkAction,
      clearSelectionMode,
      presentToast,
    });

    await (
      page as unknown as { updateReviewForSelectedGames: () => Promise<void> }
    ).updateReviewForSelectedGames();

    expect(presentToast).toHaveBeenCalledWith('Updated review data for 2 games.');
    expect(clearSelectionMode).toHaveBeenCalledOnce();
  });

  describe('add another platform', () => {
    function setUp(game: GameEntry, options: { lookup?: Observable<unknown>; status?: string }) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const catalog = { igdbGameId: game.igdbGameId, title: game.title } as GameCatalogResult;
      const added = createGame({ igdbGameId: game.igdbGameId, platformIgdbId: 6 });
      const addToLibrary = vi
        .fn()
        .mockResolvedValue({ status: options.status ?? 'added', entry: added });
      const getGameById = vi.fn(() => options.lookup ?? of(catalog));
      const onDetailPlatformSelect = vi.fn();
      const presentToast = vi.fn(() => Promise.resolve(undefined));
      Object.assign(page, {
        selectedGame: game,
        isGameDetailModalOpen: true,
        isAddPlatformLoading: false,
        dismissDetailActionsPopover: vi.fn(() => Promise.resolve()),
        loadingController: {
          create: vi.fn(() =>
            Promise.resolve({ present: vi.fn(), dismiss: vi.fn(() => Promise.resolve(true)) })
          ),
        },
        igdbProxyService: { getGameById },
        addToLibraryWorkflow: { addToLibrary },
        onDetailPlatformSelect,
        changeDetectorRef: { markForCheck: vi.fn() },
        presentToast,
      });
      return { page, catalog, added, addToLibrary, onDetailPlatformSelect, presentToast };
    }

    it('adds through the search platform picker and shows the new platform', async () => {
      const t = setUp(createGame({ igdbGameId: '7', platformIgdbId: 130 }), {});

      await t.page.addAnotherPlatformFromPopover();

      expect(t.addToLibrary).toHaveBeenCalledWith(t.catalog, 'collection');
      expect(t.onDetailPlatformSelect).toHaveBeenCalledWith(t.added);
    });

    it('does not reopen or switch the page when it changed during the add', async () => {
      const game = createGame({ igdbGameId: '7', platformIgdbId: 130 });
      const closed = setUp(game, {});
      closed.addToLibrary.mockImplementation(() => {
        Object.assign(closed.page, { isGameDetailModalOpen: false });
        return Promise.resolve({ status: 'added', entry: closed.added });
      });
      await closed.page.addAnotherPlatformFromPopover();
      expect(closed.addToLibrary).toHaveBeenCalled();
      expect(closed.onDetailPlatformSelect).not.toHaveBeenCalled();

      const moved = setUp(game, {});
      moved.addToLibrary.mockImplementation(() => {
        Object.assign(moved.page, { selectedGame: createGame({ igdbGameId: '99' }) });
        return Promise.resolve({ status: 'added', entry: moved.added });
      });
      await moved.page.addAnotherPlatformFromPopover();
      expect(moved.onDetailPlatformSelect).not.toHaveBeenCalled();
    });

    it('stays on the current platform when nothing was added', async () => {
      const t = setUp(createGame({ igdbGameId: '7' }), { status: 'duplicate' });

      await t.page.addAnotherPlatformFromPopover();

      expect(t.onDetailPlatformSelect).not.toHaveBeenCalled();
    });

    it('says so when the platforms cannot be loaded', async () => {
      const t = setUp(createGame({ igdbGameId: '7' }), {
        lookup: new Observable((subscriber) => {
          subscriber.error(new Error('offline'));
        }),
      });

      await t.page.addAnotherPlatformFromPopover();

      expect(t.addToLibrary).not.toHaveBeenCalled();
      expect(t.presentToast).toHaveBeenCalledWith(
        'Unable to load platforms for this game.',
        'danger'
      );
    });

    it('does nothing for a Wishlist game', async () => {
      const t = setUp(createGame({ igdbGameId: '7', listType: 'wishlist' }), {});

      await t.page.addAnotherPlatformFromPopover();

      expect(t.addToLibrary).not.toHaveBeenCalled();
    });
  });

  describe('fix match', () => {
    function setUp(before: GameEntry, after: GameEntry, droppedCopyLocationIds: string[]) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const presentToast = vi.fn(() => Promise.resolve(undefined));
      Object.assign(page, {
        selectedGame: before,
        gameShelfService: {
          rematchGame: vi.fn().mockResolvedValue({ entry: after, droppedCopyLocationIds }),
        },
        copySettingsService: {
          getLocations: () => [
            { id: 'ps-vita', name: 'PS Vita', kind: 'hardware', platformIgdbIds: [46] },
            { id: 'switch', name: 'Switch', kind: 'hardware', platformIgdbIds: [130] },
          ],
        },
        ngZone: {
          run: (fn: () => void) => {
            fn();
          },
        },
        applyUpdatedGame: vi.fn(),
        closeFixMatchModal: vi.fn(),
        presentToast,
      });
      return { page, presentToast };
    }

    const replacement = { igdbGameId: '2', platformIgdbId: 130 } as GameCatalogResult;

    it('names the copies a rematch to another platform did not keep', async () => {
      const before = createGame({
        platformIgdbId: 46,
      });
      before.copies = [
        { locationId: 'ps-vita', addedAt: 'x' },
        { locationId: 'gone', addedAt: 'x' },
      ];
      const after = createGame({ igdbGameId: '2', platformIgdbId: 130 });
      after.copies = [{ locationId: 'gone', addedAt: 'x' }];
      const { page, presentToast } = setUp(before, after, ['ps-vita']);

      await page.onFixMatchSelected(replacement);

      expect(presentToast).toHaveBeenCalledWith(
        'Game match updated. Removed copy at PS Vita: wrong platform for the new match.',
        'warning'
      );
    });

    it('only reports copies the service dropped for platform', async () => {
      // A copy missing afterwards for another reason (a failed write) isn't blamed on platform.
      const before = { ...createGame({ platformIgdbId: 130 }) };
      before.copies = [{ locationId: 'switch', addedAt: 'x' }];
      const { page, presentToast } = setUp(
        before,
        createGame({ igdbGameId: '2', platformIgdbId: 130 }),
        []
      );

      await page.onFixMatchSelected(replacement);

      expect(presentToast).toHaveBeenCalledWith('Game match updated.', 'primary');
    });
  });

  it('moves selected games using batched service call', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
      listType: 'collection' | 'wishlist';
    };
    const first = createGame({ igdbGameId: '10', platformIgdbId: 6 });
    const second = createGame({ igdbGameId: '11', platformIgdbId: 130 });
    const moveGamesToList = vi.fn().mockResolvedValue(undefined);
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      displayedGames: [first, second],
      selectedGameKeys: new Set(['10::6', '11::130']),
      listType: 'collection',
      gameShelfService: { moveGamesToList },
      clearSelectionMode,
      presentToast,
    });

    await (
      page as unknown as { moveSelectedGamesToOtherList: () => Promise<void> }
    ).moveSelectedGamesToOtherList();

    expect(moveGamesToList).toHaveBeenCalledWith(
      [
        { igdbGameId: '10', platformIgdbId: 6 },
        { igdbGameId: '11', platformIgdbId: 130 },
      ],
      'wishlist'
    );
    expect(clearSelectionMode).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('Moved 2 games to Wishlist.');
  });

  it('deletes selected games using batched service call', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
    };
    const first = createGame({ igdbGameId: '20', platformIgdbId: 6 });
    const second = createGame({ igdbGameId: '21', platformIgdbId: 130 });
    const removeGames = vi.fn().mockResolvedValue(undefined);
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      displayedGames: [first, second],
      selectedGameKeys: new Set(['20::6', '21::130']),
      gameShelfService: { removeGames },
      confirmDelete: vi.fn().mockResolvedValue(true),
      clearSelectionMode,
      presentToast,
    });

    await (page as unknown as { deleteSelectedGames: () => Promise<void> }).deleteSelectedGames();

    expect(removeGames).toHaveBeenCalledWith([
      { igdbGameId: '20', platformIgdbId: 6 },
      { igdbGameId: '21', platformIgdbId: 130 },
    ]);
    expect(clearSelectionMode).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('2 games deleted.');
  });

  describe('grouped multi-platform cards', () => {
    const hadesPc = createGame({
      igdbGameId: '113112',
      title: 'Hades',
      platform: 'PC',
      platformIgdbId: 6,
      status: 'completed',
    });
    const hadesSwitch = createGame({
      igdbGameId: '113112',
      title: 'Hades',
      platform: 'Switch',
      platformIgdbId: 130,
      status: 'wantToPlay',
    });
    const limbo = createGame({ igdbGameId: '1331', title: 'Limbo', platformIgdbId: 6 });

    function setup(extra: Record<string, unknown> = {}) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const mocks = {
        removeGames: vi.fn().mockResolvedValue(undefined),
        removeGame: vi.fn().mockResolvedValue(undefined),
        moveGame: vi.fn().mockResolvedValue(undefined),
        moveGamesToList: vi.fn().mockResolvedValue(undefined),
        listTags: vi.fn().mockResolvedValue([{ id: 1, name: 'Co-op' }]),
        setGameStatusForGames: vi.fn().mockResolvedValue(undefined),
        clearSelectionMode: vi.fn(),
        presentToast: vi.fn(() => Promise.resolve(undefined)),
        confirmDelete: vi.fn((_options: { message: string }) => Promise.resolve(true)),
      };
      Object.assign(page, {
        // Hades shows as its PC card, holding both platforms.
        displayedGames: [hadesPc, limbo],
        rowsByCardKey: new Map([['113112::6', [hadesPc, hadesSwitch]]]),
        selectedGameKeys: new Set(['113112::6', '1331::6']),
        listType: 'collection',
        latestListGames: [hadesPc, hadesSwitch, limbo],
        platformGroupSettingsService: {
          getSettings: () => ({ primaryPlatforms: {}, ungroupedGameIds: [] }),
        },
        gameShelfService: mocks,
        confirmDelete: mocks.confirmDelete,
        clearSelectionMode: mocks.clearSelectionMode,
        presentToast: mocks.presentToast,
        getGameDisplayTitle: (game: GameEntry) => game.title,
        getGameDisplayPlatformLabel: (game: GameEntry) => game.platform,
        debugLogService: { trace: vi.fn() },
        ...extra,
      });
      return { page, ...mocks };
    }

    it('deletes every platform of a grouped card and says so', async () => {
      const t = setup();
      await t.page.deleteSelectedGames();
      expect(t.confirmDelete.mock.calls[0][0].message).toBe('Delete 2 games (3 platforms)?');
      expect(t.removeGames).toHaveBeenCalledWith([
        { igdbGameId: '113112', platformIgdbId: 6 },
        { igdbGameId: '113112', platformIgdbId: 130 },
        { igdbGameId: '1331', platformIgdbId: 6 },
      ]);
      expect(t.presentToast).toHaveBeenCalledWith('2 games (3 platforms) deleted.');
    });

    it('moves every platform of a grouped card', async () => {
      const t = setup();
      await t.page.moveSelectedGamesToOtherList();
      expect(t.moveGamesToList.mock.calls[0][0]).toHaveLength(3);
      expect(t.presentToast).toHaveBeenCalledWith('Moved 2 games (3 platforms) to Wishlist.');
    });

    it('sets status only on the platform a grouped card shows, and says so', async () => {
      const create = vi.fn((_options: { message: string }) =>
        Promise.resolve({
          present: vi.fn(() => Promise.resolve()),
          onDidDismiss: vi.fn(() => Promise.resolve({ role: 'destructive' })),
        })
      );
      const t = setup({ alertController: { create }, statusOptions: [] });
      await t.page.setStatusForSelectedGames();
      expect(create.mock.calls[0][0].message).toBe(
        'Apply status to 2 selected games. Only PC changes for Hades. Its other platforms stay as they are.'
      );
      expect(t.setGameStatusForGames).toHaveBeenCalledWith(
        [
          { igdbGameId: '113112', platformIgdbId: 6 },
          { igdbGameId: '1331', platformIgdbId: 6 },
        ],
        null
      );
      expect(t.presentToast).toHaveBeenCalledWith('Status updated. Other platforms unchanged.');
    });

    it('under Group by platform, acts only on the platform rows actually selected', async () => {
      // Only the Switch row is selected: it isn't the card's shown row, but it has its own
      // place under the Switch section.
      const t = setup({
        groupBy: 'platform',
        selectedGameKeys: new Set(['113112::130']),
      });
      await t.page.deleteSelectedGames();
      expect(t.confirmDelete.mock.calls[0][0].message).toBe('Delete 1 game?');
      expect(t.removeGames).toHaveBeenCalledWith([{ igdbGameId: '113112', platformIgdbId: 130 }]);
    });

    it('under Group by platform, Select all covers every platform row', () => {
      const t = setup({
        groupBy: 'platform',
        selectedGameKeys: new Set(['113112::6', '113112::130', '1331::6']),
        selectionModeActive: true,
      });
      expect(t.page.isAllDisplayedSelected()).toBe(true);
    });

    it('row actions Delete and Move cover every platform of a grouped card', async () => {
      const t = setup({
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      });
      await t.page.removeGameFromPopover(hadesPc);
      expect(t.confirmDelete.mock.calls[0][0].message).toBe('Delete Hades on PC and Switch?');
      expect(t.removeGames).toHaveBeenCalledWith([
        { igdbGameId: '113112', platformIgdbId: 6 },
        { igdbGameId: '113112', platformIgdbId: 130 },
      ]);

      await t.page.moveGameFromPopover(hadesPc);
      expect(t.moveGamesToList).toHaveBeenCalledWith(
        [
          { igdbGameId: '113112', platformIgdbId: 6 },
          { igdbGameId: '113112', platformIgdbId: 130 },
        ],
        'wishlist'
      );
      expect(t.presentToast).toHaveBeenCalledWith('Moved Hades on PC and Switch to Wishlist.');
    });

    it('row actions on a filtered card name the platform and say the other one stays', async () => {
      // A filter left only Switch on the card; PC is still in the Collection.
      const t = setup({
        displayedGames: [hadesSwitch],
        rowsByCardKey: new Map([['113112::130', [hadesSwitch]]]),
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      });
      await t.page.removeGameFromPopover(hadesSwitch);
      expect(t.confirmDelete.mock.calls[0][0].message).toBe(
        'Delete Hades on Switch? Its other platform stays in your Collection.'
      );

      await t.page.moveGameFromPopover(hadesSwitch);
      expect(t.moveGamesToList).toHaveBeenCalledWith(
        [{ igdbGameId: '113112', platformIgdbId: 130 }],
        'wishlist'
      );
      expect(t.presentToast).toHaveBeenCalledWith(
        'Moved Hades on Switch to Wishlist. Its other platform stays in your Collection.'
      );
    });

    it('row actions on a one-platform game keep the plain wording', async () => {
      const t = setup({ popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) } });
      await t.page.removeGameFromPopover(limbo);
      expect(t.confirmDelete.mock.calls[0][0].message).toBe('Delete Limbo?');
      await t.page.moveGameFromPopover(limbo);
      expect(t.presentToast).toHaveBeenCalledWith('Moved Limbo to Wishlist.');
    });

    it('game page Delete and Move name the shown platform', async () => {
      const closeGameDetailModalInternal = vi.fn();
      const t = setup({
        selectedGame: hadesSwitch,
        dismissDetailActionsPopover: vi.fn(() => Promise.resolve()),
        closeGameDetailModalInternal,
        closeGameDetailModal: vi.fn(() => Promise.resolve()),
        removeGame: vi.fn(() => Promise.resolve()),
      });
      await t.page.deleteSelectedGameFromPopover();
      expect(t.confirmDelete.mock.calls[0][0].message).toBe(
        'Delete Hades on Switch? Its other platform stays in your Collection.'
      );
      expect(closeGameDetailModalInternal).toHaveBeenCalledOnce();

      await t.page.moveSelectedGameFromPopover();
      expect(t.moveGame).toHaveBeenCalledWith('113112', 130, 'wishlist');
      expect(t.presentToast).toHaveBeenCalledWith(
        'Moved Hades on Switch to Wishlist. Its other platform stays in your Collection.'
      );
    });

    it('row status, priority and rating on a grouped card say only the shown platform changes', async () => {
      const create = vi.fn((_options: { message: string }) =>
        Promise.resolve({
          present: vi.fn(() => Promise.resolve()),
          onDidDismiss: vi.fn(() => Promise.resolve({ role: 'cancel' })),
        })
      );
      const presentPriorityAlert = vi.fn(() => Promise.resolve(undefined));
      const t = setup({
        alertController: { create },
        statusOptions: [],
        presentPriorityAlert,
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      });
      const note = ' Only PC changes. Its other platforms stay as they are.';

      await t.page.openStatusForGameFromPopover(hadesPc);
      expect(create.mock.calls[0][0].message).toBe(`Choose a status for Hades.${note}`);
      await t.page.openPriorityForGameFromPopover(hadesPc);
      expect(presentPriorityAlert.mock.calls[0]).toContain(`Choose a priority for Hades.${note}`);
      await t.page.openRatingForGameFromPopover(hadesPc);
      expect(t.page.ratingTargetNote).toBe(note);

      await t.page.openRatingForGameFromPopover(limbo);
      expect(t.page.ratingTargetNote).toBe('');
    });

    it('row rating on a card with a borrowed rating edits the platform that holds it', async () => {
      const ratedPc = { ...hadesPc, rating: 4 as const };
      const t = setup({
        displayedGames: [hadesSwitch],
        ratingSourceByRowKey: new Map([['113112::130', ratedPc]]),
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      });
      // Want to Play, but rated on PC: shows that rating and can edit it.
      expect(t.page.getRatingIndicator(hadesSwitch)).toBe(4);
      expect(t.page.canSetRating(hadesSwitch)).toBe(true);

      await t.page.openRatingForGameFromPopover(hadesSwitch);
      expect(t.page.ratingTargetGame).toBe(ratedPc);
      expect(t.page.ratingDraft).toBe(4);
      expect(t.page.ratingTargetNote).toBe(
        ' This changes your rating on PC, which Switch uses too.'
      );
    });

    it('shows and edits a shared rating on the platform that holds it, whatever its status', async () => {
      const replaySwitch = { ...hadesSwitch, status: 'replay' as const, rating: 4 as const };
      const t = setup({
        ratingSourceByRowKey: new Map([['113112::130', replaySwitch]]),
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      });
      expect(t.page.getRatingIndicator(replaySwitch)).toBe(4);
      expect(t.page.canSetRating(replaySwitch)).toBe(true);
      await t.page.openRatingForGameFromPopover(replaySwitch);
      expect(t.page.ratingTargetGame).toBe(replaySwitch);
      expect(t.page.ratingTargetNote).toBe('');
    });

    it('says when deleting or moving a platform takes the only rating with it', async () => {
      const ratedPc = { ...hadesPc, rating: 5 as const };
      const lost = ' Your rating is on PC, so what stays will be unrated.';
      const base = {
        latestListGames: [ratedPc, hadesSwitch],
        rowsByCardKey: new Map(),
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
      };
      const t = setup(base);
      await t.page.removeGameFromPopover(ratedPc);
      expect(t.confirmDelete.mock.calls[0][0].message).toBe(
        `Delete Hades on PC? Its other platform stays in your Collection.${lost}`
      );
      await t.page.moveGameFromPopover(ratedPc);
      expect(t.presentToast).toHaveBeenLastCalledWith(expect.stringContaining(lost));

      // Nothing is lost when the unrated platform goes, or when another one is rated too.
      await t.page.removeGameFromPopover(hadesSwitch);
      expect(t.confirmDelete.mock.calls[1][0].message).not.toContain('unrated');
      const both = setup({
        ...base,
        latestListGames: [ratedPc, { ...hadesSwitch, rating: 3 as const }],
      });
      await both.page.removeGameFromPopover(ratedPc);
      expect(both.confirmDelete.mock.calls[0][0].message).not.toContain('unrated');
    });

    it('row Set tags on a grouped card tags every platform it holds', async () => {
      const t = setup({
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
        changeDetectorRef: { markForCheck: vi.fn() },
        isBulkTagApplying: false,
      });
      await t.page.openTagsForGameFromPopover(hadesPc);
      expect(t.page.isBulkTagModalOpen).toBe(true);
      expect(t.page.bulkTagModalGames).toEqual([hadesPc, hadesSwitch]);
      expect(t.page.bulkTagModalSubject).toBe('Hades on PC and Switch');
    });

    it('counts grouped cards in the status sheet when several are selected', async () => {
      const limboPc = { ...limbo };
      const limbo360 = { ...limbo, platform: 'Xbox 360', platformIgdbId: 12 };
      const create = vi.fn((_options: { message: string }) =>
        Promise.resolve({
          present: vi.fn(() => Promise.resolve()),
          onDidDismiss: vi.fn(() => Promise.resolve({ role: 'cancel' })),
        })
      );
      const t = setup({
        displayedGames: [hadesPc, limboPc],
        rowsByCardKey: new Map([
          ['113112::6', [hadesPc, hadesSwitch]],
          ['1331::6', [limboPc, limbo360]],
        ]),
        alertController: { create },
        statusOptions: [],
      });
      await t.page.setStatusForSelectedGames();
      expect(create.mock.calls[0][0].message).toBe(
        'Apply status to 2 selected games. 2 of them are on more than one platform: only the platform each card shows changes.'
      );
      expect(t.setGameStatusForGames).not.toHaveBeenCalled();
    });
  });

  describe('detail page platforms', () => {
    const botwSwitch = createGame({
      igdbGameId: 'botw',
      title: 'Breath of the Wild',
      platform: 'Switch',
      platformIgdbId: 130,
      status: 'completed',
      createdAt: '2024-01-01T00:00:00.000Z',
    });
    const botwWiiU = createGame({
      igdbGameId: 'botw',
      title: 'Breath of the Wild',
      platform: 'Wii U',
      platformIgdbId: 41,
      createdAt: '2024-02-01T00:00:00.000Z',
    });
    const celeste = createGame({ igdbGameId: 'celeste', platformIgdbId: 130 });

    function setup(settings = { primaryPlatforms: {}, ungroupedGameIds: [] as string[] }) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const settingsService = {
        current: settings,
        getSettings: vi.fn(() => settingsService.current),
        setPrimaryPlatform: vi.fn(),
        setGrouped: vi.fn(),
      };
      const presentToast = vi.fn(() => Promise.resolve(undefined));
      Object.assign(page, {
        latestListGames: [botwSwitch, botwWiiU, celeste],
        platformGroupSettingsService: settingsService,
        changeDetectorRef: { markForCheck: vi.fn() },
        presentToast,
        getGameDisplayTitle: (game: GameEntry) => game.title,
        getGameDisplayPlatformLabel: (game: GameEntry) => game.platform,
      });
      return { page, settingsService, presentToast };
    }

    it('lists every Collection platform, primary first, by the default rule', () => {
      const { page } = setup();
      const group = page.getDetailPlatformGroup(botwWiiU);
      expect(group?.rows).toEqual([botwSwitch, botwWiiU]);
      expect(group?.primary).toBe(botwSwitch);
      expect(group?.grouped).toBe(true);
      expect(page.getDetailPlatformStatusLabel(botwSwitch)).toBe('Completed');
      expect(page.getDetailPlatformStatusLabel(botwWiiU)).toBe('No status');
    });

    it("follows the user's primary pick and the ungrouped list", () => {
      const { page } = setup({ primaryPlatforms: { botw: 41 }, ungroupedGameIds: ['botw'] });
      const group = page.getDetailPlatformGroup(botwSwitch);
      expect(group?.rows).toEqual([botwWiiU, botwSwitch]);
      expect(group?.primary).toBe(botwWiiU);
      expect(group?.grouped).toBe(false);
    });

    it('shows nothing for a single platform or outside the Collection', () => {
      const { page } = setup();
      expect(page.getDetailPlatformGroup(celeste)).toBeNull();
      expect(page.getDetailPlatformGroup({ ...botwSwitch, listType: 'wishlist' })).toBeNull();
    });

    it('borrows a rating on the detail page only while the game is grouped', () => {
      const { page, settingsService } = setup();
      const rated = { ...botwSwitch, rating: 4.5 as const };
      Object.assign(page, { latestListGames: [rated, botwWiiU] });
      expect(page.getDetailBorrowedRating(botwWiiU)).toBe(4.5);
      expect(page.getDetailBorrowedRatingPlatform(botwWiiU)).toBe('Switch');
      expect(page.getDetailBorrowedRating(rated)).toBeNull();
      expect(page.isDetailRatingShared(rated)).toBe(true);
      expect(page.isDetailRatingShared(botwWiiU)).toBe(false);
      expect(page.getDetailBorrowedRatingPlatform(rated)).toBe('');

      settingsService.current = { primaryPlatforms: {}, ungroupedGameIds: ['botw'] };
      expect(page.getDetailBorrowedRating(botwWiiU)).toBeNull();
      expect(page.isDetailRatingShared(rated)).toBe(false);
    });

    it('rates a finished platform on its own, and otherwise edits the borrowed rating', () => {
      const { page } = setup();
      const rated = { ...botwSwitch, rating: 4.5 as const };
      const finishedWiiU = { ...botwWiiU, status: 'completed' as const };
      Object.assign(page, {
        latestListGames: [rated, finishedWiiU],
        debugLogService: { trace: vi.fn() },
        selectedGame: finishedWiiU,
      });
      page.openSelectedGameRatingFromDetail();
      expect(page.ratingTargetGame).toBe(finishedWiiU);
      expect(page.ratingDraft).toBe(4.5);
      expect(page.ratingTargetNote).toBe(
        ' Only Wii U changes. Your rating on Switch stays as it is.'
      );

      Object.assign(page, { latestListGames: [rated, botwWiiU], selectedGame: botwWiiU });
      page.openSelectedGameRatingFromDetail();
      expect(page.ratingTargetGame).toBe(rated);

      Object.assign(page, { selectedGame: rated });
      page.openSelectedGameRatingFromDetail();
      expect(page.ratingTargetGame).toBe(rated);
      expect(page.ratingTargetNote).toBe('');
    });

    it('recomputes when the settings change', () => {
      const { page, settingsService } = setup();
      expect(page.getDetailPlatformGroup(botwWiiU)?.primary).toBe(botwSwitch);
      settingsService.current = { primaryPlatforms: { botw: 41 }, ungroupedGameIds: [] };
      expect(page.getDetailPlatformGroup(botwWiiU)?.primary).toBe(botwWiiU);
    });

    it('saves a primary pick and grouping choice with a toast', async () => {
      const { page, settingsService, presentToast } = setup();
      await page.makeDetailPlatformPrimary(botwWiiU);
      expect(settingsService.setPrimaryPlatform).toHaveBeenCalledWith('botw', 41);
      expect(presentToast).toHaveBeenCalledWith(
        'Wii U is now the primary platform for Breath of the Wild.'
      );
      await page.setDetailGameGrouped(botwWiiU, false);
      expect(settingsService.setGrouped).toHaveBeenCalledWith('botw', false);
      expect(presentToast).toHaveBeenCalledWith(
        'Breath of the Wild now shows a card for each platform.'
      );
    });
  });

  describe('copies', () => {
    type AlertOptions = {
      message: string;
      inputs: Array<{ label: string; value: string }>;
    };
    const VITA = { id: 'ps-vita', name: 'PS Vita', kind: 'hardware', platformIgdbIds: [46, 38] };
    const PSP = { id: 'psp', name: 'PSP', kind: 'hardware', platformIgdbIds: [38] };
    const SWITCH = { id: 'switch', name: 'Switch', kind: 'hardware', platformIgdbIds: [130] };

    function setup(games: GameEntry[], role: string, values?: string[]) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const create = vi.fn((_options: AlertOptions) =>
        Promise.resolve({
          present: vi.fn(() => Promise.resolve()),
          onDidDismiss: vi.fn(() => Promise.resolve({ role, data: { values } })),
        })
      );
      const mocks = {
        setGameCopyForGames: vi.fn().mockResolvedValue(undefined),
        clearSelectionMode: vi.fn(),
        presentToast: vi.fn(() => Promise.resolve(undefined)),
      };
      Object.assign(page, {
        displayedGames: games,
        selectedGameKeys: new Set(
          games.map((game) => `${game.igdbGameId}::${String(game.platformIgdbId)}`)
        ),
        gameShelfService: mocks,
        copySettingsService: { getLocations: () => [VITA, PSP, SWITCH] },
        alertController: { create },
        clearSelectionMode: mocks.clearSelectionMode,
        presentToast: mocks.presentToast,
        debugLogService: { trace: vi.fn() },
      });
      return { page, create, ...mocks };
    }

    it('offers locations covering any selected game and adds only where they fit', async () => {
      const t = setup(
        [
          createGame({ igdbGameId: '1', platformIgdbId: 38 }),
          createGame({ igdbGameId: '2', platformIgdbId: 46 }),
          createGame({ igdbGameId: '3', platformIgdbId: 6 }),
          createGame({ igdbGameId: '4', platformIgdbId: 38, listType: 'wishlist' }),
        ],
        'add',
        ['ps-vita', 'psp']
      );

      await t.page.setCopiesForSelectedGames();

      expect(t.create.mock.calls[0][0].inputs.map((input) => input.value)).toEqual([
        'ps-vita',
        'psp',
      ]);
      expect(t.create.mock.calls[0][0].message).toContain('3 selected games');
      expect(t.setGameCopyForGames).toHaveBeenCalledWith(
        [
          { igdbGameId: '1', platformIgdbId: 38, locationId: 'ps-vita' },
          { igdbGameId: '1', platformIgdbId: 38, locationId: 'psp' },
          { igdbGameId: '2', platformIgdbId: 46, locationId: 'ps-vita' },
        ],
        true
      );
      expect(t.clearSelectionMode).toHaveBeenCalledOnce();
      expect(t.presentToast).toHaveBeenCalledWith(
        'Copies updated. Skipped 1 that no chosen location covers.'
      );
    });

    it('removes copies through Remove', async () => {
      const t = setup([createGame({ igdbGameId: '1', platformIgdbId: 130 })], 'remove', ['switch']);
      await t.page.setCopiesForSelectedGames();
      expect(t.setGameCopyForGames).toHaveBeenCalledWith(
        [{ igdbGameId: '1', platformIgdbId: 130, locationId: 'switch' }],
        false
      );
      expect(t.presentToast).toHaveBeenCalledWith('Copies updated.');
    });

    it('does nothing when cancelled, nothing is picked, or nothing fits', async () => {
      const games = [createGame({ igdbGameId: '1', platformIgdbId: 38 })];
      await setup(games, 'cancel', ['psp']).page.setCopiesForSelectedGames();
      const empty = setup(games, 'add', []);
      await empty.page.setCopiesForSelectedGames();
      expect(empty.setGameCopyForGames).not.toHaveBeenCalled();

      const pc = setup([createGame({ platformIgdbId: 6 })], 'add', ['psp']);
      await pc.page.setCopiesForSelectedGames();
      expect(pc.create).not.toHaveBeenCalled();
      expect(pc.presentToast).toHaveBeenCalledWith(
        'No copy location covers these platforms. Add one in Settings → Copies.'
      );

      const wishlistOnly = setup([createGame({ listType: 'wishlist' })], 'add', ['psp']);
      await wishlistOnly.page.setCopiesForSelectedGames();
      expect(wishlistOnly.presentToast).not.toHaveBeenCalled();
    });

    it('reports a failed bulk update and keeps the selection for a retry', async () => {
      const t = setup([createGame({ platformIgdbId: 38 })], 'add', ['psp']);
      t.setGameCopyForGames.mockRejectedValueOnce(new Error('gone'));
      await t.page.setCopiesForSelectedGames();
      expect(t.presentToast).toHaveBeenCalledExactlyOnceWith(
        'Unable to update copies for every selected game.',
        'danger'
      );
      expect(t.clearSelectionMode).not.toHaveBeenCalled();
    });
  });

  describe('priority', () => {
    type AlertOptions = {
      message: string;
      inputs: Array<{ value: string; checked: boolean }>;
      buttons: Array<{ role?: string; handler?: (value?: string | null) => unknown }>;
    };
    const identity = (game: GameEntry): string =>
      `${game.igdbGameId}::${String(game.platformIgdbId)}`;

    function setup(games: GameEntry[], role: string, picked?: string) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const handlerResults: unknown[] = [];
      const create = vi.fn((options: AlertOptions) =>
        Promise.resolve({
          present: vi.fn(() => Promise.resolve()),
          onDidDismiss: vi.fn(() => {
            const button = options.buttons.find((entry) => entry.role === role);
            handlerResults.push(button?.handler?.(picked));
            return Promise.resolve({ role });
          }),
        })
      );
      const mocks = {
        setGamePriorityForGames: vi.fn().mockResolvedValue(undefined),
        setGamePriority: vi.fn((_id: string, _platform: number, priority: string | null) =>
          Promise.resolve({ ...games[0], priority })
        ),
        clearSelectionMode: vi.fn(),
        presentToast: vi.fn(() => Promise.resolve(undefined)),
        applyUpdatedGame: vi.fn(),
      };
      Object.assign(page, {
        displayedGames: games,
        selectedGameKeys: new Set(games.map(identity)),
        selectedGame: games[0],
        gameShelfService: mocks,
        alertController: { create },
        popoverController: { dismiss: vi.fn(() => Promise.resolve(true)) },
        getGameDisplayTitle: (game: GameEntry) => game.title,
        clearSelectionMode: mocks.clearSelectionMode,
        presentToast: mocks.presentToast,
        applyUpdatedGame: mocks.applyUpdatedGame,
        debugLogService: { trace: vi.fn() },
      });
      return { page, create, handlerResults, ...mocks };
    }

    it('sets priority for selected games, skipping completed and dropped ones', async () => {
      const t = setup(
        [
          createGame({ igdbGameId: '25', platformIgdbId: 6 }),
          createGame({ igdbGameId: '26', platformIgdbId: 6, status: 'completed' }),
          createGame({ igdbGameId: '27', platformIgdbId: 6, status: 'dropped' }),
        ],
        'confirm',
        'high'
      );

      await t.page.setPriorityForSelectedGames();

      expect(t.setGamePriorityForGames).toHaveBeenCalledWith(
        [{ igdbGameId: '25', platformIgdbId: 6 }],
        'high'
      );
      expect(t.create.mock.calls[0][0].message).toContain('1 selected game.');
      expect(t.clearSelectionMode).toHaveBeenCalledOnce();
      expect(t.presentToast).toHaveBeenCalledWith(
        'Priority updated. Skipped 2 completed or dropped.'
      );
    });

    it('does nothing when no selected game can have a priority', async () => {
      const t = setup([createGame({ status: 'completed' })], 'confirm', 'high');
      await t.page.setPriorityForSelectedGames();

      expect(t.create).not.toHaveBeenCalled();
      expect(t.setGamePriorityForGames).not.toHaveBeenCalled();

      const empty = setup([], 'confirm', 'high');
      await empty.page.setPriorityForSelectedGames();
      expect(empty.presentToast).not.toHaveBeenCalled();
    });

    it('clears only through Clear, and stays open on Apply with nothing picked', async () => {
      const games = [createGame({ igdbGameId: '25', platformIgdbId: 6 })];

      const cleared = setup(games, 'destructive');
      await cleared.page.setPriorityForSelectedGames();
      expect(cleared.setGamePriorityForGames).toHaveBeenCalledWith(expect.anything(), null);
      expect(cleared.presentToast).toHaveBeenCalledWith('Priority updated.');

      const cancelled = setup(games, 'cancel');
      await cancelled.page.setPriorityForSelectedGames();
      expect(cancelled.setGamePriorityForGames).not.toHaveBeenCalled();

      const unpicked = setup(games, 'confirm', undefined);
      await unpicked.page.setPriorityForSelectedGames();
      expect(unpicked.handlerResults).toEqual([false]);
    });

    it('reports a failed bulk update and keeps the selection for a retry', async () => {
      const t = setup([createGame({})], 'confirm', 'high');
      t.setGamePriorityForGames.mockRejectedValueOnce(new Error('gone'));

      await t.page.setPriorityForSelectedGames();

      expect(t.presentToast).toHaveBeenCalledExactlyOnceWith(
        'Unable to update priority for every selected game.',
        'danger'
      );
      expect(t.clearSelectionMode).not.toHaveBeenCalled();
    });

    it('edits one game from the row menu, starting from its priority', async () => {
      const game = createGame({ priority: 'low' });
      const t = setup([game], 'confirm', 'medium');

      await t.page.openPriorityForGameFromPopover(game);

      expect(t.create.mock.calls[0][0].inputs.map((input) => input.checked)).toEqual([
        false,
        false,
        true,
      ]);
      expect(t.setGamePriority).toHaveBeenCalledWith(
        game.igdbGameId,
        game.platformIgdbId,
        'medium'
      );
      expect(t.applyUpdatedGame).toHaveBeenCalledOnce();
      expect(t.presentToast).toHaveBeenCalledWith('Game priority updated.');

      const cancelled = setup([game], 'cancel');
      await cancelled.page.openPriorityForGameFromPopover(game);
      expect(cancelled.setGamePriority).not.toHaveBeenCalled();
    });

    it('updates from the detail page and reports failures', async () => {
      const t = setup([createGame({})], 'confirm');

      await t.page.onSelectedGamePriorityChange(null);
      expect(t.presentToast).toHaveBeenCalledWith('Game priority cleared.');

      t.setGamePriority.mockRejectedValueOnce(new Error('gone'));
      await t.page.onSelectedGamePriorityChange('high');
      expect(t.presentToast).toHaveBeenCalledWith('Unable to update game priority.', 'danger');
    });

    it('shows either the priority or the rating in a row, never both', () => {
      const { page } = setup([], 'cancel');
      const shown = (status: GameEntry['status']): unknown[] => {
        const game = createGame({ status, priority: 'high', rating: 4.5 });
        return [page.getPriorityIndicator(game)?.value ?? null, page.getRatingIndicator(game)];
      };

      for (const status of [null, 'playing', 'wantToPlay', 'paused', 'replay'] as const) {
        expect(shown(status)).toEqual(['high', null]);
      }

      for (const status of ['completed', 'dropped'] as const) {
        expect(shown(status)).toEqual([null, 4.5]);
      }
    });

    it('shows the row indicator only for an effective priority', () => {
      const { page } = setup([], 'cancel');

      expect(page.getPriorityIndicator(createGame({ priority: 'high' }))?.label).toBe('High');
      expect(page.getPriorityIndicator(createGame({}))).toBeNull();
      const completed = createGame({ priority: 'high', status: 'completed' });
      expect(page.getPriorityIndicator(completed)).toBeNull();
      expect(page.canSetPriority(completed)).toBe(false);
      expect(page.canSetRating(completed)).toBe(true);
      expect(page.canSetRating(createGame({ status: 'replay' }))).toBe(false);
    });
  });

  it('sets status for selected games using batched service call', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
      statusOptions: Array<{ value: 'playing' | 'completed'; label: string }>;
    };
    const first = createGame({ igdbGameId: '25', platformIgdbId: 6 });
    const second = createGame({ igdbGameId: '26', platformIgdbId: 130 });
    const setGameStatusForGames = vi.fn().mockResolvedValue(undefined);
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const alertController = {
      create: vi.fn(
        (options: {
          buttons: Array<{ role?: string; handler?: (value: string | null | undefined) => void }>;
        }) =>
          Promise.resolve({
            present: vi.fn(() => Promise.resolve()),
            onDidDismiss: vi.fn(() => {
              const confirmButton = options.buttons.find((button) => button.role === 'confirm');
              confirmButton?.handler?.('completed');
              return Promise.resolve({ role: 'confirm' });
            }),
          })
      ),
    };

    Object.assign(page, {
      displayedGames: [first, second],
      selectedGameKeys: new Set(['25::6', '26::130']),
      statusOptions: [
        { value: 'playing', label: 'Playing' },
        { value: 'completed', label: 'Completed' },
      ],
      gameShelfService: { setGameStatusForGames },
      alertController,
      clearSelectionMode,
      presentToast,
      debugLogService: { trace: vi.fn() },
    });

    await (
      page as unknown as { setStatusForSelectedGames: () => Promise<void> }
    ).setStatusForSelectedGames();

    expect(setGameStatusForGames).toHaveBeenCalledWith(
      [
        { igdbGameId: '25', platformIgdbId: 6 },
        { igdbGameId: '26', platformIgdbId: 130 },
      ],
      'completed'
    );
    expect(clearSelectionMode).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('Status updated.');
  });

  it('stays open on Apply with no status picked, and clears only through Clear', async () => {
    const handlerResults: unknown[] = [];

    async function run(role: string, picked?: string) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const setGameStatusForGames = vi.fn().mockResolvedValue(undefined);
      type Button = { role?: string; handler?: (value?: string) => unknown };
      Object.assign(page, {
        displayedGames: [createGame({ igdbGameId: '25', platformIgdbId: 6 })],
        selectedGameKeys: new Set(['25::6']),
        gameShelfService: { setGameStatusForGames },
        alertController: {
          create: (options: { buttons: Button[] }) =>
            Promise.resolve({
              present: () => Promise.resolve(),
              onDidDismiss: () => {
                const button = options.buttons.find((entry) => entry.role === role);
                handlerResults.push(button?.handler?.(picked));
                // Ionic keeps the alert open when a handler returns false.
                return Promise.resolve({ role: handlerResults.at(-1) === false ? 'cancel' : role });
              },
            }),
        },
        statusOptions: [{ value: 'playing', label: 'Playing' }],
        clearSelectionMode: vi.fn(),
        presentToast: vi.fn(() => Promise.resolve(undefined)),
        debugLogService: { trace: vi.fn() },
      });
      await page.setStatusForSelectedGames();
      return setGameStatusForGames;
    }

    expect(await run('confirm')).not.toHaveBeenCalled();
    expect(handlerResults).toEqual([false]);
    expect(await run('confirm', 'playing')).toHaveBeenCalledWith(expect.anything(), 'playing');
    expect(await run('destructive')).toHaveBeenCalledWith(expect.anything(), null);
    expect(await run('cancel')).not.toHaveBeenCalled();
  });

  it('reports a failed bulk status update and keeps the selection', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const clearSelectionMode = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    Object.assign(page, {
      displayedGames: [createGame({ igdbGameId: '25', platformIgdbId: 6 })],
      selectedGameKeys: new Set(['25::6']),
      gameShelfService: { setGameStatusForGames: vi.fn().mockRejectedValue(new Error('gone')) },
      alertController: {
        create: () =>
          Promise.resolve({
            present: () => Promise.resolve(),
            onDidDismiss: () => Promise.resolve({ role: 'destructive' }),
          }),
      },
      statusOptions: [],
      clearSelectionMode,
      presentToast,
      debugLogService: { trace: vi.fn() },
    });

    await page.setStatusForSelectedGames();

    expect(presentToast).toHaveBeenCalledExactlyOnceWith(
      'Unable to update status for every selected game.',
      'danger'
    );
    expect(clearSelectionMode).not.toHaveBeenCalled();
  });

  describe('bulk tags', () => {
    const tag = { id: 1, name: 'Favorite', color: '#ff0000', createdAt: 'x', updatedAt: 'x' };
    const changes = { addTagIds: [1], removeTagIds: [2] };

    function setup(tags: unknown[] = [tag]) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const games = [
        createGame({ igdbGameId: '30', platformIgdbId: 6 }),
        createGame({ igdbGameId: '31', platformIgdbId: 130 }),
      ];
      const mocks = {
        listTags: vi.fn().mockResolvedValue(tags),
        updateGameTagsForGames: vi.fn().mockResolvedValue(2),
        clearSelectionMode: vi.fn(),
        presentToast: vi.fn(() => Promise.resolve(undefined)),
      };
      const detectChanges = vi.fn();
      Object.assign(page, {
        displayedGames: games,
        selectedGameKeys: new Set(['30::6', '31::130']),
        gameShelfService: mocks,
        clearSelectionMode: mocks.clearSelectionMode,
        presentToast: mocks.presentToast,
        changeDetectorRef: { markForCheck: vi.fn(), detectChanges },
        debugLogService: { trace: vi.fn() },
        isBulkTagModalOpen: false,
        isBulkTagApplying: false,
      });
      return { page, games, detectChanges, ...mocks };
    }

    it('opens the picker on the selected games, then applies only the changes', async () => {
      const t = setup();
      await t.page.setTagsForSelectedGames();

      expect(t.page.isBulkTagModalOpen).toBe(true);
      expect(t.page.hasSelectedGameModalOpen).toBe(true);
      expect(t.page.bulkTagModalTags).toEqual([tag]);
      expect(t.page.bulkTagModalGames).toEqual(t.games);
      expect(t.page.bulkTagModalSubject).toBe('2 games selected');
      expect(t.updateGameTagsForGames).not.toHaveBeenCalled();

      await t.page.applyBulkTagChanges(changes);

      expect(t.page.isBulkTagModalOpen).toBe(false);
      expect(t.updateGameTagsForGames).toHaveBeenCalledWith(
        [
          { igdbGameId: '30', platformIgdbId: 6 },
          { igdbGameId: '31', platformIgdbId: 130 },
        ],
        changes
      );
      expect(t.clearSelectionMode).toHaveBeenCalledOnce();
      expect(t.presentToast).toHaveBeenCalledExactlyOnceWith('Tags updated.');
    });

    it('changes nothing when cancelled', async () => {
      const t = setup();
      await t.page.setTagsForSelectedGames();
      t.page.closeBulkTagModal();

      expect(t.page.isBulkTagModalOpen).toBe(false);
      expect(t.updateGameTagsForGames).not.toHaveBeenCalled();
      expect(t.clearSelectionMode).not.toHaveBeenCalled();
    });

    it('does not open without tags or selected games', async () => {
      const noTags = setup([]);
      await noTags.page.setTagsForSelectedGames();
      expect(noTags.page.isBulkTagModalOpen).toBe(false);
      expect(noTags.presentToast).toHaveBeenCalledWith('Create a tag first from the Tags page.');

      const noGames = setup();
      Object.assign(noGames.page, { selectedGameKeys: new Set() });
      await noGames.page.setTagsForSelectedGames();
      expect(noGames.page.isBulkTagModalOpen).toBe(false);
    });

    it('keeps the picker, its picks and the selection when an update fails', async () => {
      const t = setup();
      t.updateGameTagsForGames.mockRejectedValueOnce(new Error('gone'));
      await t.page.setTagsForSelectedGames();
      await t.page.applyBulkTagChanges(changes);

      expect(t.page.isBulkTagModalOpen).toBe(true);
      expect(t.page.isBulkTagApplying).toBe(false);
      expect(t.presentToast).toHaveBeenCalledExactlyOnceWith(
        'Unable to update tags for every selected game.',
        'danger'
      );
      expect(t.clearSelectionMode).not.toHaveBeenCalled();
    });

    it('stays up and ignores a second apply while an update is running', async () => {
      const t = setup();
      let finish: (count: number) => void = () => undefined;
      t.updateGameTagsForGames.mockReturnValueOnce(
        new Promise<number>((resolve) => {
          finish = resolve;
        })
      );
      await t.page.setTagsForSelectedGames();
      const applying = t.page.applyBulkTagChanges(changes);

      t.page.closeBulkTagModal();
      await t.page.applyBulkTagChanges(changes);
      expect(t.page.isBulkTagModalOpen).toBe(true);
      expect(t.updateGameTagsForGames).toHaveBeenCalledOnce();

      finish(0);
      await applying;
      expect(t.page.isBulkTagModalOpen).toBe(false);
      expect(t.presentToast).toHaveBeenCalledExactlyOnceWith('No games needed updating.');
    });

    it('closes when its page is left mid-update, and reopens only once that is done', async () => {
      const t = setup();
      let finish: (count: number) => void = () => undefined;
      t.updateGameTagsForGames.mockReturnValueOnce(
        new Promise<number>((resolve) => {
          finish = resolve;
        })
      );
      await t.page.setTagsForSelectedGames();
      const applying = t.page.applyBulkTagChanges(changes);

      t.page.closeBulkTagModalOnLeave();
      expect(t.page.isBulkTagModalOpen).toBe(false);
      expect(t.detectChanges).toHaveBeenCalledOnce();

      await t.page.setTagsForSelectedGames();
      expect(t.page.isBulkTagModalOpen).toBe(false);

      finish(2);
      await applying;
      expect(t.presentToast).toHaveBeenLastCalledWith('Tags updated.');
      await t.page.setTagsForSelectedGames();
      expect(t.page.isBulkTagModalOpen).toBe(true);
    });
  });

  it('single review refresh allows unsupported legacy platforms and uses review messages', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isMetacriticUpdateLoading: boolean;
    };
    const target = createGame({ igdbGameId: '7', platformIgdbId: 999999, title: 'Saturn Title' });
    const loading = {
      present: vi.fn(() => Promise.resolve(undefined)),
      dismiss: vi.fn(() => Promise.resolve(undefined)),
    };
    const refreshGameMetacriticScore = vi.fn(() =>
      Promise.resolve(createGame({ igdbGameId: '7', platformIgdbId: 999999, reviewScore: 84 }))
    );
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const applyUpdatedGame = vi.fn();

    Object.assign(page, {
      selectedGame: target,
      isMetacriticUpdateLoading: false,
      loadingController: { create: vi.fn(() => Promise.resolve(loading)) },
      gameShelfService: { refreshGameMetacriticScore },
      presentToast,
      applyUpdatedGame,
      openReviewPickerModal: vi.fn(),
    });

    await (
      page as unknown as { refreshSelectedGameReviewScore: () => Promise<void> }
    ).refreshSelectedGameReviewScore();

    expect(refreshGameMetacriticScore).toHaveBeenCalledWith('7', 999999);
    expect(presentToast).toHaveBeenCalledWith('Review data updated.');
    expect(presentToast).not.toHaveBeenCalledWith(
      'Metacritic is not supported for this platform.',
      'warning'
    );
    expect((page as { isMetacriticUpdateLoading: boolean }).isMetacriticUpdateLoading).toBe(false);
  });

  it('moves the selected game from the detail popover and closes the modal via the guarded close flow', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
    };
    const target = createGame({
      igdbGameId: '55',
      platformIgdbId: 130,
      listType: 'collection',
      title: 'Detail Move Game',
    });
    const dismissDetailActionsPopover = vi.fn().mockResolvedValue(undefined);
    const moveGame = vi.fn().mockResolvedValue(undefined);
    const closeGameDetailModal = vi.fn().mockResolvedValue(undefined);

    Object.assign(page, {
      selectedGame: target,
      latestListGames: [target],
      platformGroupSettingsService: {
        getSettings: () => ({ primaryPlatforms: {}, ungroupedGameIds: [] }),
      },
      dismissDetailActionsPopover,
      moveGame,
      closeGameDetailModal,
    });

    await page.moveSelectedGameFromPopover();

    expect(dismissDetailActionsPopover).toHaveBeenCalledOnce();
    expect(moveGame).toHaveBeenCalledWith(target);
    expect(closeGameDetailModal).toHaveBeenCalledOnce();
  });

  it('single pricing refresh opens picker for PSPrices platforms', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isPricingPickerLoading: boolean;
    };
    const target = createGame({
      igdbGameId: '88',
      platformIgdbId: 167,
      title: 'PS Game',
      listType: 'wishlist',
    });
    const openPricingPickerModal = vi.fn();
    const runPricingPickerSearch = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      selectedGame: target,
      isPricingPickerLoading: false,
      gameShelfService: {
        isPricingSupportedPlatform: vi.fn(() => true),
      },
      openPricingPickerModal,
      runPricingPickerSearch,
      presentToast: vi.fn(() => Promise.resolve(undefined)),
    });

    await (
      page as unknown as { refreshSelectedGamePricing: () => Promise<void> }
    ).refreshSelectedGamePricing();

    expect(openPricingPickerModal).toHaveBeenCalledWith(target);
    expect(runPricingPickerSearch).toHaveBeenCalledOnce();
  });

  it('single pricing refresh uses direct lookup for Steam', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isPricingPickerLoading: boolean;
    };
    const target = createGame({
      igdbGameId: '89',
      platformIgdbId: 6,
      title: 'Steam Game',
      listType: 'wishlist',
    });
    const loading = {
      present: vi.fn(() => Promise.resolve(undefined)),
      dismiss: vi.fn(() => Promise.resolve(undefined)),
    };
    const refreshGamePricing = vi.fn(() =>
      Promise.resolve(createGame({ igdbGameId: '89', platformIgdbId: 6, priceAmount: 19.99 }))
    );
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const applyUpdatedGame = vi.fn();

    Object.assign(page, {
      selectedGame: target,
      isPricingPickerLoading: false,
      loadingController: { create: vi.fn(() => Promise.resolve(loading)) },
      gameShelfService: {
        isPricingSupportedPlatform: vi.fn(() => true),
        refreshGamePricing,
        hasUnifiedPriceData: vi.fn(() => true),
      },
      applyUpdatedGame,
      presentToast,
    });

    await (
      page as unknown as { refreshSelectedGamePricing: () => Promise<void> }
    ).refreshSelectedGamePricing();

    expect(refreshGamePricing).toHaveBeenCalledWith('89', 6);
    expect(presentToast).toHaveBeenCalledWith('Pricing updated.');
  });

  it('applies selected pricing candidate using preferred psprices url', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      pricingPickerTargetGame: GameEntry | null;
      isPricingPickerLoading: boolean;
    };
    const target = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      listType: 'wishlist',
    });
    const updated = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      listType: 'wishlist',
      priceAmount: 19.9,
      priceCurrency: 'CHF',
    });
    const refreshGamePricingWithQuery = vi.fn(() => Promise.resolve(updated));
    const applyUpdatedGame = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const closePricingPickerModal = vi.fn();

    Object.assign(page, {
      pricingPickerTargetGame: target,
      isPricingPickerLoading: false,
      gameShelfService: {
        refreshGamePricingWithQuery,
        hasUnifiedPriceData: vi.fn(() => true),
      },
      applyUpdatedGame,
      presentToast,
      closePricingPickerModal,
      changeDetectorRef: { markForCheck: vi.fn() },
    });

    await page.applySelectedPricingCandidate({
      title: 'Night In The Woods',
      amount: 19.9,
      currency: 'CHF',
      regularAmount: null,
      discountPercent: null,
      isFree: false,
      url: 'https://psprices.com/region-ch/game/5825037/night-in-the-woods',
      score: 100,
    });

    expect(refreshGamePricingWithQuery).toHaveBeenCalledWith('10148', 167, {
      title: 'Night In The Woods',
      preferredUrl: 'https://psprices.com/region-ch/game/5825037/night-in-the-woods',
    });
    expect(applyUpdatedGame).toHaveBeenCalledWith(updated);
    expect(closePricingPickerModal).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('Pricing updated.');
  });

  it('applies selected review candidate using preferred review url', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      reviewPickerTargetGame: GameEntry | null;
      isReviewPickerLoading: boolean;
    };
    const target = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      listType: 'wishlist',
    });
    const updated = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      reviewScore: 88,
      metacriticScore: 88,
    });
    const refreshGameMetacriticScoreWithQuery = vi.fn(() => Promise.resolve(updated));
    const applyUpdatedGame = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const closeReviewPickerModal = vi.fn();

    Object.assign(page, {
      reviewPickerTargetGame: target,
      isReviewPickerLoading: false,
      gameShelfService: { refreshGameMetacriticScoreWithQuery },
      applyUpdatedGame,
      presentToast,
      closeReviewPickerModal,
      changeDetectorRef: { markForCheck: vi.fn() },
    });

    await page.applySelectedReviewCandidate({
      title: 'Night In The Woods',
      releaseYear: 2017,
      platform: 'PlayStation 5',
      reviewScore: 88,
      reviewUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
      reviewSource: 'metacritic',
      metacriticScore: 88,
      metacriticUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
    });

    expect(refreshGameMetacriticScoreWithQuery).toHaveBeenCalledWith('10148', 167, {
      title: 'Night In The Woods',
      releaseYear: 2017,
      platform: 'PlayStation 5',
      platformIgdbId: 167,
      mobygamesGameId: null,
      preferredUrl: 'https://www.metacritic.com/game/night-in-the-woods-alt/',
    });
    expect(applyUpdatedGame).toHaveBeenCalledWith(updated);
    expect(closeReviewPickerModal).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('Review data updated.');
  });

  it('applies selected image via custom cover path', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
    };
    const target = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      listType: 'wishlist',
    });
    const updated = createGame({
      igdbGameId: '10148',
      platformIgdbId: 167,
      title: 'Night In The Woods',
      customCoverUrl: 'https://images.example.com/custom-cover.jpg',
      listType: 'wishlist',
    });
    const setGameCustomCover = vi.fn(() => Promise.resolve(updated));
    const updateGameCover = vi.fn();
    const applyUpdatedGame = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));
    const closeImagePickerModal = vi.fn();

    Object.assign(page, {
      selectedGame: target,
      gameShelfService: {
        setGameCustomCover,
        updateGameCover,
      },
      applyUpdatedGame,
      presentToast,
      closeImagePickerModal,
    });

    await page.applySelectedImage('https://images.example.com/custom-cover.jpg');

    expect(setGameCustomCover).toHaveBeenCalledWith(
      '10148',
      167,
      'https://images.example.com/custom-cover.jpg'
    );
    expect(updateGameCover).not.toHaveBeenCalled();
    expect(applyUpdatedGame).toHaveBeenCalledWith(updated, { refreshCover: true });
    expect(closeImagePickerModal).toHaveBeenCalledOnce();
    expect(presentToast).toHaveBeenCalledWith('Game image updated.');
  });

  it('shows box art options through the image proxy but saves the original URL', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const url = 'https://cdn.thegamesdb.net/images/large/boxart/front/25718-1.jpg';
    const game = { igdbGameId: '10148', platformIgdbId: 46 } as GameEntry;
    const setGameCustomCover = vi.fn().mockResolvedValue(game);
    Object.assign(page, {
      selectedGame: game,
      gameShelfService: { setGameCustomCover },
      applyUpdatedGame: vi.fn(),
      presentToast: vi.fn().mockResolvedValue(undefined),
      closeImagePickerModal: vi.fn(),
    });

    expect(page.getBoxArtOptionSrc(url)).toContain(
      `/v1/images/proxy?url=${encodeURIComponent(url)}`
    );
    expect(page.getBoxArtOptionSrc('javascript:alert(1)')).toBe('assets/icon/placeholder.png');

    await page.applySelectedImage(url);
    expect(setGameCustomCover).toHaveBeenCalledWith('10148', 46, url);
  });

  describe('custom image URL in Customize', () => {
    function setUpPage(setGameCustomCover: ReturnType<typeof vi.fn>) {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      const applyUpdatedGame = vi.fn();
      const presentToast = vi.fn(() => Promise.resolve(undefined));
      Object.assign(page, {
        selectedGame: createGame({ igdbGameId: '10148', platformIgdbId: 46 }),
        gameShelfService: { setGameCustomCover },
        applyUpdatedGame,
        presentToast,
        changeDetectorRef: { markForCheck: vi.fn() },
        editMetadataCustomCoverPreview: null,
        editMetadataCustomCoverUrl: '',
        isEditMetadataCustomCoverUrlApplying: false,
      });
      return { page, applyUpdatedGame, presentToast };
    }

    it('saves a pasted URL as the custom cover and previews it', async () => {
      const url = 'https://cdn.thegamesdb.net/images/original/boxart/front/25718-1.jpg';
      const updated = createGame({ igdbGameId: '10148', platformIgdbId: 46, customCoverUrl: url });
      const setGameCustomCover = vi.fn().mockResolvedValue(updated);
      const { page, applyUpdatedGame, presentToast } = setUpPage(setGameCustomCover);

      page.onEditMetadataCustomCoverUrlChange(
        new CustomEvent('ionInput', { detail: { value: `  ${url}  ` } })
      );
      await page.applyCustomImageUrlFromEditMetadata();

      expect(setGameCustomCover).toHaveBeenCalledWith('10148', 46, url);
      expect(applyUpdatedGame).toHaveBeenCalledWith(updated, { refreshCover: true });
      expect(page.editMetadataCustomCoverPreview).toBe(page.getBoxArtOptionSrc(url));
      expect(page.editMetadataCustomCoverUrl).toBe('');
      expect(page.isEditMetadataCustomCoverUrlApplying).toBe(false);
      expect(presentToast).toHaveBeenCalledWith('Custom image updated.');
    });

    it.each([
      'not a url',
      'javascript:alert(1)',
      'data:image/png;base64,Zm9v',
      '//images.example.com/cover.jpg',
      'https://user:pass@images.example.com/cover.jpg',
    ])('rejects %s without saving', async (value) => {
      const setGameCustomCover = vi.fn();
      const { page, presentToast } = setUpPage(setGameCustomCover);
      page.editMetadataCustomCoverUrl = value;

      await page.applyCustomImageUrlFromEditMetadata();

      expect(setGameCustomCover).not.toHaveBeenCalled();
      expect(page.editMetadataCustomCoverUrl).toBe(value);
      expect(presentToast).toHaveBeenCalledWith('Enter a valid http or https image URL.', 'danger');
    });

    it('keeps the typed URL and reports when saving fails', async () => {
      const setGameCustomCover = vi.fn().mockRejectedValue(new Error('gone'));
      const { page, applyUpdatedGame, presentToast } = setUpPage(setGameCustomCover);
      page.editMetadataCustomCoverUrl = 'https://images.example.com/cover.jpg';

      await page.applyCustomImageUrlFromEditMetadata();

      expect(applyUpdatedGame).not.toHaveBeenCalled();
      expect(page.editMetadataCustomCoverUrl).toBe('https://images.example.com/cover.jpg');
      expect(page.editMetadataCustomCoverPreview).toBeNull();
      expect(page.isEditMetadataCustomCoverUrlApplying).toBe(false);
      expect(presentToast).toHaveBeenCalledWith('Unable to set custom image.', 'danger');
    });

    it('ignores a second apply while one is in flight', async () => {
      const setGameCustomCover = vi.fn();
      const { page } = setUpPage(setGameCustomCover);
      page.editMetadataCustomCoverUrl = 'https://images.example.com/cover.jpg';
      page.isEditMetadataCustomCoverUrlApplying = true;

      await page.applyCustomImageUrlFromEditMetadata();

      expect(setGameCustomCover).not.toHaveBeenCalled();
    });

    it('clears the preview after resetting to the default image', async () => {
      const setGameCustomCover = vi.fn().mockResolvedValue(createGame());
      const { page } = setUpPage(setGameCustomCover);
      page.editMetadataCustomCoverPreview = 'https://images.example.com/cover.jpg';

      await page.resetCustomImageFromEditMetadata();

      expect(setGameCustomCover).toHaveBeenCalledWith('10148', 46, null);
      expect(page.editMetadataCustomCoverPreview).toBeNull();
    });
  });

  it('single pricing refresh is blocked for non-wishlist games', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isPricingPickerLoading: boolean;
    };
    const target = createGame({
      igdbGameId: '90',
      platformIgdbId: 6,
      title: 'Collection Steam Game',
      listType: 'collection',
    });
    const refreshGamePricing = vi.fn();
    const presentToast = vi.fn(() => Promise.resolve(undefined));

    Object.assign(page, {
      selectedGame: target,
      isPricingPickerLoading: false,
      gameShelfService: {
        isPricingSupportedPlatform: vi.fn(() => true),
        refreshGamePricing,
      },
      presentToast,
    });

    await (
      page as unknown as { refreshSelectedGamePricing: () => Promise<void> }
    ).refreshSelectedGamePricing();

    expect(presentToast).toHaveBeenCalledWith(
      'Pricing is only available for wishlist games.',
      'warning'
    );
    expect(refreshGamePricing).not.toHaveBeenCalled();
  });

  it('bulk pricing refresh is skipped for collection list type', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      displayedGames: GameEntry[];
      selectedGameKeys: Set<string>;
      listType: 'collection' | 'wishlist';
    };
    const runBulkAction = vi.fn();

    Object.assign(page, {
      displayedGames: [createGame({ igdbGameId: '91', platformIgdbId: 6, listType: 'collection' })],
      selectedGameKeys: new Set(['91::6']),
      listType: 'collection',
      runBulkAction,
      gameShelfService: {
        isPricingSupportedPlatform: vi.fn(() => true),
      },
    });

    await (
      page as unknown as { updatePricingForSelectedGames: () => Promise<void> }
    ).updatePricingForSelectedGames();

    expect(runBulkAction).not.toHaveBeenCalled();
  });

  it('detailVideos uses actively viewed detail game in similar discovery mode', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isSimilarDiscoveryDetailModalOpen: boolean;
      similarDiscoveryDetail: GameCatalogResult | GameEntry | null;
    };
    const selected = createGame({
      videos: [{ id: 1, name: 'Selected', videoId: 'PIF_fqFZEuk', url: '' }],
    });
    const discovery: GameCatalogResult = {
      igdbGameId: '2',
      title: 'Discovery',
      coverUrl: null,
      coverSource: 'none',
      platform: 'Switch',
      platformIgdbId: 130,
      platforms: ['Switch'],
      releaseDate: null,
      releaseYear: null,
      videos: [{ id: 2, name: 'Discovery', videoId: 'Qf8JjQvYUFs', url: '' }],
    };

    Object.assign(page, {
      selectedGame: selected,
      isSimilarDiscoveryDetailModalOpen: true,
      similarDiscoveryDetail: discovery,
    });

    expect(page.detailVideos[0]?.videoId).toBe('Qf8JjQvYUFs');
    expect(page.hasDetailVideosShortcut).toBe(true);
  });

  it('hasDetailVideosShortcut is false when active detail videos are not valid YouTube ids', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      selectedGame: GameEntry | null;
      isSimilarDiscoveryDetailModalOpen: boolean;
      similarDiscoveryDetail: GameCatalogResult | GameEntry | null;
    };
    const selected = {
      ...createGame(),
      videos: [{ id: 1, name: 'Invalid', videoId: 'abc def', url: '' }],
    } as GameEntry;

    Object.assign(page, {
      selectedGame: selected,
      isSimilarDiscoveryDetailModalOpen: false,
      similarDiscoveryDetail: null,
    });

    expect(page.detailVideos).toHaveLength(1);
    expect(page.hasDetailVideosShortcut).toBe(false);
  });

  it('formats row price as CHF for wishlist rows', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      listType: 'collection' | 'wishlist';
    };
    Object.assign(page, { listType: 'wishlist' });

    const label = page.getRowPriceLabel(createGame({ priceAmount: 19.99 }));

    expect(label).toContain('CHF');
    expect(label).toContain('19.99');
  });

  it('does not show row price for collection rows', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent & {
      listType: 'collection' | 'wishlist';
    };
    Object.assign(page, { listType: 'collection' });

    expect(page.getRowPriceLabel(createGame({ priceAmount: 19.99 }))).toBeNull();
  });

  it('defaults to full motion when matchMedia is unavailable', () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- saved only for restoration, never invoked unbound
    const originalMatchMedia = window.matchMedia;

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: undefined,
    });

    try {
      expect(page['shouldReduceMotion']()).toBe(false);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('hasSelectedGameModalOpen flags each modal that acts on the selected game', () => {
    const flags = [
      'isEditMetadataModalOpen',
      'isEditMetadataSaving',
      'isFixMatchModalOpen',
      'isImagePickerModalOpen',
      'isHltbPickerModalOpen',
      'isReviewPickerModalOpen',
      'isPricingPickerModalOpen',
      'isManualPickerModalOpen',
      'isRomPickerModalOpen',
      'isExternalMetadataModalOpen',
      'isEmulatorJsModalOpen',
      'isNotesModalOpen',
      'isBulkTagModalOpen',
    ] as const;
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const closeAll = (): void => {
      Object.assign(page, Object.fromEntries(flags.map((flag) => [flag, false])), {
        isGameDetailModalOpen: true,
        isRatingModalOpen: true,
        isVideosModalOpen: true,
      });
    };

    closeAll();
    expect(page.hasSelectedGameModalOpen).toBe(false);

    for (const flag of flags) {
      closeAll();
      Object.assign(page, { [flag]: true });
      expect(page.hasSelectedGameModalOpen, flag).toBe(true);
    }
  });

  it('isSelectedGameBusy flags a stacked modal or any presented alert/popover', async () => {
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const alertGetTop = vi.fn().mockResolvedValue(undefined);
    const popoverGetTop = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(page, 'hasSelectedGameModalOpen', { value: false, writable: true });
    Object.assign(page, {
      alertController: { getTop: alertGetTop },
      popoverController: { getTop: popoverGetTop },
    });

    await expect(page.isSelectedGameBusy()).resolves.toBe(false);

    // e.g. the detail's Status select, presented as an alert
    alertGetTop.mockResolvedValueOnce({});
    await expect(page.isSelectedGameBusy()).resolves.toBe(true);

    popoverGetTop.mockResolvedValueOnce({});
    await expect(page.isSelectedGameBusy()).resolves.toBe(true);

    Object.assign(page, { hasSelectedGameModalOpen: true });
    alertGetTop.mockClear();
    await expect(page.isSelectedGameBusy()).resolves.toBe(true);
    expect(alertGetTop).not.toHaveBeenCalled();
  });

  it('openEditMetadataModal opens only for the game still selected after the platform lookup', async () => {
    const first = createGame({ igdbGameId: '10', platformIgdbId: 6, title: 'First' });
    const second = createGame({ igdbGameId: '11', platformIgdbId: 6, title: 'Second' });
    const createPage = (platforms$: Observable<Array<{ id: number; name: string }>>) => {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      Object.assign(page, {
        selectedGame: first,
        isEditMetadataSaving: false,
        isEditMetadataModalOpen: false,
        gameShelfService: { listSearchPlatforms: () => platforms$ },
        debugLogService: { trace: vi.fn() },
        changeDetectorRef: { markForCheck: vi.fn() },
      });
      return page;
    };

    const platforms$ = new Subject<Array<{ id: number; name: string }>>();
    const delayed = createPage(platforms$);
    const pending = delayed.openEditMetadataModal();
    Object.assign(delayed, { selectedGame: second });
    platforms$.next([{ id: 6, name: 'PC' }]);
    await pending;

    expect(delayed.isEditMetadataModalOpen).toBe(false);
    expect(delayed.editMetadataTitle).not.toBe('First');

    // An updated copy of the same game (e.g. a sync refresh) still opens.
    const immediate = createPage(of([{ id: 6, name: 'PC' }]));
    const pendingSame = immediate.openEditMetadataModal();
    Object.assign(immediate, { selectedGame: { ...first, title: 'First (refreshed)' } });
    await pendingSame;

    expect(immediate.isEditMetadataModalOpen).toBe(true);
  });

  it('adopts a copy saved on the game page as the open game, ignoring other games', () => {
    const open = createGame({ igdbGameId: '15', platformIgdbId: 38, notes: 'kept' });
    const saved = { ...open, copies: [{ locationId: 'psp', addedAt: 'now' }] };
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    const loadSimilarLibraryGamesForDetail = vi.fn();
    const resolveManualForGame = vi.fn();
    Object.assign(page, {
      selectedGame: open,
      isNoteDirty: false,
      loadSimilarLibraryGamesForDetail,
      resolveManualForGame,
      changeDetectorRef: { markForCheck: vi.fn() },
    });

    page.onSelectedGameCopiesChange(saved);

    // The detail payload is rebuilt from selectedGame, so it must carry the saved copies.
    expect(page.selectedGame).toBe(saved);
    expect(loadSimilarLibraryGamesForDetail).not.toHaveBeenCalled();
    expect(resolveManualForGame).not.toHaveBeenCalled();

    page.onSelectedGameCopiesChange(createGame({ igdbGameId: '16', platformIgdbId: 38 }));
    expect(page.selectedGame).toBe(saved);
  });

  it('loads every row for the Platforms section on a detail-only list', () => {
    const rows$ = new BehaviorSubject<GameEntry[]>([
      createGame({ igdbGameId: '7', platformIgdbId: 48, listType: 'collection' }),
      createGame({ igdbGameId: '7', platformIgdbId: 6, listType: 'collection' }),
    ]);
    const watchList = vi.fn(() => rows$.asObservable());
    const emitter = { emit: vi.fn() };
    const settings = { primaryPlatforms: {}, ungroupedGameIds: [] };
    const createPage = (detailOnly: boolean) => {
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      Object.assign(page, {
        detailOnly,
        listType: 'collection',
        listType$: new BehaviorSubject<'collection' | 'wishlist' | null>(null),
        filters$: new BehaviorSubject<GameListFilters>(DEFAULT_GAME_LIST_FILTERS),
        searchQuery$: new BehaviorSubject(''),
        groupBy$: new BehaviorSubject('none'),
        latestListGames: [],
        detailOnlyListSubscription: null,
        detailPlatformGroupCache: null,
        platformOptionsChange: emitter,
        collectionOptionsChange: emitter,
        gameTypeOptionsChange: emitter,
        genreOptionsChange: emitter,
        tagOptionsChange: emitter,
        changeDetectorRef: { markForCheck: vi.fn() },
        gameRowReleaseDateDisplayService: { getPreference: () => 'full' },
        gameShelfService: { watchList },
        timePreferenceService: { timePreference$: of(15) },
        copySettingsService: { manualOnlyPlatformIds$: of([]) },
        platformGroupSettingsService: { settings$: of(settings), getSettings: () => settings },
        notesAutosaveTimeoutId: null,
        cancelGameDetailFabEntrance: vi.fn(),
      });
      page.ngOnChanges({
        listType: { currentValue: 'collection', previousValue: undefined, firstChange: true },
      } as never);
      return page;
    };

    // A regular list loads rows when its template subscribes to games$, not here.
    createPage(false);
    expect(rows$.observed).toBe(false);

    const page = createPage(true);
    const shown = rows$.value[0];
    expect(page.getDetailPlatformGroup(shown)?.rows).toHaveLength(2);

    rows$.next([rows$.value[0]]);
    expect(page.getDetailPlatformGroup(shown)).toBeNull();

    page.ngOnDestroy();
    expect(rows$.observed).toBe(false);
    rows$.next([...rows$.value, createGame({ igdbGameId: '7', platformIgdbId: 6 })]);
    expect(page.getDetailPlatformGroup(shown)).toBeNull();
  });

  it('emits copy location options for the whole Collection when they change', () => {
    const withCopy = (igdbGameId: string, locationId: string): GameEntry => ({
      ...createGame({ igdbGameId, listType: 'collection' }),
      copies: [{ locationId, addedAt: '2026-01-01T00:00:00.000Z' }],
    });
    const rows$ = new BehaviorSubject<GameEntry[]>([
      withCopy('1', 'psp'),
      withCopy('2', 'ps-vita'),
    ]);
    const filters$ = new BehaviorSubject<GameListFilters>(DEFAULT_GAME_LIST_FILTERS);
    const copyLocationOptionsChange = { emit: vi.fn() };
    const emitter = { emit: vi.fn() };
    const settings = { primaryPlatforms: {}, ungroupedGameIds: [] };
    const page = Object.create(GameListComponent.prototype) as GameListComponent;
    Object.assign(page, {
      listType: 'collection',
      listType$: new BehaviorSubject<'collection' | 'wishlist' | null>(null),
      filters$,
      searchQuery$: new BehaviorSubject(''),
      groupBy$: new BehaviorSubject('none'),
      filteringEngine: new GameListFilteringEngine('__none__'),
      selectionModeActive: false,
      selectedGameKeys: new Set<string>(),
      displayedGames: [],
      expandedSectionKeys: [],
      platformOptionsChange: emitter,
      collectionOptionsChange: emitter,
      gameTypeOptionsChange: emitter,
      genreOptionsChange: emitter,
      tagOptionsChange: emitter,
      copyLocationOptionsChange,
      displayedGamesChange: emitter,
      selectionStateChange: emitter,
      changeDetectorRef: { markForCheck: vi.fn() },
      gameRowReleaseDateDisplayService: { getPreference: () => 'full' },
      gameShelfService: { watchList: () => rows$.asObservable() },
      timePreferenceService: { timePreference$: of(15) },
      copySettingsService: {
        manualOnlyPlatformIds$: of([]),
        getManualOnlyPlatformIds: () => [],
      },
      platformGroupSettingsService: { settings$: of(settings), getSettings: () => settings },
      pricePreferenceService: { pricePreference$: of(10), getPricePreference: () => 10 },
      platformOrderService: { getDefaultOrder: () => [] },
      platformCustomizationService: { getDisplayNames: () => ({}) },
    });
    page.ngOnChanges({
      listType: { currentValue: 'collection', previousValue: undefined, firstChange: true },
    } as never);

    const subscription = page.games$.subscribe();
    expect(copyLocationOptionsChange.emit).toHaveBeenCalledTimes(1);
    expect(copyLocationOptionsChange.emit).toHaveBeenLastCalledWith(['ps-vita', 'psp']);

    // Filtering the list down doesn't narrow the options.
    filters$.next({ ...DEFAULT_GAME_LIST_FILTERS, copyLocations: ['psp'] });
    expect(copyLocationOptionsChange.emit).toHaveBeenCalledTimes(1);

    rows$.next([withCopy('1', 'psp')]);
    expect(copyLocationOptionsChange.emit).toHaveBeenCalledTimes(2);
    expect(copyLocationOptionsChange.emit).toHaveBeenLastCalledWith(['psp']);

    subscription.unsubscribe();
  });

  describe('releasing soon day rollover', () => {
    function createListPipeline(
      sortField: GameListFilters['sortField'],
      filterOverrides: Partial<GameListFilters> = {}
    ): GameListComponent {
      const emitter = { emit: vi.fn() };
      const page = Object.create(GameListComponent.prototype) as GameListComponent;
      Object.assign(page, {
        listType: 'wishlist',
        listType$: new BehaviorSubject<'collection' | 'wishlist' | null>(null),
        filters$: new BehaviorSubject<GameListFilters>({
          ...DEFAULT_GAME_LIST_FILTERS,
          sortField,
          ...filterOverrides,
        }),
        searchQuery$: new BehaviorSubject(''),
        groupBy$: new BehaviorSubject('none'),
        filteringEngine: new GameListFilteringEngine('__none__'),
        selectionModeActive: false,
        selectedGameKeys: new Set<string>(),
        displayedGames: [],
        expandedSectionKeys: [],
        platformOptionsChange: emitter,
        collectionOptionsChange: emitter,
        gameTypeOptionsChange: emitter,
        genreOptionsChange: emitter,
        tagOptionsChange: emitter,
        displayedGamesChange: emitter,
        selectionStateChange: emitter,
        changeDetectorRef: { markForCheck: vi.fn() },
        gameRowReleaseDateDisplayService: { getPreference: () => 'full' },
        gameShelfService: {
          watchList: () =>
            of([
              createGame({
                igdbGameId: '1',
                title: 'June',
                listType: 'wishlist',
                releaseDate: '2026-06-15',
              }),
              createGame({
                igdbGameId: '2',
                title: 'July',
                listType: 'wishlist',
                releaseDate: '2026-07-20',
              }),
            ]),
        },
        timePreferenceService: { timePreference$: of(15) },
        copySettingsService: {
          manualOnlyPlatformIds$: of([]),
          getManualOnlyPlatformIds: () => [],
        },
        platformGroupSettingsService: {
          settings$: of({ primaryPlatforms: {}, ungroupedGameIds: [] }),
          getSettings: () => ({ primaryPlatforms: {}, ungroupedGameIds: [] }),
        },
        pricePreferenceService: { pricePreference$: of(10), getPricePreference: () => 10 },
        platformOrderService: { getDefaultOrder: () => [] },
        platformCustomizationService: { getDisplayNames: () => ({}) },
      });
      page.ngOnChanges({
        listType: { currentValue: 'wishlist', previousValue: undefined, firstChange: true },
      } as never);

      return page;
    }

    it('re-sorts an idle releasing soon list when the UTC day changes', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-06-15T23:59:00.000Z'));

      try {
        const emissions: string[][] = [];
        const subscription = createListPipeline('releasingSoon').games$.subscribe((games) => {
          emissions.push(games.map((game) => game.title));
        });

        expect(emissions).toEqual([['June', 'July']]);

        vi.advanceTimersByTime(60 * 1000);
        expect(emissions).toEqual([
          ['June', 'July'],
          ['July', 'June'],
        ]);

        subscription.unsubscribe();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('re-filters an idle released list when the local day changes', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 5, 14, 23, 59));

      try {
        const emissions: string[][] = [];
        const subscription = createListPipeline('title', {
          releaseStatus: 'released',
        }).games$.subscribe((games) => {
          emissions.push(games.map((game) => game.title));
        });

        expect(emissions).toEqual([[]]);

        vi.advanceTimersByTime(60 * 1000);
        expect(emissions).toEqual([[], ['June']]);

        subscription.unsubscribe();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not schedule a day rollover timer for other sorts', () => {
      vi.useFakeTimers();

      try {
        const subscription = createListPipeline('title').games$.subscribe();

        expect(vi.getTimerCount()).toBe(0);
        subscription.unsubscribe();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
