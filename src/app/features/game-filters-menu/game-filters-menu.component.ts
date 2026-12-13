import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  ChangeDetectionStrategy,
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  IonMenu,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonMenuToggle,
  IonButton,
  IonContent,
  IonList,
  IonItem,
  IonInput,
  IonSelect,
  IonSelectOption,
  IonLabel,
  IonDatetimeButton,
  IonModal,
  IonDatetime,
  IonAccordionGroup,
  IonAccordion,
  IonCheckbox,
} from '@ionic/angular';
import {
  CompatibilityFilterOption,
  DEFAULT_GAME_LIST_FILTERS,
  GAME_RATING_VALUES,
  GameGroupByField,
  GameListFilters,
  GamePriorityFilterOption,
  GameRatingFilterOption,
  GameStatusFilterOption,
  GameType,
  ListType,
  ReleaseStatusFilterOption,
  CopyStatusFilterOption,
  CopyLocation,
} from '../../core/models/game.models';
import {
  normalizeBooleanFilter,
  normalizeCompatibilityFilterList,
  normalizeGameRatingFilterList,
  normalizeGameStatusFilterList,
  normalizeGameTypeList,
  normalizeReleaseStatusFilter,
  normalizeCopyStatusFilter,
  normalizeStringList,
} from '../../core/utils/game-filter-utils';
import {
  GAME_PRIORITY_OPTIONS,
  getGamePriorityFilterLabel,
  normalizeGamePriorityFilterList,
} from '../../core/utils/game-priority.util';
import { isTasFeatureEnabled } from '../../core/config/runtime-config';

type SortOption =
  | 'title:asc'
  | 'title:desc'
  | 'releaseDate:asc'
  | 'releaseDate:desc'
  | 'releasingSoon:asc'
  | 'createdAt:asc'
  | 'createdAt:desc'
  | 'hltb:asc'
  | 'hltb:desc'
  | 'tas:asc'
  | 'tas:desc'
  | 'ptas:asc'
  | 'ptas:desc'
  | 'price:asc'
  | 'price:desc'
  | 'priority:asc'
  | 'priority:desc'
  | 'review:asc'
  | 'review:desc'
  | 'metacritic:asc'
  | 'metacritic:desc';

type FiltersPresentation = 'menu' | 'split';

