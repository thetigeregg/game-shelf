import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { GameEntry } from '../../core/models/game.models';
import { PlatformCustomizationService } from '../../core/services/platform-customization.service';
import { GameDetailContentComponent } from './game-detail-content.component';
import { canOpenMetadataFilter } from './game-detail-metadata.utils';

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
  default: vi.fn(),
}));

vi.mock('swiper/modules', () => ({
  Pagination: {},
  Zoom: {},
}));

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

describe('game detail metadata interactions', () => {
  beforeEach(() => {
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

  function createComponent(): GameDetailContentComponent {
    return TestBed.runInInjectionContext(() => new GameDetailContentComponent());
  }

  it('opens genre metadata filter in library context when genres are present', () => {
    expect(canOpenMetadataFilter(true, true, [' Action '])).toBe(true);
  });

  it('does not open genre metadata filter when genre metadata is missing', () => {
    expect(canOpenMetadataFilter(true, true, [' ', ''])).toBe(false);
  });

  it('colors the status chip with the status color, as list rows do', () => {
    const component = createComponent();
    component.context = 'library';

    component.game = makeLibraryGame({ status: 'completed' });
    expect(component.statusColor).toBe('#d4af37');

    component.game = makeLibraryGame({ status: null });
    expect(component.statusColor).toBeNull();

    component.context = 'explore';
    component.game = makeLibraryGame({ status: 'playing' });
    expect(component.statusColor).toBeNull();
  });

  it('shows the completion date for Completed and Replay games and emits picked dates', () => {
    const component = createComponent();
    component.context = 'library';

    component.game = makeLibraryGame({ status: 'playing', completedAt: null });
    expect(component.showCompletedAt).toBe(false);

    component.game = makeLibraryGame({ status: 'completed', completedAt: null });
    expect(component.showCompletedAt).toBe(true);
    expect(component.completedAtLabel).toBeNull();
    expect(component.completedAtPickerValue).toBeUndefined();

    const local = new Date(2024, 4, 5, 12);
    component.game = makeLibraryGame({ status: 'replay', completedAt: local.toISOString() });
    expect(component.showCompletedAt).toBe(true);
    expect(component.completedAtLabel).toBe('May 5, 2024');
    expect(component.completedAtPickerValue).toBe('2024-05-05');
    expect(component.completedAtPickerMax).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    component.game = makeLibraryGame({ status: 'completed', completedAt: 'garbage' });
    expect(component.completedAtLabel).toBeNull();
    expect(component.completedAtPickerValue).toBeUndefined();

    const emitSpy = vi.spyOn(component.completedAtChange, 'emit');
    component.game = makeLibraryGame({ status: 'completed', completedAt: local.toISOString() });
    component.completedAtPickerOpen = true;

    // Picking the stored day again changes nothing.
    component.onCompletedAtPicked('2024-05-05');
    expect(emitSpy).not.toHaveBeenCalled();
    expect(component.completedAtPickerOpen).toBe(false);

    component.onCompletedAtPicked('2023-01-02T00:00:00');
    expect(emitSpy).toHaveBeenLastCalledWith(new Date(2023, 0, 2, 12).toISOString());

    // The picker's Clear button sends no value.
    component.onCompletedAtPicked(undefined);
    expect(emitSpy).toHaveBeenLastCalledWith(null);
  });

  it('enables metadata links only when library sections are shown and links are allowed', () => {
    const component = createComponent();

    component.context = 'library';
    component.allowMetadataFilterLinks = true;
    expect(component.shouldEnableMetadataFilterLinks).toBe(true);

    component.allowMetadataFilterLinks = false;
    expect(component.shouldEnableMetadataFilterLinks).toBe(false);

    component.context = 'explore';
    component.allowMetadataFilterLinks = true;
    expect(component.shouldEnableMetadataFilterLinks).toBe(false);
  });

  it('does not emit metadata click events when links are disabled', () => {
    const component = createComponent();
    component.context = 'library';
    component.allowMetadataFilterLinks = false;
    component.game = makeLibraryGame({ genres: ['RPG'] });
    const emitSpy = vi.spyOn(component.genreClick, 'emit');

    component.onGenreClick();

    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('emits metadata click events when links are enabled and metadata is present', () => {
    const component = createComponent();
    component.context = 'library';
    component.allowMetadataFilterLinks = true;
    component.game = makeLibraryGame({ developers: ['Square'] });
    const emitSpy = vi.spyOn(component.developerClick, 'emit');

    component.onDeveloperClick();

    expect(emitSpy).toHaveBeenCalledOnce();
  });
});
