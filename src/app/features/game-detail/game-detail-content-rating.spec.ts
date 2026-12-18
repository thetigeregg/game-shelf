import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';

const swiperConstructorMock = vi.hoisted(() => vi.fn());

vi.mock('ionicons', () => ({
  addIcons: vi.fn(),
}));

vi.mock('@ionic/angular', () => ({
  IonGrid: {},
  IonRow: {},
  IonCol: {},
  IonList: {},
  IonItem: {},
  IonLabel: {},
  IonBadge: {},
  IonButton: {},
  IonButtons: {},
  IonSelect: {},
  IonSelectOption: {},
  IonIcon: {},
  IonToolbar: {},
  IonDatetime: {},
  IonModal: {},
}));

vi.mock('ionicons/icons', () => ({
  add: {},
  ban: {},
  calendarOutline: {},
  chevronDown: {},
  arrowUp: {},
  arrowDown: {},
  remove: {},
  star: {},
  starHalf: {},
  starOutline: {},
}));

// The Series section brings its own data services; these specs cover the rest of game detail.
vi.mock('../../series/game-series-section.component', () => ({
  GameSeriesSectionComponent: {},
}));
vi.mock('./game-copies-section.component', () => ({
  GameCopiesSectionComponent: {},
}));

vi.mock('swiper', () => ({
  default: function SwiperMock(this: unknown, ...args: unknown[]) {
    return swiperConstructorMock(...args) as SwiperInstanceMock;
  },
}));

vi.mock('swiper/modules', () => ({
  Pagination: {},
  Zoom: {},
}));

import { GameDetailContentComponent } from './game-detail-content.component';
import { PlatformCustomizationService } from '../../core/services/platform-customization.service';
import type { GameEntry } from '../../core/models/game.models';