import { COPY_SOURCE_FILTER_OPTIONS } from '../../core/data/game-copies';
@Component({
  selector: 'app-game-filters-menu',
  templateUrl: './game-filters-menu.component.html',
  styleUrls: ['./game-filters-menu.component.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    CommonModule,
    FormsModule,
    IonMenu,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonMenuToggle,
    IonButton,
    IonContent,
    IonList,
    IonItem,
    IonInput,
    IonSelect,
    IonSelectOption,
    IonLabel,
    IonDatetimeButton,
    IonModal,
    IonDatetime,
    IonAccordionGroup,
    IonAccordion,
    IonCheckbox,
  ],
})
export class GameFiltersMenuComponent implements OnChanges {
  readonly noneTagFilterValue = '__none__';
  readonly statusOptions: GameStatusFilterOption[] = [
    'none',
    'playing',
    'wantToPlay',
    'completed',
    'paused',
    'dropped',
    'replay',
  ];
  readonly excludedStatusOptions: GameStatusFilterOption[] = this.statusOptions.filter(
    (status) => status !== 'none'
  );
  readonly ratingOptions: GameRatingFilterOption[] = ['none', ...GAME_RATING_VALUES];
  readonly priorityOptions: GamePriorityFilterOption[] = [
    ...GAME_PRIORITY_OPTIONS.map((option) => option.value),
    'none',
  ];
  readonly getPriorityLabel = getGamePriorityFilterLabel;
  readonly compatibilityOptions: CompatibilityFilterOption[] = [
    'guaranteed',
    'perfect',
    'playable',
    'incomplete',
  ];
  readonly groupByOptions: { value: GameGroupByField; label: string }[] = [
    { value: 'none', label: 'None' },
    { value: 'platform', label: 'Platform' },
    { value: 'developer', label: 'Developer' },
    { value: 'franchise', label: 'Franchise' },
    { value: 'collection', label: 'Series' },
    { value: 'tag', label: 'Tag' },
    { value: 'genre', label: 'Genre' },
    { value: 'publisher', label: 'Publisher' },
    { value: 'releaseYear', label: 'Release Year' },
    { value: 'priority', label: 'Priority' },
  ];
  readonly releaseStatusOptions: { value: ReleaseStatusFilterOption; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'released', label: 'Released' },
    { value: 'unreleased', label: 'Unreleased' },
  ];
  readonly copyStatusOptions: { value: CopyStatusFilterOption; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'hasCopy', label: 'Has a copy' },
    { value: 'noCopy', label: 'No known copy' },
  ];
  readonly tasEnabled = isTasFeatureEnabled();

  @Input({ required: true }) menuId!: string;
  @Input({ required: true }) contentId!: string;
  @Input() presentation: FiltersPresentation = 'menu';
  @Input() listType: ListType = 'collection';
  @Input() platformOptions: string[] = [];
  /** The user's copy locations, for the Copy location filter. */
  @Input() copyLocations: CopyLocation[] = [];
  /** Copy-location filter values some game in the list has a copy at; only these are offered. */
  @Input() copyLocationValues: string[] = [];
  @Input() collectionOptions: string[] = [];
  @Input() gameTypeOptions: GameType[] = [];
  @Input() genreOptions: string[] = [];
  @Input() tagOptions: string[] = [];
  @Input() filters: GameListFilters = { ...DEFAULT_GAME_LIST_FILTERS };
  @Input() groupBy: GameGroupByField = 'none';

  @Output() filtersChange = new EventEmitter<GameListFilters>();
  @Output() groupByChange = new EventEmitter<GameGroupByField>();

  draftFilters: GameListFilters = { ...DEFAULT_GAME_LIST_FILTERS };
  sortOption: SortOption = 'title:asc';

  ngOnChanges(): void {
    const normalizedSortField =
      this.filters.sortField === 'tas' && !this.tasEnabled
        ? DEFAULT_GAME_LIST_FILTERS.sortField
        : this.filters.sortField === 'ptas' && !this.showPtasSort
          ? DEFAULT_GAME_LIST_FILTERS.sortField
          : this.filters.sortField === 'platform'
            ? DEFAULT_GAME_LIST_FILTERS.sortField
            : this.filters.sortField === 'metacritic'
              ? 'review'
              : this.filters.sortField === 'price' && !this.showPriceSort
                ? DEFAULT_GAME_LIST_FILTERS.sortField
                : this.filters.sortField === 'releasingSoon' && !this.showReleasingSoonSort
                  ? DEFAULT_GAME_LIST_FILTERS.sortField
                  : this.filters.sortField;
    const normalizedFilters: GameListFilters = {
      ...DEFAULT_GAME_LIST_FILTERS,
      ...this.filters,
      sortField: normalizedSortField,
      ...(normalizedSortField === 'releasingSoon' ? { sortDirection: 'asc' as const } : {}),
      discounted: this.showDiscountedFilter && normalizeBooleanFilter(this.filters.discounted),
      releaseStatus: this.showReleaseStatusFilter
        ? normalizeReleaseStatusFilter(this.filters.releaseStatus)
        : 'all',
      copyStatus: this.showCopyStatusFilter
        ? normalizeCopyStatusFilter(this.filters.copyStatus)
        : 'all',
      copyLocations: this.showCopyStatusFilter
        ? normalizeStringList(this.filters.copyLocations)
        : [],
    };
    this.draftFilters = normalizedFilters;
    this.sortOption =
      `${this.draftFilters.sortField}:${this.draftFilters.sortDirection}` as SortOption;

    if (
      this.filters.sortField !== normalizedSortField ||
      this.filters.sortDirection !== normalizedFilters.sortDirection ||
      this.filters.discounted !== normalizedFilters.discounted ||
      this.filters.releaseStatus !== normalizedFilters.releaseStatus ||
      this.filters.copyStatus !== normalizedFilters.copyStatus ||
      // Filters saved before copyLocations existed lack the field; treat that as changed.
      (this.filters.copyLocations as string[] | undefined)?.join(',') !==
        normalizedFilters.copyLocations.join(',')
    ) {
      this.filtersChange.emit({ ...normalizedFilters });
    }
  }

  updateFilters(): void {
    this.filtersChange.emit({ ...this.draftFilters });
  }

  resetFilters(): void {
    this.draftFilters = { ...DEFAULT_GAME_LIST_FILTERS };
    this.sortOption = 'title:asc';
    this.updateFilters();
  }

  onSortOptionChange(value: string): void {
    if (!this.isSortOption(value)) {
      return;
    }

    const [rawSortField, sortDirection] = value.split(':') as [
      GameListFilters['sortField'],
      GameListFilters['sortDirection'],
    ];
    const sortField = rawSortField === 'metacritic' ? 'review' : rawSortField;
    if (sortField === 'price' && !this.showPriceSort) {
      return;
    }
    if (sortField === 'ptas' && !this.showPtasSort) {
      return;
    }
    this.sortOption = value;
    this.draftFilters = {
      ...this.draftFilters,
      sortField,
      sortDirection,
    };
    this.updateFilters();
  }

  onGroupBySelectionChange(value: GameGroupByField | null | undefined): void {
    const validValues = this.groupByOptions.map((option) => option.value);
    const normalized = value && validValues.includes(value) ? value : 'none';
    this.groupByChange.emit(normalized);
  }

  onPlatformSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      platform: normalized,
    };
    this.updateFilters();
  }

  onGenreSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      genres: normalized,
    };
    this.updateFilters();
  }

  onDiscountedFilterChange(value: boolean): void {
    this.draftFilters = {
      ...this.draftFilters,
      discounted: value,
    };
    this.updateFilters();
  }

  /** Automatic sources, then the user's copy locations, limited to those some game has. */
  get copyLocationOptions(): { value: string; label: string }[] {
    const available = new Set(this.copyLocationValues);
    return [
      ...COPY_SOURCE_FILTER_OPTIONS,
      ...this.copyLocations.map((location) => ({ value: location.id, label: location.name })),
    ].filter((option) => available.has(option.value));
  }

  onCopyLocationSelectionChange(value: string[] | string | null | undefined): void {
    this.draftFilters = {
      ...this.draftFilters,
      copyLocations: this.normalizeSelection(value),
    };
    this.updateFilters();
  }

  onCopyStatusChange(value: CopyStatusFilterOption | null | undefined): void {
    this.draftFilters = {
      ...this.draftFilters,
      copyStatus: normalizeCopyStatusFilter(value),
    };
    this.updateFilters();
  }

  onReleaseStatusChange(value: ReleaseStatusFilterOption | null | undefined): void {
    this.draftFilters = {
      ...this.draftFilters,
      releaseStatus: normalizeReleaseStatusFilter(value),
    };
    this.updateFilters();
  }

  onCollectionSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      collections: normalized,
    };
    this.updateFilters();
  }

  onGameTypeSelectionChange(value: GameType[] | GameType | null | undefined): void {
    const normalized = this.normalizeGameTypeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      gameTypes: normalized,
    };
    this.updateFilters();
  }

  onTagSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      tags: this.normalizeTagSelection(normalized),
    };
    this.updateFilters();
  }

  onExcludedPlatformSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedPlatform: normalized,
    };
    this.updateFilters();
  }

  onExcludedGenreSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedGenres: normalized,
    };
    this.updateFilters();
  }

  onExcludedGameTypeSelectionChange(value: GameType[] | GameType | null | undefined): void {
    const normalized = this.normalizeGameTypeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedGameTypes: normalized,
    };
    this.updateFilters();
  }

  onExcludedTagSelectionChange(value: string[] | string | null | undefined): void {
    const normalized = this.normalizeSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedTags: this.normalizeTagSelection(normalized),
    };
    this.updateFilters();
  }

  onExcludedCompatibilitySelectionChange(
    value: CompatibilityFilterOption[] | CompatibilityFilterOption | null | undefined
  ): void {
    const normalized = this.normalizeCompatibilitySelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedCompatibility: normalized,
    };
    this.updateFilters();
  }

  onExcludedStatusSelectionChange(
    value: GameStatusFilterOption[] | GameStatusFilterOption | null | undefined
  ): void {
    const normalized = this.normalizeStatusSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      excludedStatuses: normalized,
    };
    this.updateFilters();
  }

  onStatusSelectionChange(
    value: GameStatusFilterOption[] | GameStatusFilterOption | null | undefined
  ): void {
    const normalized = this.normalizeStatusSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      statuses: normalized,
    };
    this.updateFilters();
  }

  onPrioritySelectionChange(
    value: GamePriorityFilterOption[] | GamePriorityFilterOption | null | undefined
  ): void {
    this.draftFilters = {
      ...this.draftFilters,
      priorities: normalizeGamePriorityFilterList(
        Array.isArray(value) ? value : value ? [value] : []
      ),
    };
    this.updateFilters();
  }

  onRatingSelectionChange(
    value: GameRatingFilterOption[] | GameRatingFilterOption | null | undefined
  ): void {
    const normalized = this.normalizeRatingSelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      ratings: normalized,
    };
    this.updateFilters();
  }

  onCompatibilitySelectionChange(
    value: CompatibilityFilterOption[] | CompatibilityFilterOption | null | undefined
  ): void {
    const normalized = this.normalizeCompatibilitySelection(value);
    this.draftFilters = {
      ...this.draftFilters,
      compatibility: normalized,
    };
    this.updateFilters();
  }

  onReleaseDateFromChange(value: string | string[] | null | undefined): void {
    this.draftFilters = {
      ...this.draftFilters,
      releaseDateFrom: this.toDateOnly(value),
    };
    this.updateFilters();
  }

  onReleaseDateToChange(value: string | string[] | null | undefined): void {
    this.draftFilters = {
      ...this.draftFilters,
      releaseDateTo: this.toDateOnly(value),
    };
    this.updateFilters();
  }

  onHltbMainHoursMinChange(value: string | number | null | undefined): void {
    const min = this.toNonNegativeNumber(value);
    const max = this.toNonNegativeNumber(this.draftFilters.hltbMainHoursMax);
    this.draftFilters = {
      ...this.draftFilters,
      hltbMainHoursMin: min,
      hltbMainHoursMax: min !== null && max !== null && min > max ? min : max,
    };
    this.updateFilters();
  }

  onHltbMainHoursMaxChange(value: string | number | null | undefined): void {
    const max = this.toNonNegativeNumber(value);
    const min = this.toNonNegativeNumber(this.draftFilters.hltbMainHoursMin);
    this.draftFilters = {
      ...this.draftFilters,
      hltbMainHoursMin: min !== null && max !== null && min > max ? max : min,
      hltbMainHoursMax: max,
    };
    this.updateFilters();
  }

  get releaseDateFromDatetimeId(): string {
    return `${this.menuId}-release-date-from`;
  }

  get releaseDateToDatetimeId(): string {
    return `${this.menuId}-release-date-to`;
  }

  getStatusLabel(status: GameStatusFilterOption): string {
    if (status === 'none') {
      return 'None';
    }

    if (status === 'playing') {
      return 'Playing';
    }

    if (status === 'wantToPlay') {
      return 'Want to Play';
    }

    if (status === 'completed') {
      return 'Completed';
    }

    if (status === 'paused') {
      return 'Paused';
    }

    if (status === 'dropped') {
      return 'Dropped';
    }

    return 'Replay';
  }

  getRatingLabel(rating: GameRatingFilterOption): string {
    if (rating === 'none') {
      return 'None';
    }

    return rating.toFixed(1).replace(/\.0$/, '');
  }

  getCompatibilityLabel(status: CompatibilityFilterOption): string {
    if (status === 'guaranteed') {
      return 'Guaranteed';
    }

    if (status === 'perfect') {
      return 'Perfect';
    }

    if (status === 'playable') {
      return 'Playable';
    }

    return 'Incomplete';
  }

  getGameTypeLabel(gameType: GameType): string {
    if (gameType === 'main_game') {
      return 'Main Game';
    }

    if (gameType === 'dlc_addon') {
      return 'DLC Add-on';
    }

    if (gameType === 'standalone_expansion') {
      return 'Standalone Expansion';
    }

    if (gameType === 'expanded_game') {
      return 'Expanded Game';
    }

    return gameType
      .split('_')
      .filter((part) => part.length > 0)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private toDateOnly(value: string | string[] | null | undefined): string | null {
    if (typeof value !== 'string' || value.length < 10) {
      return null;
    }

    return value.slice(0, 10);
  }

  private toNonNegativeNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '') {
      return null;
    }

    if (typeof value !== 'number' && typeof value !== 'string') {
      return null;
    }

    const parsed = typeof value === 'number' ? value : Number.parseFloat(value);

    if (!Number.isFinite(parsed) || parsed < 0) {
      return null;
    }

    return Math.round(parsed * 10) / 10;
  }

  private normalizeSelection(value: string[] | string | null | undefined): string[] {
    const normalizedValues = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? [value]
        : [];
    return normalizeStringList(normalizedValues);
  }

  private normalizeStatusSelection(
    value: GameStatusFilterOption[] | GameStatusFilterOption | null | undefined
  ): GameStatusFilterOption[] {
    const normalizedValues = Array.isArray(value) ? value : value ? [value] : [];

    return normalizeGameStatusFilterList(normalizedValues);
  }

  private normalizeRatingSelection(
    value: GameRatingFilterOption[] | GameRatingFilterOption | null | undefined
  ): GameRatingFilterOption[] {
    const normalizedValues = Array.isArray(value)
      ? value
      : value !== null && value !== undefined
        ? [value]
        : [];

    return normalizeGameRatingFilterList(normalizedValues);
  }

  private normalizeCompatibilitySelection(
    value: CompatibilityFilterOption[] | CompatibilityFilterOption | null | undefined
  ): CompatibilityFilterOption[] {
    const normalizedValues = Array.isArray(value) ? value : value ? [value] : [];

    return normalizeCompatibilityFilterList(normalizedValues);
  }

  private normalizeGameTypeSelection(value: GameType[] | GameType | null | undefined): GameType[] {
    const normalizedValues = Array.isArray(value) ? value : value ? [value] : [];

    return normalizeGameTypeList(normalizedValues);
  }

  private normalizeTagSelection(values: string[]): string[] {
    const hasNone = values.includes(this.noneTagFilterValue);
    const tagNames = values.filter((value) => value !== this.noneTagFilterValue);

    if (!hasNone) {
      return tagNames;
    }

    return [this.noneTagFilterValue, ...tagNames];
  }

  private isSortOption(value: string): value is SortOption {
    return (
      value === 'title:asc' ||
      value === 'title:desc' ||
      value === 'releaseDate:asc' ||
      value === 'releaseDate:desc' ||
      (this.showReleasingSoonSort && value === 'releasingSoon:asc') ||
      value === 'createdAt:asc' ||
      value === 'createdAt:desc' ||
      value === 'hltb:asc' ||
      value === 'hltb:desc' ||
      (this.tasEnabled && (value === 'tas:asc' || value === 'tas:desc')) ||
      (this.showPtasSort && (value === 'ptas:asc' || value === 'ptas:desc')) ||
      (this.showPriceSort && (value === 'price:asc' || value === 'price:desc')) ||
      value === 'priority:asc' ||
      value === 'priority:desc' ||
      value === 'review:asc' ||
      value === 'review:desc' ||
      value === 'metacritic:asc' ||
      value === 'metacritic:desc'
    );
  }

  get showPtasSort(): boolean {
    return this.listType === 'wishlist' && this.tasEnabled;
  }

  get showPriceSort(): boolean {
    return this.listType === 'wishlist';
  }

  get showReleasingSoonSort(): boolean {
    return this.listType === 'wishlist';
  }

  get showDiscountedFilter(): boolean {
    return this.listType === 'wishlist';
  }

  get showReleaseStatusFilter(): boolean {
    return this.listType === 'wishlist';
  }

  /** Copies are only tracked on Collection games. */
  get showCopyStatusFilter(): boolean {
    return this.listType === 'collection';
  }
}