type SwiperInstanceMock = {
  allowTouchMove: boolean;
  update: ReturnType<typeof vi.fn>;
  pagination: {
    render: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  destroy: ReturnType<typeof vi.fn>;
};

type DetailTextMeasurementState = {
  clientHeight: number;
  scrollHeight: number;
};

type ResizeObserverMockInstance = {
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  callback: ResizeObserverCallback;
};

function createSwiperInstance(): SwiperInstanceMock {
  return {
    allowTouchMove: false,
    update: vi.fn(),
    pagination: {
      render: vi.fn(),
      update: vi.fn(),
    },
    destroy: vi.fn(),
  };
}

function makeLibraryGame(overrides: Partial<GameEntry> = {}): GameEntry {
  return {
    igdbGameId: '123',
    title: 'Chrono Trigger',
    coverUrl: null,
    coverSource: 'none',
    platform: 'SNES',
    platformIgdbId: 130,
    releaseDate: null,
    releaseYear: 1995,
    listType: 'collection',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function createDetailTextMeasurementElement(
  expandedState: DetailTextMeasurementState,
  collapsedState: DetailTextMeasurementState,
  initiallyCollapsed = false
): HTMLElement {
  const collapsedClass = 'detail-long-text-collapsed';
  let isCollapsed = initiallyCollapsed;

  return {
    classList: {
      contains: (value: string) => value === collapsedClass && isCollapsed,
      add: (value: string) => {
        if (value === collapsedClass) {
          isCollapsed = true;
        }
      },
      remove: (value: string) => {
        if (value === collapsedClass) {
          isCollapsed = false;
        }
      },
    },
    get clientHeight() {
      return isCollapsed ? collapsedState.clientHeight : expandedState.clientHeight;
    },
    get scrollHeight() {
      return isCollapsed ? collapsedState.scrollHeight : expandedState.scrollHeight;
    },
  } as HTMLElement;
}

function attachDetailTextElements(
  component: GameDetailContentComponent,
  summaryElement: HTMLElement,
  storylineElement: HTMLElement
): void {
  (
    component as unknown as {
      summaryTextRef: { nativeElement: HTMLElement };
      storylineTextRef: { nativeElement: HTMLElement };
    }
  ).summaryTextRef = {
    nativeElement: summaryElement,
  };
  (
    component as unknown as {
      summaryTextRef: { nativeElement: HTMLElement };
      storylineTextRef: { nativeElement: HTMLElement };
    }
  ).storylineTextRef = {
    nativeElement: storylineElement,
  };
}

describe('GameDetailContentComponent rating display', () => {
  beforeEach(() => {
    swiperConstructorMock.mockReset();
    swiperConstructorMock.mockImplementation(() => createSwiperInstance());

    TestBed.configureTestingModule({
      providers: [
        {
          provide: PlatformCustomizationService,
          useValue: {
            getDisplayNameWithoutAlias: vi.fn((name: string) => name),
            getDisplayNameWithAliasSource: vi.fn((name: string) => name),
          },
        },
      ],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function createComponent(): GameDetailContentComponent {
    return TestBed.runInInjectionContext(() => new GameDetailContentComponent());
  }

  function attachSwiperContainer(component: GameDetailContentComponent): void {
    (
      component as unknown as { swiperContainerRef: { nativeElement: HTMLElement } }
    ).swiperContainerRef = {
      nativeElement: document.createElement('div'),
    };
  }

  function getCreatedSwiper(): SwiperInstanceMock {
    return swiperConstructorMock.mock.results[0]?.value as SwiperInstanceMock;
  }

  function updateGame(
    component: GameDetailContentComponent,
    currentValue: GameEntry,
    previousValue?: GameEntry,
    firstChange = false
  ): void {
    component.game = currentValue;
    component.ngOnChanges({
      game: new SimpleChange(previousValue, currentValue, firstChange),
    });
  }

  it('shows rating label without trailing zeros and full stars when rated', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ rating: 3 });

    expect(component.ratingLabel).toBe('3');
    expect(component.ratingStars).toEqual(['star', 'star', 'star', 'star-outline', 'star-outline']);
  });

  it('shows a half star for half-step ratings', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ rating: 4.5 });

    expect(component.ratingStars).toEqual(['star', 'star', 'star', 'star', 'star-half']);
  });

  it('shows a borrowed rating until the platform has its own', () => {
    const component = createComponent();
    component.context = 'library';
    component.borrowedRating = 4;
    component.borrowedRatingPlatform = 'Switch';
    component.game = makeLibraryGame({ status: 'wantToPlay', rating: null });
    expect(component.ratingLabel).toBe('4');
    expect(component.isRatingBorrowed).toBe(true);
    expect(component.showRating).toBe(true);

    component.game = makeLibraryGame({ status: 'completed', rating: 2 });
    expect(component.ratingLabel).toBe('2');
    expect(component.isRatingBorrowed).toBe(false);

    component.borrowedRating = null;
    component.game = makeLibraryGame({ status: 'wantToPlay', rating: null });
    expect(component.showRating).toBe(false);

    // Rated, then set to Replay: hidden on its own, but shown while another platform uses it.
    component.game = makeLibraryGame({ status: 'replay', rating: 4 });
    expect(component.showRating).toBe(false);
    component.isRatingShared = true;
    expect(component.showRating).toBe(true);
  });

  it('shows none and empty stars when no rating is present', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ rating: null });

    expect(component.ratingLabel).toBe('None');
    expect(component.ratingStars).toEqual(Array(5).fill('star-outline'));
  });

  describe('status picker', () => {
    const statusOptions = [
      { value: 'playing' as const, label: 'Playing' },
      { value: 'completed' as const, label: 'Completed' },
    ];

    it('labels the current status from the options, or none', () => {
      const component = createComponent();
      component.context = 'library';
      component.statusOptions = statusOptions;
      component.game = makeLibraryGame({ status: 'playing' });

      expect(component.statusLabel).toBe('Playing');
      expect(component.statusSelectValue).toBe('playing');

      component.game = makeLibraryGame({ status: null });
      expect(component.statusLabel).toBeNull();
      expect(component.statusSelectValue).toBe(component.noStatusValue);
    });

    it('emits the picked status', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ status: null });
      const statusSpy = vi.spyOn(component.statusChange, 'emit');

      component.onStatusSelectChange('completed');

      expect(statusSpy).toHaveBeenCalledWith('completed');
    });

    it('clears the status when none is picked, only if one is set', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ status: 'playing' });
      const clearSpy = vi.spyOn(component.clearStatus, 'emit');
      const statusSpy = vi.spyOn(component.statusChange, 'emit');

      component.onStatusSelectChange(component.noStatusValue);
      expect(clearSpy).toHaveBeenCalledOnce();

      component.game = makeLibraryGame({ status: null });
      component.onStatusSelectChange(component.noStatusValue);
      expect(clearSpy).toHaveBeenCalledOnce();
      expect(statusSpy).not.toHaveBeenCalled();
    });

    it('opens the hidden status select reset to the current status', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ status: 'playing' });
      // A failed update left the select holding the rejected pick.
      const select = { value: 'completed', open: vi.fn(() => Promise.resolve()) };
      (
        component as unknown as { statusSelectRef: { nativeElement: typeof select } }
      ).statusSelectRef = { nativeElement: select };

      component.openStatusPicker();

      expect(select.value).toBe('playing');
      expect(select.open).toHaveBeenCalledOnce();
    });
  });

  describe('priority picker', () => {
    it('shows for library games the priority applies to', () => {
      const component = createComponent();
      component.context = 'library';

      component.game = makeLibraryGame({ listType: 'collection', status: null });
      expect(component.showPriority).toBe(true);

      component.game = makeLibraryGame({ listType: 'collection', status: 'completed' });
      expect(component.showPriority).toBe(false);

      component.game = makeLibraryGame({ listType: 'collection', status: 'dropped' });
      expect(component.showPriority).toBe(false);

      component.game = makeLibraryGame({ listType: 'wishlist', status: null });
      expect(component.showPriority).toBe(true);

      component.context = 'explore';
      expect(component.showPriority).toBe(false);
    });

    it('shows the rating only for completed and dropped games, in place of the priority', () => {
      const component = createComponent();
      component.context = 'library';

      for (const listType of ['collection', 'wishlist'] as const) {
        for (const status of [null, 'playing', 'wantToPlay', 'paused', 'replay'] as const) {
          component.game = makeLibraryGame({ listType, status, rating: 4 });
          expect([component.showRating, component.showPriority]).toEqual([false, true]);
        }

        for (const status of ['completed', 'dropped'] as const) {
          component.game = makeLibraryGame({ listType, status });
          expect([component.showRating, component.showPriority]).toEqual([true, false]);
        }
      }

      component.context = 'explore';
      expect(component.showRating).toBe(false);
    });

    it('selects the current priority, or none', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ priority: 'medium' });

      expect(component.selectedPriority?.label).toBe('Medium');
      expect(component.prioritySelectValue).toBe('medium');

      component.game = makeLibraryGame({ priority: null });
      expect(component.selectedPriority).toBeNull();
      expect(component.prioritySelectValue).toBe(component.noPriorityValue);
    });

    it('emits picks and clears, but not the value it already has', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ priority: 'low' });
      const emit = vi.spyOn(component.priorityChange, 'emit');

      component.onPrioritySelectChange('low');
      expect(emit).not.toHaveBeenCalled();

      component.onPrioritySelectChange('high');
      component.onPrioritySelectChange(component.noPriorityValue);
      expect(emit.mock.calls).toEqual([['high'], [null]]);
    });

    it('opens the hidden select reset to the current priority', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({ priority: 'high' });

      // Nothing rendered yet.
      component.openPriorityPicker();

      const select = { value: 'low', open: vi.fn(() => Promise.resolve()) };
      (
        component as unknown as { prioritySelectRef: { nativeElement: typeof select } }
      ).prioritySelectRef = { nativeElement: select };
      component.openPriorityPicker();

      expect(select.value).toBe('high');
      expect(select.open).toHaveBeenCalledOnce();
    });
  });

  it('joins platform and release date under the title, leaving out an unknown date', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ releaseDate: '1995-03-11T12:00:00.000Z' });

    expect(component.headerMetaLabel).toBe(
      `SNES · ${new Date('1995-03-11T12:00:00.000Z').toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })}`
    );

    component.game = makeLibraryGame({ releaseDate: null });
    expect(component.headerMetaLabel).toBe('SNES');
  });

  it('lists genres trimmed, de-duplicated and without blanks', () => {
    const component = createComponent();
    component.game = makeLibraryGame({ genres: [' RPG ', 'RPG', '', 'Adventure'] });

    expect(component.genreItems).toEqual(['RPG', 'Adventure']);
  });

  describe('HLTB breakdown', () => {
    it('splits the bar into the time each tier adds, scaled to the longest', () => {
      const component = createComponent();
      component.game = makeLibraryGame({
        hltbMainHours: 20,
        hltbMainExtraHours: 30,
        hltbCompletionistHours: 40,
      });

      expect(component.hltbMainLabel).toBe('20h');
      expect(component.hltbBreakdown).toEqual([
        { key: 'main', label: 'Main', valueLabel: '20h', widthPercent: 50 },
        { key: 'extra', label: '+ Extras', valueLabel: '30h', widthPercent: 25 },
        { key: 'completionist', label: '100%', valueLabel: '40h', widthPercent: 25 },
      ]);
    });

    it('skips unknown times and orders out-of-order times so every segment shows', () => {
      const component = createComponent();
      component.game = makeLibraryGame({
        hltbMainHours: null,
        hltbMainExtraHours: 30,
        hltbCompletionistHours: 24,
      });

      expect(component.hltbMainLabel).toBeNull();
      expect(component.hltbBreakdown).toEqual([
        { key: 'completionist', label: '100%', valueLabel: '24h', widthPercent: 80 },
        { key: 'extra', label: '+ Extras', valueLabel: '30h', widthPercent: 20 },
      ]);
    });

    it('is empty when no time is known', () => {
      const component = createComponent();
      component.game = makeLibraryGame({ hltbMainHours: 0, hltbCompletionistHours: null });

      expect(component.hltbBreakdown).toEqual([]);
    });
  });

  describe('review score badge', () => {
    it('shows a Metacritic score out of 100 with its colour band', () => {
      const component = createComponent();
      component.game = makeLibraryGame({ reviewScore: 87, reviewSource: 'metacritic' });

      expect(component.reviewScoreValueLabel).toBe('87');
      expect(component.reviewScoreLabel).toBe('87/100');
      expect(component.reviewScoreBand).toBe('mc-good');

      component.game = makeLibraryGame({ reviewScore: 62, reviewSource: 'metacritic' });
      expect(component.reviewScoreBand).toBe('mc-okay');

      component.game = makeLibraryGame({ reviewScore: 41, reviewSource: 'metacritic' });
      expect(component.reviewScoreBand).toBe('mc-bad');
    });

    it('shows a MobyGames score out of 10 and bands it on the same scale', () => {
      const component = createComponent();
      component.game = makeLibraryGame({ reviewScore: 82, reviewSource: 'mobygames' });

      expect(component.reviewScoreValueLabel).toBe('8.2');
      expect(component.reviewScoreLabel).toBe('8.2/10');
      expect(component.reviewScoreBand).toBe('mc-good');
    });

    it('has no badge value when the score is unknown', () => {
      const component = createComponent();
      component.game = makeLibraryGame({ reviewScore: null });

      expect(component.reviewScoreValueLabel).toBeNull();
      expect(component.reviewScoreLabel).toBe('Unknown');
      expect(component.reviewScoreBand).toBeNull();
    });
  });

  it('shows the summary card in library context, and in explore only with a price', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ listType: 'collection' });
    expect(component.showAtAGlanceCard).toBe(true);

    component.context = 'explore';
    expect(component.showAtAGlanceCard).toBe(false);

    component.showPriceForNonWishlist = true;
    component.game = {
      ...makeLibraryGame(),
      listType: undefined,
      priceAmount: 9.99,
    } as unknown as GameEntry;
    expect(component.showAtAGlanceCard).toBe(true);
  });

  it('names the game type for the facts card, except for main games', () => {
    const component = createComponent();
    component.game = makeLibraryGame({ gameType: 'remake' });
    expect(component.gameTypeLabel).toBe('Remake');

    component.game = makeLibraryGame({ gameType: 'dlc_addon' });
    expect(component.gameTypeLabel).toBe('DLC Add-on');

    component.game = makeLibraryGame({ gameType: 'main_game' });
    expect(component.gameTypeLabel).toBeNull();

    component.game = makeLibraryGame({ gameType: null });
    expect(component.gameTypeLabel).toBeNull();
  });

  it('keeps half-step precision while trimming whole-number decimals', () => {
    const component = createComponent();

    expect(component.formatRatingValue(4)).toBe('4');
    expect(component.formatRatingValue(4.5)).toBe('4.5');
  });

  it('shows current price row for wishlist and hides for collection', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({ listType: 'wishlist' });
    expect(component.showCurrentPriceLine).toBe(true);

    component.game = makeLibraryGame({ listType: 'collection' });
    expect(component.showCurrentPriceLine).toBe(false);
  });

  it('shows current price row for discovery detail when explicitly enabled and data exists', () => {
    const component = createComponent();
    component.context = 'explore';
    component.showPriceForNonWishlist = true;
    component.game = {
      ...makeLibraryGame({ listType: 'collection' }),
      listType: undefined,
      priceAmount: 49.9,
      priceCurrency: 'CHF',
    } as unknown as GameEntry;

    expect(component.showCurrentPriceLine).toBe(true);
    expect(component.currentPriceLabel).toContain('49.90');
  });

  it('formats current price and discount metadata', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      listType: 'wishlist',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
      priceDiscountPercent: 50,
      priceRegularAmount: 39.99,
    });

    expect(component.currentPriceLabel).toContain('19.99');
    expect(component.priceDiscountLabel).toBe('-50%');
    expect(component.priceRegularLabel).toContain('39.99');
  });

  it('hides discount and normal price when regular equals current', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      listType: 'wishlist',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
      priceRegularAmount: 19.99,
    });

    expect(component.priceDiscountLabel).toBeNull();
    expect(component.priceRegularLabel).toBeNull();
  });

  describe('updated dates', () => {
    const shortDate = (iso: string): string =>
      new Date(iso).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });

    it('notes when the price, HLTB times and review score were read', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({
        listType: 'wishlist',
        priceAmount: 19.99,
        priceCurrency: 'CHF',
        priceFetchedAt: '2026-11-21T12:00:00.000Z',
        hltbMainHours: 12,
        hltbFetchedAt: '2026-11-03T12:00:00.000Z',
        reviewScore: 87,
        reviewSource: 'metacritic',
        reviewFetchedAt: '2026-10-30T12:00:00.000Z',
      });

      expect(component.dataFreshnessLabel).toBe(
        `Updated: price ${shortDate('2026-11-21T12:00:00.000Z')} · ` +
          `HLTB ${shortDate('2026-11-03T12:00:00.000Z')} · ` +
          `score ${shortDate('2026-10-30T12:00:00.000Z')}`
      );
    });

    it('leaves out values that are missing or have no known date', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({
        listType: 'wishlist',
        priceAmount: null,
        priceFetchedAt: '2026-11-21T12:00:00.000Z',
        hltbMainHours: null,
        hltbMainExtraHours: null,
        hltbCompletionistHours: null,
        hltbFetchedAt: '2026-11-03T12:00:00.000Z',
        reviewScore: 87,
        reviewFetchedAt: null,
      });

      expect(component.dataFreshnessLabel).toBeNull();
    });

    it('leaves out a stored date that is unparseable', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({
        listType: 'wishlist',
        hltbCompletionistHours: 30,
        hltbFetchedAt: 'not a date',
      });

      expect(component.dataFreshnessLabel).toBeNull();
    });

    it('leaves out the price date when the price is not shown', () => {
      const component = createComponent();
      component.context = 'library';
      component.game = makeLibraryGame({
        listType: 'collection',
        priceAmount: 19.99,
        priceFetchedAt: '2026-11-21T12:00:00.000Z',
      });

      expect(component.dataFreshnessLabel).toBeNull();
    });

    it('leaves out HLTB and score dates outside library context', () => {
      const component = createComponent();
      component.context = 'explore';
      component.game = makeLibraryGame({
        listType: 'collection',
        hltbMainHours: 12,
        hltbFetchedAt: '2026-11-03T12:00:00.000Z',
        reviewScore: 87,
        reviewFetchedAt: '2026-10-30T12:00:00.000Z',
      });

      expect(component.dataFreshnessLabel).toBeNull();
    });
  });

  describe('tapping summary or storyline text', () => {
    function makeExpandable(component: GameDetailContentComponent): void {
      component.context = 'library';
      component.game = makeLibraryGame({ summary: 'Long summary' });
      component.detailTextExpandable = { summary: true, storyline: false };
    }

    it('toggles the text', () => {
      const component = createComponent();
      makeExpandable(component);
      vi.spyOn(window, 'getSelection').mockReturnValue({
        toString: () => '',
      } as Selection);

      component.onDetailTextClick('summary');

      expect(component.isDetailTextExpanded('summary')).toBe(true);
    });

    it('leaves the text alone while the user is selecting some of it', () => {
      const component = createComponent();
      makeExpandable(component);
      vi.spyOn(window, 'getSelection').mockReturnValue({
        toString: () => 'a sentence',
      } as Selection);

      component.onDetailTextClick('summary');

      expect(component.isDetailTextExpanded('summary')).toBe(false);
    });
  });

  describe('title fitting', () => {
    const LINE_HEIGHT = 1.15;
    const CHAR_WIDTH = 0.55;

    // A title element whose height follows a simple text-layout model: characters of
    // CHAR_WIDTH ems wrap at the element's width into lines of LINE_HEIGHT ems.
    function createTitleElement(text: string, width: number) {
      const element = document.createElement('h1');
      element.textContent = text;
      const state = { width };
      Object.defineProperty(element, 'clientWidth', { get: () => state.width });
      Object.defineProperty(element, 'scrollHeight', {
        get: () => {
          const fontSize = Number.parseFloat(element.style.fontSize) || 28;
          const lines = Math.ceil((text.length * CHAR_WIDTH * fontSize) / state.width);
          return Math.ceil(lines * fontSize * LINE_HEIGHT);
        },
      });
      return { element, state };
    }

    function fit(component: GameDetailContentComponent, element: HTMLElement): void {
      (component as unknown as { titleTextRef: { nativeElement: HTMLElement } }).titleTextRef = {
        nativeElement: element,
      };
      (component as unknown as { fitTitleToMaxHeight: () => void }).fitTitleToMaxHeight();
    }

    function heightAt(text: string, width: number, fontSize: number): number {
      const lines = Math.ceil((text.length * CHAR_WIDTH * fontSize) / width);
      return Math.ceil(lines * fontSize * LINE_HEIGHT);
    }

    const rootFont = { size: '16px' };

    beforeEach(() => {
      rootFont.size = '16px';
      vi.spyOn(window, 'getComputedStyle').mockImplementation(
        (element: Element) =>
          ({
            fontSize: element === document.documentElement ? rootFont.size : '28px',
          }) as CSSStyleDeclaration
      );
    });

    it('keeps the stylesheet size when the title fits in 40px', () => {
      const component = createComponent();
      const { element } = createTitleElement('Celeste', 350);

      fit(component, element);

      expect(element.style.fontSize).toBe('');
      expect(element.classList.contains('detail-game-name-clamped')).toBe(false);
    });

    it('uses the largest half-pixel size that keeps a long title within 40px', () => {
      const component = createComponent();
      const title = 'Atelier Escha & Logy: Alchemists of the Dusk Sky';
      const { element } = createTitleElement(title, 350);

      fit(component, element);

      const fontSize = Number.parseFloat(element.style.fontSize);
      expect(fontSize).toBeLessThan(28);
      expect(heightAt(title, 350, fontSize)).toBeLessThanOrEqual(40);
      expect(heightAt(title, 350, fontSize + 0.5)).toBeGreaterThan(40);
      expect(element.classList.contains('detail-game-name-clamped')).toBe(false);
    });

    it('clamps to two lines at 12px when even the smallest size is too tall', () => {
      const component = createComponent();
      const { element } = createTitleElement('A'.repeat(400), 350);

      fit(component, element);

      expect(element.style.fontSize).toBe('12px');
      expect(element.classList.contains('detail-game-name-clamped')).toBe(true);
    });

    it('refits only when the width or the title changes', () => {
      const component = createComponent();
      const title = 'Atelier Escha & Logy: Alchemists of the Dusk Sky';
      const { element, state } = createTitleElement(title, 350);

      fit(component, element);
      const fittedSize = element.style.fontSize;
      // A size that still fits, so only a changed width or title would refit.
      element.style.fontSize = '10px';

      fit(component, element);
      expect(element.style.fontSize).toBe('10px');

      state.width = 700;
      fit(component, element);
      expect(element.style.fontSize).not.toBe('10px');
      expect(element.style.fontSize).not.toBe(fittedSize);
    });

    it('refits when the root font size changes at the same width', () => {
      const component = createComponent();
      const { element } = createTitleElement(
        'Atelier Escha & Logy: Alchemists of the Dusk Sky',
        350
      );

      fit(component, element);
      element.style.fontSize = '99px';

      rootFont.size = '20px';
      fit(component, element);

      expect(element.style.fontSize).not.toBe('99px');
    });

    it('refits when the title has outgrown 40px at the same width and text', () => {
      const component = createComponent();
      const { element } = createTitleElement(
        'Atelier Escha & Logy: Alchemists of the Dusk Sky',
        350
      );

      fit(component, element);
      const fittedSize = element.style.fontSize;
      element.style.fontSize = '';

      fit(component, element);

      expect(element.style.fontSize).toBe(fittedSize);
    });

    it('waits for layout when the title has no width yet', () => {
      const component = createComponent();
      const { element } = createTitleElement('A'.repeat(400), 0);

      fit(component, element);

      expect(element.style.fontSize).toBe('');
    });
  });

  it('shows free label for free games', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      listType: 'wishlist',
      priceIsFree: true,
      priceAmount: 0,
    });

    expect(component.currentPriceLabel).toBe('Free');
  });

  it('derives detail text toggle availability from summary and storyline length before render', () => {
    const component = createComponent();
    component.context = 'library';

    updateGame(
      component,
      makeLibraryGame({
        summary: 'x'.repeat(261),
        storyline: 'short storyline',
      }),
      undefined,
      true
    );

    expect(component.canToggleDetailText('summary')).toBe(true);
    expect(component.canToggleDetailText('storyline')).toBe(false);
  });

  it('toggles summary and storyline expansion independently when expandable', () => {
    const component = createComponent();
    component.detailTextExpandable.summary = true;
    component.detailTextExpandable.storyline = true;

    expect(component.isDetailTextExpanded('summary')).toBe(false);
    expect(component.isDetailTextExpanded('storyline')).toBe(false);

    component.toggleDetailText('summary');
    expect(component.isDetailTextExpanded('summary')).toBe(true);
    expect(component.isDetailTextExpanded('storyline')).toBe(false);

    component.toggleDetailText('storyline');
    expect(component.isDetailTextExpanded('summary')).toBe(true);
    expect(component.isDetailTextExpanded('storyline')).toBe(true);

    component.toggleDetailText('summary');
    expect(component.isDetailTextExpanded('summary')).toBe(false);
    expect(component.isDetailTextExpanded('storyline')).toBe(true);
  });

  it('does not toggle summary or storyline when the field is not expandable', () => {
    const component = createComponent();

    component.toggleDetailText('summary');
    component.toggleDetailText('storyline');

    expect(component.isDetailTextExpanded('summary')).toBe(false);
    expect(component.isDetailTextExpanded('storyline')).toBe(false);
  });

  it('clears an existing detail text toggle when overflow measurement reports no clipping', () => {
    const component = createComponent();
    component.detailTextExpandable.summary = true;
    component.detailTextExpandable.storyline = true;
    (
      component as unknown as {
        summaryTextRef: { nativeElement: HTMLElement };
        storylineTextRef: { nativeElement: HTMLElement };
        refreshDetailTextExpandableState: () => void;
      }
    ).summaryTextRef = {
      nativeElement: {
        classList: {
          contains: () => true,
          add: vi.fn(),
          remove: vi.fn(),
        },
        clientHeight: 100,
        scrollHeight: 100,
      } as unknown as HTMLElement,
    };
    (
      component as unknown as {
        summaryTextRef: { nativeElement: HTMLElement };
        storylineTextRef: { nativeElement: HTMLElement };
        refreshDetailTextExpandableState: () => void;
      }
    ).storylineTextRef = {
      nativeElement: {
        classList: {
          contains: () => true,
          add: vi.fn(),
          remove: vi.fn(),
        },
        clientHeight: 120,
        scrollHeight: 120,
      } as unknown as HTMLElement,
    };

    (
      component as unknown as {
        refreshDetailTextExpandableState: () => void;
      }
    ).refreshDetailTextExpandableState();

    expect(component.canToggleDetailText('summary')).toBe(false);
    expect(component.canToggleDetailText('storyline')).toBe(false);
  });

  it('measures overflow in collapsed mode so expanded text remains expandable', () => {
    const component = createComponent();
    component.detailTextExpandable.summary = true;
    component.detailTextExpanded.summary = true;
    (
      component as unknown as {
        summaryTextRef: { nativeElement: HTMLElement };
        refreshDetailTextExpandableState: () => void;
      }
    ).summaryTextRef = {
      nativeElement: createDetailTextMeasurementElement(
        {
          clientHeight: 180,
          scrollHeight: 180,
        },
        {
          clientHeight: 90,
          scrollHeight: 150,
        }
      ),
    };

    (
      component as unknown as {
        refreshDetailTextExpandableState: () => void;
      }
    ).refreshDetailTextExpandableState();

    expect(component.canToggleDetailText('summary')).toBe(true);
    expect(component.isDetailTextExpanded('summary')).toBe(true);
  });

  it('resets expanded detail text when the selected game changes', () => {
    const component = createComponent();
    component.context = 'library';

    const previousGame = makeLibraryGame({
      summary: 'x'.repeat(261),
      storyline: 'y'.repeat(261),
    });

    updateGame(component, previousGame, undefined, true);

    component.toggleDetailText('summary');
    component.toggleDetailText('storyline');

    updateGame(
      component,
      makeLibraryGame({
        igdbGameId: '456',
        title: 'Secret of Mana',
        summary: 'a'.repeat(261),
        storyline: 'b'.repeat(261),
      }),
      previousGame
    );

    expect(component.isDetailTextExpanded('summary')).toBe(false);
    expect(component.isDetailTextExpanded('storyline')).toBe(false);
  });

  it('preserves expanded detail text when the same game is refreshed with a new object', () => {
    const component = createComponent();
    component.context = 'library';

    const previousGame = makeLibraryGame({
      summary: 'x'.repeat(261),
      storyline: 'y'.repeat(261),
    });

    updateGame(component, previousGame, undefined, true);

    component.toggleDetailText('summary');

    updateGame(
      component,
      makeLibraryGame({
        igdbGameId: previousGame.igdbGameId,
        platformIgdbId: previousGame.platformIgdbId,
        summary: 'updated '.repeat(40),
        storyline: 'y'.repeat(261),
      }),
      previousGame
    );

    expect(component.isDetailTextExpanded('summary')).toBe(true);
    expect(component.isDetailTextExpanded('storyline')).toBe(false);
  });

  it('falls back to default currency formatting when Intl throws for a currency code', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      listType: 'wishlist',
      priceAmount: 19.99,
      priceCurrency: 'CHF',
    });

    const RealNumberFormat = Intl.NumberFormat;
    const formatterSpy = vi
      .spyOn(Intl, 'NumberFormat')
      .mockImplementation((...args: ConstructorParameters<typeof Intl.NumberFormat>) => {
        const currency = args[1]?.currency;
        if (currency === 'CHF') {
          throw new RangeError('invalid currency');
        }

        return new RealNumberFormat(...args);
      });

    try {
      expect(component.currentPriceLabel).toContain('19.99');
    } finally {
      formatterSpy.mockRestore();
    }
  });

  it('initializes Swiper after view init and refreshes on game changes', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      coverUrl: 'https://img.example/cover.jpg',
    });
    attachSwiperContainer(component);

    const requestAnimationFrameSpy = vi.fn((callback: FrameRequestCallback): number => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrameSpy);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    expect(swiperConstructorMock).not.toHaveBeenCalled();
    component.ngAfterViewInit();

    expect(swiperConstructorMock).toHaveBeenCalledTimes(1);
    const swiper = getCreatedSwiper();
    expect(swiper.allowTouchMove).toBe(false);
    expect(swiper.update).toHaveBeenCalledTimes(1);
    expect(swiper.pagination.render).toHaveBeenCalledTimes(1);
    expect(swiper.pagination.update).toHaveBeenCalledTimes(1);

    component.game = makeLibraryGame({
      coverUrl: 'https://img.example/cover.jpg',
      screenshots: [
        {
          id: 2,
          imageId: 'shot-2',
          url: 'https://img.example/shot-2.jpg',
          width: 1280,
          height: 720,
        },
      ],
    });
    component.ngOnChanges({
      game: new SimpleChange(null, component.game, false),
    });

    expect(swiper.allowTouchMove).toBe(true);
    expect(swiper.update).toHaveBeenCalledTimes(2);
    expect(swiper.pagination.render).toHaveBeenCalledTimes(2);
    expect(swiper.pagination.update).toHaveBeenCalledTimes(2);
  });

  it('re-measures detail text overflow after resize observer notifications', () => {
    const component = createComponent();
    component.context = 'explore';

    const resizeObservers: ResizeObserverMockInstance[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserverMock {
        observe = vi.fn();
        disconnect = vi.fn();

        constructor(callback: ResizeObserverCallback) {
          resizeObservers.push({
            observe: this.observe,
            disconnect: this.disconnect,
            callback,
          });
        }
      }
    );

    const requestAnimationFrameSpy = vi.fn((callback: FrameRequestCallback): number => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrameSpy);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const summaryExpandedState = { clientHeight: 100, scrollHeight: 100 };
    const summaryCollapsedState = { clientHeight: 90, scrollHeight: 90 };
    const storylineExpandedState = { clientHeight: 80, scrollHeight: 80 };
    const storylineCollapsedState = { clientHeight: 80, scrollHeight: 80 };

    attachDetailTextElements(
      component,
      createDetailTextMeasurementElement(summaryExpandedState, summaryCollapsedState),
      createDetailTextMeasurementElement(storylineExpandedState, storylineCollapsedState)
    );

    updateGame(
      component,
      makeLibraryGame({
        summary:
          'A moderately long summary that needs layout measurement instead of length checks.',
        storyline: 'Short storyline',
      }),
      undefined,
      true
    );

    component.ngAfterViewInit();

    expect(component.canToggleDetailText('summary')).toBe(false);
    expect(resizeObservers).toHaveLength(1);

    summaryCollapsedState.scrollHeight = 160;
    resizeObservers[0]?.callback([], {} as ResizeObserver);

    expect(component.canToggleDetailText('summary')).toBe(true);
    expect(component.canToggleDetailText('storyline')).toBe(false);
    expect(requestAnimationFrameSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('builds media slides without separate backdrop metadata', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      coverUrl: 'https://img.example/cover.jpg',
      screenshots: [
        { id: 2, imageId: 'shot-2', url: 'https://img.example/shot-2.jpg' },
        { id: 3, imageId: 'shot-3', url: 'https://img.example/shot-3.jpg' },
      ],
    });

    expect(component.mediaSlides).toEqual([
      {
        key: 'cover:https://img.example/cover.jpg',
        src: 'https://img.example/cover.jpg',
        kind: 'cover',
      },
      {
        key: 'screenshot:2',
        src: 'https://img.example/shot-2.jpg',
        kind: 'screenshot',
      },
      {
        key: 'screenshot:3',
        src: 'https://img.example/shot-3.jpg',
        kind: 'screenshot',
      },
    ]);
  });

  it('reuses cached media slides, tag items, display title, and formatted dates while the selected game is unchanged', () => {
    const component = createComponent();
    const game = makeLibraryGame({
      customTitle: 'Custom title',
      releaseDate: '2024-02-03T00:00:00.000Z',
      coverUrl: 'https://img.example/cover.jpg',
      screenshots: [{ id: 2, imageId: 'shot-2', url: 'https://img.example/shot-2.jpg' }],
      tags: [{ id: 1, name: 'RPG', color: '#123456' }],
    });
    const parseSpy = vi.spyOn(Date, 'parse');
    const toLocaleDateStringSpy = vi.spyOn(Date.prototype, 'toLocaleDateString');

    component.context = 'library';
    component.game = game;

    const firstDisplayTitle = component.displayTitle;
    const firstMediaSlides = component.mediaSlides;
    const secondMediaSlides = component.mediaSlides;
    const firstTagItems = component.tagItems;
    const secondTagItems = component.tagItems;
    const firstFormattedDate = component.formatDate(component.game.releaseDate);
    const secondFormattedDate = component.formatDate(component.game.releaseDate);
    game.customTitle = 'Changed title';
    const secondDisplayTitle = component.displayTitle;

    expect(firstDisplayTitle).toBe('Custom title');
    expect(secondDisplayTitle).toBe(firstDisplayTitle);
    expect(secondMediaSlides).toBe(firstMediaSlides);
    expect(secondTagItems).toBe(firstTagItems);
    expect(secondFormattedDate).toBe(firstFormattedDate);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(toLocaleDateStringSpy).toHaveBeenCalledTimes(1);
  });

  it('preloads the active and next slides while gating later slides', () => {
    const component = createComponent();
    component.context = 'library';
    const game = makeLibraryGame({
      coverUrl: 'https://img.example/cover.jpg',
      screenshots: [
        { id: 2, imageId: 'shot-2', url: 'https://img.example/shot-2.jpg' },
        { id: 3, imageId: 'shot-3', url: 'https://img.example/shot-3.jpg' },
        { id: 4, imageId: 'shot-4', url: 'https://img.example/shot-4.jpg' },
      ],
    });
    updateGame(component, game, undefined, true);

    const slides = component.mediaSlides;
    const [coverSlide, firstScreenshotSlide, secondScreenshotSlide, thirdScreenshotSlide] = slides;
    expect(slides).toHaveLength(4);

    expect(component.shouldLoadMediaSlide(coverSlide)).toBe(true);
    expect(component.getMediaSlideSrc(coverSlide)).toBe('https://img.example/cover.jpg');
    expect(component.shouldLoadMediaSlide(firstScreenshotSlide)).toBe(true);
    expect(component.getMediaSlideSrc(firstScreenshotSlide)).toBe('https://img.example/shot-2.jpg');
    expect(component.shouldLoadMediaSlide(secondScreenshotSlide)).toBe(false);
    expect(component.getMediaSlideSrc(secondScreenshotSlide)).toBeNull();
    expect(component.shouldLoadMediaSlide(thirdScreenshotSlide)).toBe(false);
    expect(component.getMediaSlideSrc(thirdScreenshotSlide)).toBeNull();
  });

  it('keeps the slide on screen loaded when the open game is updated or switched', () => {
    const component = createComponent();
    const screenshots = [1, 2, 3, 4, 5].map((id) => ({
      id,
      imageId: `shot${String(id)}`,
      url: `https://images.igdb.com/igdb/image/upload/t_720p/shot${String(id)}.jpg`,
      width: 1280,
      height: 720,
    }));
    const game = makeLibraryGame({ coverUrl: 'https://example.com/cover.jpg', screenshots });
    const loaded = (): boolean[] =>
      component.mediaSlides.map((slide) => component.shouldLoadMediaSlide(slide));
    const internals = component as unknown as {
      swiperInstance: { activeIndex: number } | null;
      handleSwiperSlideChange: (swiper: { activeIndex: number }) => void;
    };

    updateGame(component, game, undefined, true);
    for (const activeIndex of [1, 2, 3]) {
      internals.handleSwiperSlideChange({ activeIndex });
    }
    internals.swiperInstance = {
      ...createSwiperInstance(),
      activeIndex: 3,
    };

    // Rating the game passes a new object; nothing loaded so far goes away.
    const rated = { ...game, rating: 4 as const };
    updateGame(component, rated, game);
    expect(loaded()).toEqual([true, true, true, true, true, false]);

    // Another platform starts fresh, but the carousel hasn't moved.
    updateGame(component, { ...rated, platformIgdbId: 6 }, rated);
    expect(loaded()).toEqual([true, true, false, true, true, false]);
  });

  it('keeps placeholder slides loadable when no media exists', () => {
    const component = createComponent();
    component.context = 'library';
    updateGame(component, makeLibraryGame(), undefined, true);

    const [placeholderSlide] = component.mediaSlides;

    expect(component.shouldLoadMediaSlide(placeholderSlide)).toBe(true);
    expect(component.getMediaSlideSrc(placeholderSlide)).toBe('');
  });

  it('prefetches only the next same-origin proxied slide outside the loadable window', () => {
    const component = createComponent();
    component.context = 'library';
    const prefetchedUrls: string[] = [];
    const imageInstances: Array<{
      crossOrigin: string | null;
      decoding: string;
      referrerPolicy: string;
    }> = [];

    vi.stubGlobal(
      'Image',
      class ImageMock {
        crossOrigin: string | null = null;
        decoding = '';
        referrerPolicy = '';

        constructor() {
          imageInstances.push(this);
        }

        set src(value: string) {
          prefetchedUrls.push(value);
        }
      }
    );

    updateGame(
      component,
      makeLibraryGame({
        coverUrl: 'https://img.example/cover.jpg',
        screenshots: [
          {
            id: 2,
            imageId: 'shot-2',
            url: 'https://images.igdb.com/igdb/image/upload/t_720p/shot-2.jpg',
          },
          {
            id: 3,
            imageId: 'shot-3',
            url: 'https://images.igdb.com/igdb/image/upload/t_720p/shot-3.jpg',
          },
          {
            id: 4,
            imageId: 'shot-4',
            url: 'https://images.igdb.com/igdb/image/upload/t_720p/shot-4.jpg',
          },
        ],
      }),
      undefined,
      true
    );

    expect(prefetchedUrls).toEqual([
      `${window.location.origin}/v1/images/proxy?url=${encodeURIComponent(
        'https://images.igdb.com/igdb/image/upload/t_720p_2x/shot-3.jpg'
      )}`,
    ]);
    expect(imageInstances).toHaveLength(1);
    expect(imageInstances[0]?.referrerPolicy).toBe('no-referrer');
    expect(imageInstances[0]?.crossOrigin).toBe('anonymous');
    expect(imageInstances[0]?.decoding).toBe('async');
  });

  it('skips prefetch for non-same-origin slide urls', () => {
    const component = createComponent();
    component.context = 'library';
    const prefetchedUrls: string[] = [];

    vi.stubGlobal(
      'Image',
      class ImageMock {
        set src(value: string) {
          prefetchedUrls.push(value);
        }
      }
    );

    updateGame(
      component,
      makeLibraryGame({
        coverUrl: 'https://img.example/cover.jpg',
        screenshots: [
          { id: 2, imageId: 'shot-2', url: 'https://img.example/shot-2.jpg' },
          { id: 3, imageId: 'shot-3', url: 'https://img.example/shot-3.jpg' },
          { id: 4, imageId: 'shot-4', url: 'https://img.example/shot-4.jpg' },
        ],
      }),
      undefined,
      true
    );

    expect(prefetchedUrls).toEqual([]);
  });

  it('skips prefetch for data and blob slide urls', () => {
    const component = createComponent();
    component.context = 'library';
    const prefetchedUrls: string[] = [];

    vi.stubGlobal(
      'Image',
      class ImageMock {
        decoding = '';

        set src(value: string) {
          prefetchedUrls.push(value);
        }
      }
    );

    updateGame(
      component,
      makeLibraryGame({
        coverUrl: 'https://img.example/cover.jpg',
        screenshots: [
          { id: 2, imageId: 'shot-2', url: 'data:image/png;base64,AAA' },
          { id: 3, imageId: 'shot-3', url: 'blob:https://example.com/shot-3' },
        ],
      }),
      undefined,
      true
    );

    expect(prefetchedUrls).toEqual([]);
  });

  it('destroys swiper and cancels queued refresh on destroy', () => {
    const component = createComponent();
    component.context = 'library';
    component.game = makeLibraryGame({
      coverUrl: 'https://img.example/cover.jpg',
    });
    attachSwiperContainer(component);

    const resizeObservers: ResizeObserverMockInstance[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserverMock {
        observe = vi.fn();
        disconnect = vi.fn();

        constructor(callback: ResizeObserverCallback) {
          resizeObservers.push({
            observe: this.observe,
            disconnect: this.disconnect,
            callback,
          });
        }
      }
    );
    attachDetailTextElements(
      component,
      createDetailTextMeasurementElement(
        { clientHeight: 100, scrollHeight: 100 },
        { clientHeight: 90, scrollHeight: 90 }
      ),
      createDetailTextMeasurementElement(
        { clientHeight: 100, scrollHeight: 100 },
        { clientHeight: 90, scrollHeight: 90 }
      )
    );

    const requestAnimationFrameSpy = vi.fn((_callback: FrameRequestCallback): number => {
      return 42;
    });
    const cancelAnimationFrameSpy = vi.fn();
    vi.stubGlobal('requestAnimationFrame', requestAnimationFrameSpy);
    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrameSpy);

    component.ngAfterViewInit();
    const swiper = getCreatedSwiper();

    component.ngOnDestroy();

    expect(cancelAnimationFrameSpy).toHaveBeenCalledWith(42);
    expect(swiper.destroy).toHaveBeenCalledWith(true, true);
    expect(resizeObservers[0]?.disconnect).toHaveBeenCalledOnce();

    const queuedCallback = requestAnimationFrameSpy.mock.calls[0]?.[0] as
      FrameRequestCallback | undefined;
    queuedCallback?.(0);
    expect(swiper.update).not.toHaveBeenCalled();
    expect(swiperConstructorMock).toHaveBeenCalledTimes(1);
  });
});
