import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewEncapsulation,
  ViewChild,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { CdkVirtualScrollViewport, ScrollingModule } from '@angular/cdk/scrolling';
import {
  AlertController,
  IonItemSliding,
  LoadingController,
  PopoverController,
  ToastController,
  IonList,
  IonListHeader,
  IonItem,
  IonLabel,
  IonAccordionGroup,
  IonAccordion,
  IonIcon,
  IonBadge,
  IonItemOptions,
  IonItemOption,
  IonPopover,
  IonContent,
  IonModal,
  IonFooter,
  IonHeader,
  IonToolbar,
  IonTitle,
  IonButtons,
  IonButton,
  IonFab,
  IonFabButton,
  IonFabList,
  IonSegment,
  IonSegmentButton,
  IonSelect,
  IonSelectOption,
  IonSearchbar,
  IonSpinner,
  IonGrid,
  IonRow,
  IonCol,
  IonText,
  IonRange,
  IonNote,
  IonInput,
  IonMenu,
  IonSplitPane,
} from '@ionic/angular';
import { Editor } from '@tiptap/core';
import tiptapStarterKit from '@tiptap/starter-kit';
import tiptapUnderline from '@tiptap/extension-underline';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { TiptapEditorDirective } from 'ngx-tiptap';
import { BehaviorSubject, Observable, Subscription, combineLatest, firstValueFrom, of } from 'rxjs';
import { distinctUntilChanged, filter, map, startWith, switchMap, tap } from 'rxjs/operators';
import {
  DEFAULT_GAME_LIST_FILTERS,
  GAME_RATING_VALUES,
  GameCatalogPlatformOption,
  GameCatalogResult,
  GameEntry,
  GameRowReleaseDateDisplay,
  GameVideo,
  GameWebsite,
  GameGroupByField,
  GameListFilters,
  HltbMatchCandidate,
  PriceMatchCandidate,
  ReviewMatchCandidate,
  GamePriority,
  GameRating,
  RecommendationSimilarResponse,
  RecommendationTarget,
  GameStatus,
  GameType,
  ListType,
  ManualCandidate,
  RomCandidate,
  Tag,
  TagChanges,
} from '../../core/models/game.models';
import { getReviewScoreBand, ReviewScoreBand } from '../../core/utils/review-score-band';
import { GameShelfService } from '../../core/services/game-shelf.service';
import { ImageCacheService } from '../../core/services/image-cache.service';
import { ManualService } from '../../core/services/manual.service';
import { RomService } from '../../core/services/rom.service';
import { PlatformOrderService } from '../../core/services/platform-order.service';
import { PlatformCustomizationService } from '../../core/services/platform-customization.service';
import { DebugLogService } from '../../core/services/debug-log.service';
import { LayoutModeService } from '../../core/services/layout-mode.service';
import { PricePreferenceService } from '../../core/services/price-preference.service';
import { TimePreferenceService } from '../../core/services/time-preference.service';
import { GameRowReleaseDateDisplayService } from '../../core/services/game-row-release-date-display.service';
import { CompatIndicatorDisplayService } from '../../core/services/compat-indicator-display.service';
import {
  GameCardsView,
  GameListFilteringEngine,
  GameGroupSection,
  GroupedGamesView,
} from './game-list-filtering';
import { CopySettingsService } from '../../core/services/copy-settings.service';
import { PlatformGroupSettingsService } from '../../core/services/platform-group-settings.service';
import {
  findRatingSource,
  lendsRating,
  groupGamesByPlatform,
  resolvePrimaryRow,
} from '../../core/data/game-platform-groups';
import {
  collectCopyLocationFilterValues,
  effectivePlatformIgdbId,
  locationFitsPlatform,
} from '../../core/data/game-copies';
import { BulkActionResult, runBulkActionWithRetry } from './game-list-bulk-actions';
import { IgdbProxyService } from '../../core/api/igdb-proxy.service';
import { environment } from '../../../environments/environment';
import { buildThumbImageUrl } from '../../core/utils/image-url.utils';
import { resolveEmulatorJsBiosRelativePath } from '../../core/utils/emulatorjs-bios-path';
import {
  buildEmulatorJsBiosUrl,
  buildEmulatorJsPlayShellUrl,
} from '../../core/utils/emulatorjs-play-url';
import { resolveEmulatorJsCore } from '../../core/utils/emulatorjs-platform-map';
import { resolveEmulatorJsShader } from '../../core/utils/emulatorjs-shader-map';
import {
  createClosedHltbPickerState,
  createClosedReviewPickerState,
  createClosedImagePickerState,
  createOpenedHltbPickerState,
  createOpenedReviewPickerState,
  createOpenedImagePickerState,
  dedupeHltbCandidates,
  dedupeReviewCandidates,
  normalizeMetadataOptions,
} from './game-list-detail-workflow';
import {
  encodeCanvasAsDataUrl,
  getApproximateStringBytes,
  getCompressionOutputMimeType,
  loadImageFromDataUrl,
} from './game-list-image-utils';
import { isValidYouTubeVideoId } from '../../core/utils/youtube-video.util';
import {
  buildTagInput,
  hasHltbData,
  hasReviewData,
  normalizeGameRating,
  planBorrowedRatingEdit,
  planDetailRatingEdit,
  type RatingEditPlan,
  normalizeGameStatus,
  normalizeTagIds,
  parseTagSelection,
} from './game-list-detail-actions';
import { formatRateLimitedUiError } from '../../core/utils/rate-limit-ui-error';
import { exportSelectedGamesCsv } from './game-list-selection-export.util';
import { watchLocalDayChanges, watchUtcDayChanges } from './utc-day-change';
import { AddToLibraryWorkflowService } from '../game-search/add-to-library-workflow.service';
import { RecommendationIgnoreService } from '../../core/services/recommendation-ignore.service';
import { sanitizeExternalHttpUrlString } from '../../core/utils/url-host.util';
import { GameSearchComponent } from '../game-search/game-search.component';
import {
  getDetailMediaPlaceholderSrc,
  toDetailMediaRenderUrl,
} from '../game-detail/detail-media-url.utils';
import { GameDetailContentComponent } from '../game-detail/game-detail-content.component';
import { BulkTagModalComponent } from './bulk-tag-modal.component';
import { DetailVideosModalComponent } from '../game-detail/detail-videos-modal.component';
import { DetailWebsitesModalComponent } from '../game-detail/detail-websites-modal.component';
import { EmulatorJsModalComponent } from '../game-detail/emulator-js-modal.component';
import {
  DetailWebsiteModalItem,
  DetailWebsiteSearchProvider,
  buildDetailWebsiteSearchUrl,
  buildDetailWebsiteModalItems,
} from '../game-detail/detail-websites-modal.utils';
import { SimilarGameTileComponent } from '../game-detail/similar-game-tile.component';
import { SimilarGamesStripComponent } from '../game-detail/similar-games-strip.component';
import { AutoContentOffsetsDirective } from '../../core/directives/auto-content-offsets.directive';
import {
  MetadataFilterKind,
  MetadataFilterSelection,
  getMetadataSelectionTitle,
  getMetadataSelectionValues,
} from './metadata-filter.utils';
import {
  normalizeEditorNotesComparable,
  normalizeEditorNotesValue,
  toNotesEditorContent,
} from './notes-editor.utils';
import { normalizeHttpError } from '../../core/utils/normalize-http-error';
import { applyGameCatalogPlatformContext } from '../../core/utils/game-catalog-platform-context';
import { openDocumentUrl } from '../../core/utils/open-document-url.util';
import { openExternalUrl } from '../../core/utils/open-external-url';
import {
  pickImageFromFiles,
  pickImageFromPhotoLibrary,
  type PickFileOutcome,
} from '../../core/utils/pick-file.util';
import {
  GAME_PRIORITY_OPTIONS,
  GamePriorityOption,
  getGamePriorityOption,
  isDoneGameStatus,
  isGamePriorityApplicable,
  normalizeGamePriority,
  resolveEffectiveGamePriority,
} from '../../core/utils/game-priority.util';
import {
  getGameStatusColor,
  getGameStatusIcon,
  getGameStatusLabel,
} from '../../core/utils/game-status-display.util';
import { isNativePlatform } from '../../core/utils/native-platform.util';
import { addIcons } from 'ionicons';
import {
  star,
  checkmark,
  ellipsisHorizontal,
  close,
  closeCircle,
  starOutline,
  play,
  trashBin,
  trophy,
  bookmark,
  pause,
  refresh,
  globe,
  search,
  logoGoogle,
  logoYoutube,
  chevronBack,
  documentText,
  book,
  film,
  link,
  radioButtonOn,
  arrowUp,
  arrowDown,
  remove,
} from 'ionicons/icons';

export interface GameListSelectionState {
  active: boolean;
  selectedCount: number;
  allDisplayedSelected: boolean;
}

interface SimilarLibraryGameRow {
  game: GameEntry;
}

type SimilarDetailMode = 'library' | 'discovery';
type ExternalMetadataAction = 'fix' | 'refresh';
type ExternalMetadataProvider = 'igdb' | 'image' | 'hltb' | 'review' | 'pricing';

interface SimilarDiscoveryGameRow {
  igdbGameId: string;
  platformIgdbId: number;
  title: string;
  coverUrl: string | null;
  platformLabel: string;
  releaseYear: number | null;
}

interface RecommendationDisplayMetadata {
  title: string;
  coverUrl: string | null;
  platformLabel: string;
  releaseYear: number | null;
}

interface DetailGamePayloadCacheEntry {
  game: GameEntry;
  coverUrl: string;
  displayTitle: string;
  platformName: string;
  platformIgdbId: number | null;
  payload: GameCatalogResult;
}

type NotesToolbarAction =
  'bold' | 'italic' | 'underline' | 'bullet' | 'number' | 'check' | 'details';

/** Numbers each list, so two lists of the same type (a tab and Series) never share element ids. */
let nextGameListInstanceId = 0;

interface DetailPlatformGroup {
  rows: GameEntry[];
  primary: GameEntry;
  grouped: boolean;
}

@Component({
  selector: 'app-game-list',
  templateUrl: './game-list.component.html',
  styleUrls: ['./game-list.component.scss'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ScrollingModule,
    IonList,
    IonListHeader,
    IonItem,
    IonLabel,
    IonAccordionGroup,
    IonAccordion,
    IonItemSliding,
    IonIcon,
    IonBadge,
    IonItemOptions,
    IonItemOption,
    IonPopover,
    IonContent,
    IonModal,
    IonFooter,
    IonHeader,
    IonToolbar,
    IonTitle,
    IonButtons,
    IonButton,
    IonFab,
    IonFabButton,
    IonFabList,
    IonSegment,
    IonSegmentButton,
    IonSelect,
    IonSelectOption,
    IonSearchbar,
    IonSpinner,
    IonGrid,
    IonRow,
    IonCol,
    IonText,
    IonRange,
    IonNote,
    IonInput,
    IonMenu,
    IonSplitPane,
    TiptapEditorDirective,
    AutoContentOffsetsDirective,
    GameSearchComponent,
    GameDetailContentComponent,
    BulkTagModalComponent,
    DetailVideosModalComponent,
    DetailWebsitesModalComponent,
    EmulatorJsModalComponent,
    SimilarGameTileComponent,
    SimilarGamesStripComponent,
  ],
})
export class GameListComponent implements OnChanges, OnDestroy {
  private static readonly BULK_METADATA_CONCURRENCY = 3;
  private static readonly BULK_HLTB_CONCURRENCY = 2;
  private static readonly BULK_MAX_ATTEMPTS = 3;
  private static readonly BULK_RATE_LIMIT_FALLBACK_COOLDOWN_MS = 15000;
  private static readonly BULK_RETRY_BASE_DELAY_MS = 1000;
  private static readonly BULK_HLTB_INTER_ITEM_DELAY_MS = 125;
  private static readonly BULK_HLTB_ITEM_TIMEOUT_MS = 30000;
  private static readonly BULK_METACRITIC_CONCURRENCY = 2;
  private static readonly BULK_PRICING_CONCURRENCY = 2;
  private static readonly BULK_METACRITIC_INTER_ITEM_DELAY_MS = 125;
  private static readonly BULK_METACRITIC_ITEM_TIMEOUT_MS = 30000;
  private static readonly VIRTUAL_ROW_HEIGHT_PX = 112;
  private static readonly VIRTUAL_BUFFER_ROWS = 10;
  private static readonly IMAGE_ERROR_LOG_LIMIT = 120;
  private static readonly NOTES_AUTOSAVE_DEBOUNCE_MS = 450;
  private static readonly NOTES_AUTOSAVE_RETRY_BASE_DELAY_MS = 1000;
  private static readonly NOTES_AUTOSAVE_RETRY_MAX_DELAY_MS = 15000;
  private static readonly NOTES_AUTOSAVE_MAX_FAILURES = 6;
  private static readonly MAX_CUSTOM_COVER_DATA_URL_BYTES = 1024 * 1024;
  private static readonly MIN_CUSTOM_COVER_QUALITY = 0.5;
  private static readonly MAX_CUSTOM_COVER_QUALITY = 0.98;
  private static readonly CUSTOM_COVER_QUALITY_STEPS = 8;
  private static readonly CUSTOM_COVER_SCALE_FACTORS = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4];
  private static readonly CHF_CURRENCY_FORMATTER = new Intl.NumberFormat('de-CH', {
    style: 'currency',
    currency: 'CHF',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  private static readonly SIMILAR_LIBRARY_PAGE_SIZE = 5;
  private static readonly SIMILAR_LIBRARY_FETCH_LIMIT = 50;
  private static readonly SIMILAR_LIBRARY_LOAD_TIMEOUT_MS = 10000;
  private static readonly SIMILAR_DISCOVERY_PAGE_SIZE = 5;
  private static readonly SIMILAR_DISCOVERY_FETCH_LIMIT = 50;
  private static readonly SIMILAR_DISCOVERY_LOAD_TIMEOUT_MS = 10000;
  private static readonly GAME_DETAIL_FAB_ENTRANCE_DELAY_MS = 32;
  private static readonly MANUAL_SHORTCUT_PLATFORM_WHITELIST = new Set<number>([
    4, 59, 50, 62, 410, 61, 57, 123, 68, 67, 11, 12, 150, 86, 416, 20, 33, 24, 22, 21, 18, 19, 87,
    5, 41, 30, 482, 78, 23, 29, 64, 32, 84, 80, 79, 7, 8, 9, 38, 35, 120,
  ]);
  private static readonly ROW_MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    year: 'numeric',
  });
  private static readonly ROW_FULL_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  private static readonly RELEASE_DATE_PREFIX_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

  readonly noneTagFilterValue = '__none__';
  readonly ratingOptions: GameRating[] = [...GAME_RATING_VALUES];
  readonly statusOptions: { value: GameStatus; label: string }[] = [
    { value: 'playing', label: 'Playing' },
    { value: 'wantToPlay', label: 'Want to Play' },
    { value: 'completed', label: 'Completed' },
    { value: 'paused', label: 'Paused' },
    { value: 'dropped', label: 'Dropped' },
    { value: 'replay', label: 'Replay' },
  ];

  @Input({ required: true }) listType!: ListType;
  @Input() filters: GameListFilters = { ...DEFAULT_GAME_LIST_FILTERS };
  @Input() searchQuery = '';
  @Input() groupBy: GameGroupByField = 'none';
  /** Only the game detail and its editors: another tab opens library games through it. */
  @Input() detailOnly = false;
  @Output() platformOptionsChange = new EventEmitter<string[]>();
  @Output() collectionOptionsChange = new EventEmitter<string[]>();
  @Output() gameTypeOptionsChange = new EventEmitter<GameType[]>();
  @Output() genreOptionsChange = new EventEmitter<string[]>();
  @Output() tagOptionsChange = new EventEmitter<string[]>();
  /** Copy-location filter values some Collection game has a copy at. */
  @Output() copyLocationOptionsChange = new EventEmitter<string[]>();
  @Output() displayedGamesChange = new EventEmitter<GameEntry[]>();
  @Output() selectionStateChange = new EventEmitter<GameListSelectionState>();
  @Output() metadataFilterSelected = new EventEmitter<MetadataFilterSelection>();

  games$: Observable<GameEntry[]> = of([]);
  private lastCopyLocationOptionsKey: string | null = null;
  groupedView$: Observable<GroupedGamesView> = of({ grouped: false, sections: [], totalCount: 0 });
  rowReleaseDateDisplay: GameRowReleaseDateDisplay = 'year';
  private hiddenCompatIndicatorPlatformIds: ReadonlySet<number> = new Set();
  isGameDetailModalOpen = false;
  isGameDetailFabVisible = false;
  isGameDetailFabEntered = false;
  isImagePickerModalOpen = false;
  isFixMatchModalOpen = false;
  isRatingModalOpen = false;
  isVideosModalOpen = false;
  isWebsitesModalOpen = false;
  isHltbUpdateLoading = false;
  isReviewUpdateLoading = false;
  isHltbPickerModalOpen = false;
  isHltbPickerLoading = false;
  hasHltbPickerSearched = false;
  isReviewPickerModalOpen = false;
  isReviewPickerLoading = false;
  hasReviewPickerSearched = false;
  isPricingPickerModalOpen = false;
  isPricingPickerLoading = false;
  hasPricingPickerSearched = false;
  isExternalMetadataModalOpen = false;
  isBulkTagModalOpen = false;
  isBulkTagApplying = false;
  bulkTagModalTags: Tag[] = [];
  bulkTagModalGames: GameEntry[] = [];
  bulkTagModalSubject = '';
  externalMetadataPendingAction: ExternalMetadataAction | null = null;
  externalMetadataProvider: ExternalMetadataProvider | null = null;
  selectedGame: GameEntry | null = null;
  detailNavigationStack: GameEntry[] = [];
  similarDetailMode: SimilarDetailMode = 'library';
  similarLibraryGames: SimilarLibraryGameRow[] = [];
  visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
  isSimilarLibraryGamesLoading = false;
  similarDiscoveryGames: SimilarDiscoveryGameRow[] = [];
  visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
  isSimilarDiscoveryGamesLoading = false;
  ratingTargetGame: GameEntry | null = null;
  /** Extra sentence after the rating prompt, such as which platform of a grouped card changes. */
  ratingTargetNote = '';
  ratingDraft: GameRating = 3;
  clearRatingOnSave = false;
  imagePickerQuery = '';
  imagePickerResults: string[] = [];
  imagePickerIgdbCoverUrl: string | null = null;
  isImagePickerLoading = false;
  imagePickerError: string | null = null;
  hltbPickerQuery = '';
  hltbPickerResults: HltbMatchCandidate[] = [];
  hltbPickerError: string | null = null;
  hltbPickerTargetGame: GameEntry | null = null;
  reviewPickerQuery = '';
  reviewPickerResults: ReviewMatchCandidate[] = [];
  reviewPickerError: string | null = null;
  reviewPickerTargetGame: GameEntry | null = null;
  pricingPickerQuery = '';
  pricingPickerResults: PriceMatchCandidate[] = [];
  pricingPickerError: string | null = null;
  pricingPickerTargetGame: GameEntry | null = null;
  isEditMetadataModalOpen = false;
  isEditMetadataSaving = false;
  isNotesOpen = false;
  isNotesModalOpen = false;
  isNoteDirty = false;
  isNoteSaving = false;
  noteDraft = '';
  savedNoteValue = '';
  notesEditor: Editor | null = null;
  isDesktopDetailLayout = false;
  isSimilarDiscoveryDetailModalOpen = false;
  isSimilarDiscoveryDetailLoading = false;
  similarDiscoveryDetailErrorMessage = '';
  similarDiscoveryDetail: GameCatalogResult | GameEntry | null = null;
  isSimilarDiscoveryInLibrary = false;
  isSimilarDiscoveryAddLoading = false;
  similarDiscoveryDetailRelatedGames: SimilarDiscoveryGameRow[] = [];
  visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
  isSimilarDiscoveryDetailRelatedLoading = false;
  similarDiscoveryDetailRelatedError = '';
  editMetadataTitle = '';
  editMetadataPlatformIgdbId: number | null = null;
  editMetadataPlatformOptions: GameCatalogPlatformOption[] = [];
  editMetadataCustomCoverPreview: string | null = null;
  editMetadataCustomCoverUrl = '';
  isEditMetadataCustomCoverUrlApplying = false;
  isManualPickerModalOpen = false;
  isManualPickerLoading = false;
  manualPickerQuery = '';
  manualPickerResults: ManualCandidate[] = [];
  manualPickerError: string | null = null;
  manualResolvedUrl: string | null = null;
  manualResolvedRelativePath: string | null = null;
  manualResolvedSource: 'override' | 'fuzzy' | null = null;
  manualCatalogUnavailable = false;
  manualCatalogUnavailableReason: string | null = null;
  isRomPickerModalOpen = false;
  isRomPickerLoading = false;
  romPickerQuery = '';
  romPickerResults: RomCandidate[] = [];
  romPickerError: string | null = null;
  romResolvedUrl: string | null = null;
  romResolvedRelativePath: string | null = null;
  romResolvedSource: 'override' | 'fuzzy' | null = null;
  romCatalogUnavailable = false;
  romCatalogUnavailableReason: string | null = null;
  isEmulatorJsModalOpen = false;
  emulatorJsLaunchUrl: string | null = null;
  detailTextExpanded = {
    summary: false,
    storyline: false,
  };
  fixMatchInitialQuery = '';
  fixMatchInitialPlatformIgdbId: number | null = null;
  selectionModeActive = false;
  isRowActionsPopoverOpen = false;
  rowActionsPopoverEvent: Event | undefined = undefined;
  rowActionsGame: GameEntry | null = null;
  expandedSectionKeys: string[] = [];
  private readonly renderedSectionKeys = new Set<string>();
  selectedGameKeys = new Set<string>();
  private readonly rowCoverUrlByGameKey = new Map<string, string>();
  private readonly detailCoverUrlByGameKey = new Map<string, string>();
  private readonly detailGamePayloadByGameKey = new Map<string, DetailGamePayloadCacheEntry>();
  private readonly rowCoverLoadingGameKeys = new Set<string>();
  private readonly detailCoverLoadingGameKeys = new Set<string>();
  private _displayedGames: GameEntry[] = [];
  private readonly filteringEngine = new GameListFilteringEngine(this.noneTagFilterValue);
  private imagePickerSearchRequestId = 0;
  private similarLibraryLoadRequestId = 0;
  private similarDiscoveryLoadRequestId = 0;
  private similarDiscoveryDetailLoadRequestId = 0;
  private manualResolutionRequestId = 0;
  private romResolutionRequestId = 0;
  private rowActionsSlidingItem: IonItemSliding | null = null;
  private readonly gameShelfService = inject(GameShelfService);
  private readonly popoverController = inject(PopoverController);
  private readonly alertController = inject(AlertController);
  private readonly loadingController = inject(LoadingController);
  private readonly toastController = inject(ToastController);
  private readonly imageCacheService = inject(ImageCacheService);
  private readonly manualService = inject(ManualService);
  private readonly romService = inject(RomService);
  private readonly platformOrderService = inject(PlatformOrderService);
  private readonly platformCustomizationService = inject(PlatformCustomizationService);
  private readonly debugLogService = inject(DebugLogService);
  private readonly layoutModeService = inject(LayoutModeService);
  private readonly timePreferenceService = inject(TimePreferenceService);
  private readonly copySettingsService = inject(CopySettingsService);
  private readonly platformGroupSettingsService = inject(PlatformGroupSettingsService);
  /** A grouped card's matching rows, by the key of the row the card shows. Unset: none. */
  private rowsByCardKey?: ReadonlyMap<string, GameEntry[]>;
  /** A grouped card's shown row with How Long to Beat and review filled from another platform. */
  private metricsByCardKey?: ReadonlyMap<string, GameEntry>;
  /** Row key → the platform whose rating it shows, when a grouped game's platforms share one. */
  private ratingSourceByRowKey?: ReadonlyMap<string, GameEntry>;
  /** Every row of the list, unfiltered, for the detail page's platform switcher. */
  private latestListGames: GameEntry[] = [];
  /** Detail-only lists render no rows, so this keeps `latestListGames` loaded for the page. */
  private detailOnlyListSubscription: Subscription | null = null;
  private detailPlatformGroupCache: {
    games: GameEntry[];
    settings: unknown;
    igdbGameId: string;
    group: DetailPlatformGroup | null;
  } | null = null;
  private readonly pricePreferenceService = inject(PricePreferenceService);
  private readonly gameRowReleaseDateDisplayService = inject(GameRowReleaseDateDisplayService);
  private readonly compatIndicatorDisplayService = inject(CompatIndicatorDisplayService);
  private readonly igdbProxyService = inject(IgdbProxyService);
  private readonly addToLibraryWorkflow = inject(AddToLibraryWorkflowService);
  private isAddPlatformLoading = false;
  private readonly recommendationIgnoreService = inject(RecommendationIgnoreService);
  private readonly instanceId = ++nextGameListInstanceId;
  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly ngZone = inject(NgZone);
  private readonly filters$ = new BehaviorSubject({
    ...DEFAULT_GAME_LIST_FILTERS,
  });
  private readonly listType$ = new BehaviorSubject<ListType | null>(null);
  private readonly searchQuery$ = new BehaviorSubject('');
  private readonly groupBy$ = new BehaviorSubject<GameGroupByField>('none');
  @ViewChild('detailContent') private detailContent?: IonContent;
  @ViewChild(CdkVirtualScrollViewport) private listViewport?: CdkVirtualScrollViewport;
  @ViewChild('externalMetadataProviderSelect')
  private externalMetadataProviderSelect?: IonSelect;
  @ViewChild('gameDetailModal', { read: ElementRef })
  private gameDetailModalRef?: ElementRef<HTMLElement>;
  private readonly recommendationDisplayMetadata = new Map<string, RecommendationDisplayMetadata>();
  private readonly recommendationCatalogCache = new Map<string, GameCatalogResult>();
  private ignoredRecommendationGameIds = new Set<string>();
  private cachedFilteredSimilarDiscoveryGames: SimilarDiscoveryGameRow[] | null = null;
  private cachedSimilarDiscoveryGamesSource: SimilarDiscoveryGameRow[] | null = null;
  private cachedSimilarDiscoveryIgnoredIds: Set<string> | null = null;
  private cachedFilteredSimilarDiscoveryDetailRelatedGames: SimilarDiscoveryGameRow[] | null = null;
  private cachedSimilarDiscoveryDetailRelatedSource: SimilarDiscoveryGameRow[] | null = null;
  private cachedSimilarDiscoveryDetailRelatedIgnoredIds: Set<string> | null = null;
  private imageErrorLogCount = 0;
  private gameDetailFabEntranceFrameId: number | null = null;
  private gameDetailFabEntranceTimeoutId: number | null = null;
  private notesAutosaveTimeoutId: number | null = null;
  private notesAutosaveFailureCount = 0;

  readonly virtualRowHeight = GameListComponent.VIRTUAL_ROW_HEIGHT_PX;
  readonly virtualMinBufferPx =
    GameListComponent.VIRTUAL_ROW_HEIGHT_PX * GameListComponent.VIRTUAL_BUFFER_ROWS;
  readonly virtualMaxBufferPx =
    GameListComponent.VIRTUAL_ROW_HEIGHT_PX * (GameListComponent.VIRTUAL_BUFFER_ROWS * 3);
  readonly canDismissGameDetailModal = async (): Promise<boolean> => this.canDismissNotesGuard();
  readonly canDismissNotesModal = async (): Promise<boolean> => this.canDismissNotesGuard();

  get isMetacriticUpdateLoading(): boolean {
    return this.isReviewUpdateLoading;
  }

  get displayedGames(): GameEntry[] {
    return this._displayedGames;
  }

  set displayedGames(value: GameEntry[]) {
    this._displayedGames = value;
    this.pruneDetailGamePayloadCache(value);
  }

  set isMetacriticUpdateLoading(value: boolean) {
    this.isReviewUpdateLoading = value;
  }

  get isMetacriticPickerModalOpen(): boolean {
    return this.isReviewPickerModalOpen;
  }

  set isMetacriticPickerModalOpen(value: boolean) {
    this.isReviewPickerModalOpen = value;
  }

  get isMetacriticPickerLoading(): boolean {
    return this.isReviewPickerLoading;
  }

  set isMetacriticPickerLoading(value: boolean) {
    this.isReviewPickerLoading = value;
  }

  get hasMetacriticPickerSearched(): boolean {
    return this.hasReviewPickerSearched;
  }

  set hasMetacriticPickerSearched(value: boolean) {
    this.hasReviewPickerSearched = value;
  }

  get metacriticPickerQuery(): string {
    return this.reviewPickerQuery;
  }

  set metacriticPickerQuery(value: string) {
    this.reviewPickerQuery = value;
  }

  get metacriticPickerResults(): ReviewMatchCandidate[] {
    return this.reviewPickerResults;
  }

  set metacriticPickerResults(value: ReviewMatchCandidate[]) {
    this.reviewPickerResults = value;
  }

  get metacriticPickerError(): string | null {
    return this.reviewPickerError;
  }

  set metacriticPickerError(value: string | null) {
    this.reviewPickerError = value;
  }

  get metacriticPickerTargetGame(): GameEntry | null {
    return this.reviewPickerTargetGame;
  }

  set metacriticPickerTargetGame(value: GameEntry | null) {
    this.reviewPickerTargetGame = value;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ('listType' in changes && changes['listType'].currentValue) {
      this.clearDetailGamePayloadCache();
      this.lastCopyLocationOptionsKey = null;
      this.listType$.next(this.listType);
      this.rowReleaseDateDisplay = this.gameRowReleaseDateDisplayService.getPreference(
        this.listType
      );
      const allGames$ = this.gameShelfService.watchList(this.listType).pipe(
        tap((games) => {
          this.latestListGames = games;
          this.platformOptionsChange.emit(this.extractPlatforms(games));
          this.collectionOptionsChange.emit(this.extractCollections(games));
          this.gameTypeOptionsChange.emit(this.extractGameTypes(games));
          this.genreOptionsChange.emit(this.extractGenres(games));
          this.tagOptionsChange.emit(this.extractTags(games));
        })
      );

      this.detailOnlyListSubscription?.unsubscribe();
      this.detailOnlyListSubscription = null;
      if (this.detailOnly) {
        // Nothing subscribes to games$ here; the Platforms section still needs every row.
        this.detailOnlyListSubscription = this.gameShelfService
          .watchList(this.listType)
          .subscribe((games) => {
            this.latestListGames = games;
            this.changeDetectorRef.markForCheck();
          });
      }

      this.games$ = combineLatest([
        allGames$,
        this.filters$,
        this.searchQuery$,
        this.timePreferenceService.timePreference$,
        // The Copies filter depends on which platforms are manual-only. Settings re-emit on every
        // sync, so only an actual change re-filters.
        this.copySettingsService.manualOnlyPlatformIds$.pipe(
          distinctUntilChanged((previous, next) => previous.join(',') === next.join(','))
        ),
        // Grouping choices fold Collection rows into cards; also re-emitted on every sync.
        this.platformGroupSettingsService.settings$.pipe(
          distinctUntilChanged(
            (previous, next) => JSON.stringify(previous) === JSON.stringify(next)
          )
        ),
      ]).pipe(
        switchMap(([games, filters, searchQuery, timePreference, manualOnlyPlatformIds]) => {
          this.emitCopyLocationOptions(games, manualOnlyPlatformIds);
          const pricePreference$ =
            this.listType === 'wishlist' && filters.sortField === 'ptas'
              ? this.pricePreferenceService.pricePreference$
              : of(this.pricePreferenceService.getPricePreference());

          // Releasing soon tiers depend on today's UTC date, so re-sort an idle list at rollover.
          const utcDayChange$ =
            filters.sortField === 'releasingSoon'
              ? watchUtcDayChanges().pipe(startWith(undefined))
              : of(undefined);

          // Release status depends on today's local date, so re-filter an idle list at rollover.
          const localDayChange$ =
            filters.releaseStatus !== 'all'
              ? watchLocalDayChanges().pipe(startWith(undefined))
              : of(undefined);

          return combineLatest([pricePreference$, utcDayChange$, localDayChange$]).pipe(
            map(([pricePreference]) => {
              const filtered = this.applyFiltersAndSort(
                games,
                filters,
                searchQuery,
                timePreference,
                pricePreference
              );
              const view = this.groupIntoCards(
                games,
                filtered,
                filters,
                timePreference,
                pricePreference
              );
              this.rowsByCardKey = view.rowsByCardKey;
              this.metricsByCardKey = view.metricsByCardKey;
              this.ratingSourceByRowKey = view.ratingSourceByRowKey;
              return view.cards;
            })
          );
        }),
        tap((games) => {
          this.displayedGames = games;
          this.syncSelectionWithDisplayedGames();
          this.displayedGamesChange.emit(games);
          this.emitSelectionState();
          this.changeDetectorRef.markForCheck();
        })
      );

      this.groupedView$ = combineLatest([this.games$, this.groupBy$]).pipe(
        map(([games, groupBy]) => {
          const groupedView = this.buildGroupedView(games, groupBy);

          if (groupedView.grouped) {
            this.syncExpandedSectionKeys(groupedView.sections);
          } else if (this.expandedSectionKeys.length > 0) {
            this.expandedSectionKeys = [];
          }

          return groupedView;
        })
      );
    }

    if ('filters' in changes && changes['filters'].currentValue) {
      this.filters$.next(this.normalizeFilters(this.filters));
    }

    if ('searchQuery' in changes) {
      this.searchQuery$.next(this.searchQuery.trim());
    }

    if ('groupBy' in changes) {
      this.groupBy$.next(this.groupBy);
    }
  }

  ngOnDestroy(): void {
    this.detailOnlyListSubscription?.unsubscribe();
    this.cancelGameDetailFabEntrance();
    if (this.notesAutosaveTimeoutId !== null) {
      window.clearTimeout(this.notesAutosaveTimeoutId);
      this.notesAutosaveTimeoutId = null;
    }
    this.notesEditor?.destroy();
    this.notesEditor = null;
  }

  getGameReleaseDateLabel(game: GameEntry): string {
    const date = GameListComponent.parseReleaseDateAsLocalDate(game.releaseDate);

    if (date) {
      if (this.rowReleaseDateDisplay === 'monthYear') {
        return GameListComponent.ROW_MONTH_YEAR_FORMATTER.format(date);
      }

      if (this.rowReleaseDateDisplay === 'fullDate') {
        return this.formatFullReleaseDate(date);
      }
    }

    if (Number.isInteger(game.releaseYear)) {
      return String(game.releaseYear);
    }

    return 'Unknown year';
  }

  private static parseReleaseDateAsLocalDate(releaseDate: unknown): Date | null {
    if (typeof releaseDate !== 'string') {
      return null;
    }

    const trimmed = releaseDate.trim();
    if (trimmed.length < 10) {
      return null;
    }

    const match = GameListComponent.RELEASE_DATE_PREFIX_PATTERN.exec(trimmed.slice(0, 10));
    if (!match) {
      return null;
    }

    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);

    if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || !Number.isFinite(day)) {
      return null;
    }

    const date = new Date(year, monthIndex, day);

    return date.getFullYear() === year && date.getMonth() === monthIndex && date.getDate() === day
      ? date
      : null;
  }

  private formatFullReleaseDate(date: Date): string {
    return GameListComponent.ROW_FULL_DATE_FORMATTER.format(date);
  }

  async moveGame(game: GameEntry): Promise<void> {
    const targetList = this.getOtherListType();
    await this.gameShelfService.moveGame(game.igdbGameId, game.platformIgdbId, targetList);
    await this.presentToast(`Moved to ${this.getListLabel(targetList)}.`);
  }

  async removeGame(game: GameEntry): Promise<void> {
    await this.gameShelfService.removeGame(game.igdbGameId, game.platformIgdbId);
  }

  async moveGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.move_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    // A grouped card holds every matching platform; move them together, like bulk Move.
    const rows = this.getCardRows(game);
    const targetList = this.getOtherListType();
    // Worded before moving: afterwards the moved rows have left this list.
    const message = `Moved ${this.describeGameOnRows(game, rows)} to ${this.getListLabel(targetList)}.${this.describeOtherPlatformsKept(game, rows)}`;
    await this.gameShelfService.moveGamesToList(
      rows.map((row) => ({ igdbGameId: row.igdbGameId, platformIgdbId: row.platformIgdbId })),
      targetList
    );
    await this.presentToast(message);
    await this.popoverController.dismiss();
  }

  async removeGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.remove_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    await this.popoverController.dismiss();
    const rows = this.getCardRows(game);

    const confirmed = await this.confirmDelete({
      header: 'Delete Game',
      message: `Delete ${this.describeGameOnRows(game, rows)}?${this.describeOtherPlatformsKept(game, rows)}`,
      confirmText: 'Delete',
    });

    if (!confirmed) {
      return;
    }

    if (rows.length > 1) {
      await this.gameShelfService.removeGames(
        rows.map((row) => ({ igdbGameId: row.igdbGameId, platformIgdbId: row.platformIgdbId }))
      );
      return;
    }

    await this.removeGame(game);
  }

  async openTagsForGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.tags_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    await this.popoverController.dismiss();
    const rows = this.getCardRows(game);

    if (rows.length > 1) {
      // Like bulk tags: a grouped card's tags go on every platform it holds.
      await this.openBulkTagModal(rows, this.describeGameOnRows(game, rows));
      return;
    }

    await this.openTagsPicker(game);
  }

  async openStatusForGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.status_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    await this.popoverController.dismiss();
    await this.openStatusPicker(game, this.describeShownPlatformOnlyForCard(game));
  }

  async openPriorityForGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.priority_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    await this.popoverController.dismiss();
    await this.openPriorityPicker(game, this.describeShownPlatformOnlyForCard(game));
  }

  async openRatingForGameFromPopover(game: GameEntry): Promise<void> {
    this.debugLogService.trace('game_action.rating_requested', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    await this.popoverController.dismiss();
    const source = this.getRowRatingSource(game);

    this.openRatingPicker(
      source && this.getGameKey(source) !== this.getGameKey(game)
        ? planBorrowedRatingEdit(game, source, (row) => this.getGameDisplayPlatformLabel(row))
        : {
            target: game,
            note: this.describeShownPlatformOnlyForCard(game),
            rating: normalizeGameRating(game.rating),
          }
    );
  }

  getOtherListLabel(): string {
    return this.listType === 'collection' ? 'Wishlist' : 'Collection';
  }

  onGameRowClick(game: GameEntry, fromSimilarDetailSection = false): void {
    const gameKey = this.getGameKey(game);

    if (this.selectionModeActive) {
      if (this.selectedGameKeys.size === 1 && this.selectedGameKeys.has(gameKey)) {
        this.clearSelectionMode();
        return;
      }

      this.toggleGameSelection(gameKey);
      return;
    }

    if (fromSimilarDetailSection) {
      this.openSimilarGameDetail(game);
      return;
    }

    this.openGameDetail(game);
  }

  isGameSelected(gameKey: string): boolean {
    return this.selectedGameKeys.has(gameKey);
  }

  isAllDisplayedSelected(): boolean {
    const selectable = this.getSelectableGames();
    return selectable.length > 0 && this.selectedGameKeys.size === selectable.length;
  }

  clearSelectionMode(): void {
    this.selectionModeActive = false;
    this.selectedGameKeys.clear();
    this.emitSelectionState();
    this.changeDetectorRef.markForCheck();
  }

  activateSelectionMode(): void {
    if (this.selectionModeActive) {
      return;
    }

    this.selectionModeActive = true;
    this.selectedGameKeys.clear();
    this.emitSelectionState();
    this.changeDetectorRef.markForCheck();
  }

  toggleSelectAllDisplayed(): void {
    if (this.displayedGames.length === 0) {
      return;
    }

    if (this.isAllDisplayedSelected()) {
      this.clearSelectionMode();
      return;
    }

    this.selectedGameKeys = new Set(this.getSelectableGames().map((game) => this.getGameKey(game)));
    this.selectionModeActive = true;
    this.emitSelectionState();
    this.changeDetectorRef.markForCheck();
  }

  async deleteSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedGames();
    const selectedRows = this.getSelectedRows();

    if (selectedGames.length === 0) {
      return;
    }

    const countLabel = this.formatGameAndPlatformCount(selectedGames.length, selectedRows.length);
    const confirmed = await this.confirmDelete({
      header: 'Delete Selected Games',
      message: `Delete ${countLabel}?`,
      confirmText: 'Delete',
    });

    if (!confirmed) {
      return;
    }

    await this.gameShelfService.removeGames(
      selectedRows.map((game) => ({
        igdbGameId: game.igdbGameId,
        platformIgdbId: game.platformIgdbId,
      }))
    );
    this.clearSelectionMode();
    await this.presentToast(`${countLabel} deleted.`);
  }

  async exportSelectedGamesToCsv(): Promise<void> {
    // One line per platform, as before grouping.
    const selectedGames = this.getSelectedRows();

    if (selectedGames.length === 0) {
      return;
    }

    try {
      await exportSelectedGamesCsv(selectedGames, {
        listTags: () => this.gameShelfService.listTags(),
      });
      await this.presentToast('CSV export prepared.');
    } catch {
      await this.presentToast('Unable to export CSV.', 'danger');
    }
  }

  async moveSelectedGamesToOtherList(): Promise<void> {
    const selectedGames = this.getSelectedGames();
    const selectedRows = this.getSelectedRows();
    const targetList = this.getOtherListType();

    if (selectedGames.length === 0) {
      return;
    }

    await this.gameShelfService.moveGamesToList(
      selectedRows.map((game) => ({
        igdbGameId: game.igdbGameId,
        platformIgdbId: game.platformIgdbId,
      })),
      targetList
    );
    this.clearSelectionMode();
    await this.presentToast(
      `Moved ${this.formatGameAndPlatformCount(selectedGames.length, selectedRows.length)} to ${this.getListLabel(targetList)}.`
    );
  }

  async setStatusForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedGames();

    if (selectedGames.length === 0) {
      return;
    }

    let nextStatus: GameStatus | null = null;
    this.debugLogService.trace('ui.alert.presented', { type: 'status_select' });
    const alert = await this.alertController.create({
      header: 'Set Status',
      message: `Apply status to ${String(selectedGames.length)} selected game${selectedGames.length === 1 ? '' : 's'}.${this.describeShownPlatformOnly(selectedGames)}`,
      inputs: this.statusOptions.map((option) => ({
        type: 'radio' as const,
        label: option.label,
        value: option.value,
        checked: false,
      })),
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Clear',
          role: 'destructive',
          handler: () => {
            nextStatus = null;
          },
        },
        {
          text: 'Apply',
          role: 'confirm',
          handler: (value: string | null | undefined) => {
            nextStatus = normalizeGameStatus(value);
            // Nothing picked: stay open instead of clearing. Clear is its own button.
            return nextStatus !== null;
          },
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'status_select', role });

    if (role !== 'confirm' && role !== 'destructive') {
      return;
    }

    try {
      await this.gameShelfService.setGameStatusForGames(
        selectedGames.map((game) => ({
          igdbGameId: game.igdbGameId,
          platformIgdbId: game.platformIgdbId,
        })),
        nextStatus
      );
    } catch {
      // Some games may already be updated; the selection stays so the rest can be retried.
      await this.presentToast('Unable to update status for every selected game.', 'danger');
      return;
    }

    const shownOnlyNote = this.describeShownPlatformOnlyToast(selectedGames);
    this.clearSelectionMode();
    await this.presentToast(`Status updated.${shownOnlyNote}`);
  }

  async setPriorityForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedGames();

    if (selectedGames.length === 0) {
      return;
    }

    // Completed and dropped games don't show a priority, so don't store one nobody can see.
    const games = selectedGames.filter((game) => isGamePriorityApplicable(game));
    const skippedCount = selectedGames.length - games.length;

    if (games.length === 0) {
      await this.presentToast("Completed and dropped games can't have a priority.");
      return;
    }

    const choice = await this.presentPriorityAlert(
      `Apply priority to ${String(games.length)} selected game${games.length === 1 ? '' : 's'}.${this.describeShownPlatformOnly(games)}`,
      null,
      'Apply'
    );

    if (choice === undefined) {
      return;
    }

    try {
      await this.gameShelfService.setGamePriorityForGames(
        games.map((game) => ({
          igdbGameId: game.igdbGameId,
          platformIgdbId: game.platformIgdbId,
        })),
        choice
      );
    } catch {
      // Some games may already be updated; the selection stays so the rest can be retried.
      await this.presentToast('Unable to update priority for every selected game.', 'danger');
      return;
    }

    const shownOnlyNote = this.describeShownPlatformOnlyToast(games);
    this.clearSelectionMode();
    await this.presentToast(
      skippedCount > 0
        ? `Priority updated. Skipped ${String(skippedCount)} completed or dropped.${shownOnlyNote}`
        : `Priority updated.${shownOnlyNote}`
    );
  }

  /** Adds or removes manual copies at the chosen locations on the selected Collection games. */
  async setCopiesForSelectedGames(): Promise<void> {
    // Every platform of a grouped card: each one only takes locations that cover it.
    const games = this.getSelectedRows().filter((game) => game.listType === 'collection');

    if (games.length === 0) {
      return;
    }

    const locations = this.copySettingsService
      .getLocations()
      .filter((location) =>
        games.some((game) => locationFitsPlatform(location, effectivePlatformIgdbId(game)))
      );

    if (locations.length === 0) {
      await this.presentToast(
        'No copy location covers these platforms. Add one in Settings → Copies.'
      );
      return;
    }

    this.debugLogService.trace('ui.alert.presented', { type: 'copies_select' });
    const alert = await this.alertController.create({
      header: 'Set Copies',
      message: `Add or remove copies on ${String(games.length)} selected game${games.length === 1 ? '' : 's'}. Each game only uses locations that cover its platform.`,
      inputs: locations.map((location) => ({
        type: 'checkbox' as const,
        label: location.name,
        value: location.id,
      })),
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        { text: 'Remove', role: 'remove' },
        { text: 'Add', role: 'add' },
      ],
    });
    await alert.present();
    const { role, data } = await alert.onDidDismiss<{ values?: unknown }>();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'copies_select', role });

    const locationIds = new Set(
      Array.isArray(data?.values)
        ? data.values.filter((value): value is string => typeof value === 'string')
        : []
    );

    if ((role !== 'add' && role !== 'remove') || locationIds.size === 0) {
      return;
    }

    const chosen = locations.filter((location) => locationIds.has(location.id));
    const changes = games.flatMap((game) =>
      chosen
        .filter((location) => locationFitsPlatform(location, effectivePlatformIgdbId(game)))
        .map((location) => ({
          igdbGameId: game.igdbGameId,
          platformIgdbId: game.platformIgdbId,
          locationId: location.id,
        }))
    );
    const changedGameKeys = new Set(
      changes.map((change) => `${change.igdbGameId}::${String(change.platformIgdbId)}`)
    );
    const skippedCount = games.length - changedGameKeys.size;

    if (changes.length === 0) {
      await this.presentToast('None of the chosen locations cover these platforms.');
      return;
    }

    try {
      await this.gameShelfService.setGameCopyForGames(changes, role === 'add');
    } catch {
      // Some games may already be updated; the selection stays so the rest can be retried.
      await this.presentToast('Unable to update copies for every selected game.', 'danger');
      return;
    }

    this.clearSelectionMode();
    await this.presentToast(
      skippedCount > 0
        ? `Copies updated. Skipped ${String(skippedCount)} that no chosen location covers.`
        : 'Copies updated.'
    );
  }

  async setTagsForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedGames();

    if (selectedGames.length === 0) {
      return;
    }

    const selectedRows = this.getSelectedRows();
    await this.openBulkTagModal(
      selectedRows,
      `${this.formatGameAndPlatformCount(selectedGames.length, selectedRows.length)} selected`
    );
  }

  /** Opens the tag picker on several platform rows; `subject` names them in its hint. */
  private async openBulkTagModal(rows: GameEntry[], subject: string): Promise<void> {
    const tags = await this.gameShelfService.listTags();

    if (tags.length === 0) {
      await this.presentToast('Create a tag first from the Tags page.');
      return;
    }

    if (this.isBulkTagApplying) {
      await this.presentToast('Tags are still updating. Please wait a moment.', 'warning');
      return;
    }

    this.bulkTagModalTags = tags;
    this.bulkTagModalGames = rows;
    this.bulkTagModalSubject = subject;
    this.isBulkTagModalOpen = true;
    this.debugLogService.trace('modal.bulk_tags.opened', { gameCount: rows.length });
    this.changeDetectorRef.markForCheck();
  }

  closeBulkTagModal(): void {
    // Stays up until a running update finishes, so the list can't change underneath it.
    if (!this.isBulkTagModalOpen || this.isBulkTagApplying) {
      return;
    }

    this.hideBulkTagModal();
  }

  /** Closes even during an update, which carries on: a left page could not close it later. */
  closeBulkTagModalOnLeave(): void {
    if (this.isBulkTagModalOpen) {
      this.hideBulkTagModal();
      // Render now: Ionic stops change detection on the page before the next scheduled pass.
      this.changeDetectorRef.detectChanges();
    }
  }

  private hideBulkTagModal(): void {
    this.isBulkTagModalOpen = false;
    this.debugLogService.trace('modal.bulk_tags.closed');
    this.changeDetectorRef.markForCheck();
  }

  async applyBulkTagChanges(changes: TagChanges): Promise<void> {
    if (this.isBulkTagApplying) {
      return;
    }

    let updatedCount: number;
    this.isBulkTagApplying = true;
    this.debugLogService.trace('modal.bulk_tags.apply', { ...changes });

    try {
      updatedCount = await this.gameShelfService.updateGameTagsForGames(
        this.bulkTagModalGames.map((game) => ({
          igdbGameId: game.igdbGameId,
          platformIgdbId: game.platformIgdbId,
        })),
        changes
      );
    } catch {
      // The picker stays open with its picks: applying again only touches the games left.
      this.isBulkTagApplying = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update tags for every selected game.', 'danger');
      return;
    }

    this.isBulkTagApplying = false;
    this.closeBulkTagModal();
    this.clearSelectionMode();
    await this.presentToast(updatedCount > 0 ? 'Tags updated.' : 'No games needed updating.');
  }

  async refreshMetadataForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedRows();

    if (selectedGames.length === 0) {
      return;
    }

    const results = await this.runBulkAction(
      selectedGames,
      {
        loadingPrefix: 'Refreshing metadata',
        concurrency: GameListComponent.BULK_METADATA_CONCURRENCY,
        interItemDelayMs: 0,
      },
      (game) => this.gameShelfService.refreshGameMetadata(game.igdbGameId, game.platformIgdbId)
    );
    const updatedCount = results.filter((result) => result.ok).length;
    const failedCount = results.length - updatedCount;
    const failedRateLimitCount = results.filter(
      (result) => !result.ok && result.errorReason === 'rate_limit'
    ).length;
    const failedNonRateLimitCount = results.filter(
      (result) => !result.ok && result.errorReason !== 'rate_limit'
    ).length;

    this.clearSelectionMode();

    if (updatedCount > 0) {
      await this.presentToast(
        `Refreshed metadata for ${String(updatedCount)} game${updatedCount === 1 ? '' : 's'}.`
      );
    }

    if (failedNonRateLimitCount > 0) {
      await this.presentToast(
        `Unable to refresh metadata for ${String(failedNonRateLimitCount)} game${failedNonRateLimitCount === 1 ? '' : 's'}.`,
        'danger'
      );
      return;
    }

    if (failedRateLimitCount > 0) {
      await this.presentToast(
        `Rate limited for ${String(failedRateLimitCount)} game${failedRateLimitCount === 1 ? '' : 's'} after retries. Try again shortly.`,
        'warning'
      );
      return;
    }

    if (failedCount > 0) {
      await this.presentToast('Unable to refresh metadata for selected games.', 'danger');
    }
  }

  async updateHltbForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedRows();

    if (selectedGames.length === 0) {
      return;
    }

    const results = await this.runBulkAction(
      selectedGames,
      {
        loadingPrefix: 'Updating HLTB data',
        concurrency: GameListComponent.BULK_HLTB_CONCURRENCY,
        interItemDelayMs: GameListComponent.BULK_HLTB_INTER_ITEM_DELAY_MS,
        itemTimeoutMs: GameListComponent.BULK_HLTB_ITEM_TIMEOUT_MS,
      },
      (game) =>
        this.gameShelfService.refreshGameCompletionTimes(game.igdbGameId, game.platformIgdbId)
    );
    const failedCount = results.filter((result) => !result.ok).length;
    const succeededCount = results.length - failedCount;
    const matchedCount = results.filter(
      (result) => result.ok && result.value && hasHltbData(result.value)
    ).length;

    this.clearSelectionMode();

    if (matchedCount === 0 && failedCount === 0) {
      await this.presentToast('No HLTB matches found for selected games.', 'warning');
    } else if (succeededCount > 0) {
      await this.presentToast(
        `Updated HLTB data for ${String(succeededCount)} game${succeededCount === 1 ? '' : 's'}.`
      );
    }

    if (failedCount > 0) {
      await this.presentToast(
        `Unable to update HLTB data for ${String(failedCount)} selected game${failedCount === 1 ? '' : 's'}.`,
        'danger'
      );
    }
  }

  async updateReviewForSelectedGames(): Promise<void> {
    const selectedGames = this.getSelectedRows();

    if (selectedGames.length === 0) {
      return;
    }

    const results = await this.runBulkAction(
      selectedGames,
      {
        loadingPrefix: 'Updating review data',
        concurrency: GameListComponent.BULK_METACRITIC_CONCURRENCY,
        interItemDelayMs: GameListComponent.BULK_METACRITIC_INTER_ITEM_DELAY_MS,
        itemTimeoutMs: GameListComponent.BULK_METACRITIC_ITEM_TIMEOUT_MS,
      },
      (game) =>
        this.gameShelfService.refreshGameMetacriticScore(game.igdbGameId, game.platformIgdbId)
    );
    const failedCount = results.filter((result) => !result.ok).length;
    const succeededCount = results.length - failedCount;
    const matchedCount = results.filter(
      (result) => result.ok && result.value && hasReviewData(result.value)
    ).length;

    this.clearSelectionMode();

    if (matchedCount === 0 && failedCount === 0) {
      await this.presentToast('No review matches found for selected games.', 'warning');
    } else if (succeededCount > 0) {
      await this.presentToast(
        `Updated review data for ${String(succeededCount)} game${succeededCount === 1 ? '' : 's'}.`
      );
    }

    if (failedCount > 0) {
      await this.presentToast(
        `Unable to update review data for ${String(failedCount)} selected game${failedCount === 1 ? '' : 's'}.`,
        'danger'
      );
    }
  }

  async updateMetacriticForSelectedGames(): Promise<void> {
    await this.updateReviewForSelectedGames();
  }

  async updatePricingForSelectedGames(): Promise<void> {
    if (this.listType !== 'wishlist') {
      return;
    }
    const selectedGames = this.getSelectedGames().filter((game) =>
      this.gameShelfService.isPricingSupportedPlatform(game.platformIgdbId)
    );

    if (selectedGames.length === 0) {
      return;
    }

    const results = await this.runBulkAction(
      selectedGames,
      {
        loadingPrefix: 'Updating pricing',
        concurrency: GameListComponent.BULK_PRICING_CONCURRENCY,
        interItemDelayMs: 0,
      },
      (game) => this.refreshPricingForBulkGame(game)
    );
    const failedCount = results.filter((result) => !result.ok).length;
    const updatedCount = results.filter((result) => result.ok).length;

    this.clearSelectionMode();

    if (updatedCount > 0) {
      await this.presentToast(
        `Updated pricing for ${String(updatedCount)} game${updatedCount === 1 ? '' : 's'}.`
      );
    }

    if (failedCount > 0) {
      await this.presentToast(
        `Unable to update pricing for ${String(failedCount)} selected game${failedCount === 1 ? '' : 's'}.`,
        'danger'
      );
    }
  }

  openGameDetail(game: GameEntry): void {
    if (this.shouldBlockDetailNavigationForUnsavedNotes()) {
      void this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    this.detailNavigationStack = [];
    this.openGameDetailInternal(game);
  }

  /**
   * True while a modal stacked on the detail acts on `selectedGame` (editors,
   * pickers, fix match). Opening another game's detail then would retarget that
   * modal's pending save to the new game. The bulk tag picker counts too: the
   * detail would cover it and its unapplied picks.
   */
  get hasSelectedGameModalOpen(): boolean {
    return (
      this.isEditMetadataModalOpen ||
      this.isEditMetadataSaving ||
      this.isFixMatchModalOpen ||
      this.isImagePickerModalOpen ||
      this.isHltbPickerModalOpen ||
      this.isReviewPickerModalOpen ||
      this.isPricingPickerModalOpen ||
      this.isManualPickerModalOpen ||
      this.isRomPickerModalOpen ||
      this.isExternalMetadataModalOpen ||
      this.isEmulatorJsModalOpen ||
      this.isNotesModalOpen ||
      this.isBulkTagModalOpen
    );
  }

  /**
   * True while opening another game's detail would retarget pending work on
   * `selectedGame`: a stacked modal (see `hasSelectedGameModalOpen`) or any
   * presented alert/popover — e.g. the detail's Status select or a tags/rating
   * picker, whose confirm handlers act on `selectedGame`.
   */
  async isSelectedGameBusy(): Promise<boolean> {
    if (this.hasSelectedGameModalOpen) {
      return true;
    }

    const [alert, popover] = await Promise.all([
      this.alertController.getTop(),
      this.popoverController.getTop(),
    ]);
    return alert !== undefined || popover !== undefined;
  }

  goBackInDetailNavigation(): void {
    if (this.shouldBlockDetailNavigationForUnsavedNotes()) {
      void this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    if (this.isSimilarDiscoveryDetailModalOpen) {
      this.closeSimilarDiscoveryDetailModal();
      this.scrollDetailToTop();
      return;
    }

    const previous = this.detailNavigationStack.pop();

    if (!previous) {
      return;
    }

    this.openGameDetailInternal(previous);
  }

  get shouldShowNotesShortcut(): boolean {
    return (
      this.listType === 'collection' &&
      this.selectedGame !== null &&
      !this.isSimilarDiscoveryDetailModalOpen
    );
  }

  get detailPrimaryPaneContentId(): string {
    return `game-detail-primary-content-${this.listType}-${String(this.instanceId)}`;
  }

  get detailModalTitle(): string {
    if (this.isSimilarDiscoveryDetailModalOpen && this.similarDiscoveryDetail) {
      const title =
        typeof this.similarDiscoveryDetail.title === 'string'
          ? this.similarDiscoveryDetail.title.trim()
          : '';
      return title.length > 0 ? title : 'Game Details';
    }

    return (this.selectedGame ? this.getGameDisplayTitle(this.selectedGame) : '') || 'Game Details';
  }

  get shouldShowDetailBackButton(): boolean {
    return this.detailNavigationStack.length > 0 || this.isSimilarDiscoveryDetailModalOpen;
  }

  get notesMenuId(): string {
    return `detail-notes-menu-${this.listType}-${String(this.instanceId)}`;
  }

  get notesEditorInstance(): Editor {
    this.ensureNotesEditor();
    if (!this.notesEditor) {
      throw new Error('Notes editor unavailable.');
    }
    return this.notesEditor;
  }

  openNotesEditor(): void {
    if (!this.selectedGame || this.listType !== 'collection') {
      return;
    }

    this.savedNoteValue = this.normalizeNotesValue(this.selectedGame.notes);
    this.noteDraft = this.savedNoteValue;
    this.notesAutosaveFailureCount = 0;
    this.ensureNotesEditor();
    this.notesEditor?.commands.setContent(toNotesEditorContent(this.savedNoteValue), {
      emitUpdate: false,
    });
    this.isNoteDirty = false;
    this.isNotesOpen = true;
    if (!this.isDesktopDetailLayout) {
      this.debugLogService.trace('modal.notes.opened', {
        igdbGameId: this.selectedGame.igdbGameId,
        platformIgdbId: this.selectedGame.platformIgdbId,
        title: this.selectedGame.title,
      });
    }
    this.isNotesModalOpen = !this.isDesktopDetailLayout;
    this.changeDetectorRef.markForCheck();
  }

  async closeNotesEditor(): Promise<void> {
    if (this.isNoteSaving) {
      await this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    if (this.isNoteDirty) {
      if (await this.confirmDiscardPausedNotes()) {
        this.resetNotesToLastSaved();
      } else {
        await this.presentToast(
          'Notes have unsaved changes. Please wait for auto-save.',
          'warning'
        );
        return;
      }
    }

    this.isNotesOpen = false;
    this.isNotesModalOpen = false;
    this.changeDetectorRef.markForCheck();
  }

  onNotesModalDidDismiss(): void {
    this.debugLogService.trace('modal.notes.did_dismiss');
    this.isNotesModalOpen = false;
    this.isNotesOpen = false;
    this.changeDetectorRef.markForCheck();
  }

  getNotesToolbarButtonFill(action: NotesToolbarAction): 'solid' | 'outline' {
    return this.isNotesToolbarActionActive(action) ? 'solid' : 'outline';
  }

  applyNotesToolbar(action: NotesToolbarAction): void {
    const editor = this.notesEditor;

    if (!editor) {
      return;
    }
    const chain = editor.chain().focus();

    if (action === 'bold') {
      chain.toggleBold().run();
      return;
    }

    if (action === 'italic') {
      chain.toggleItalic().run();
      return;
    }

    if (action === 'underline') {
      chain.toggleUnderline().run();
      return;
    }

    if (action === 'bullet') {
      chain.toggleBulletList().run();
      return;
    }

    if (action === 'number') {
      chain.toggleOrderedList().run();
      return;
    }

    if (action === 'check') {
      chain.toggleTaskList().run();
      return;
    }

    if (editor.isActive('details')) {
      chain.unsetDetails().run();
      return;
    }

    chain.setDetails().run();
  }

  private isNotesToolbarActionActive(action: NotesToolbarAction): boolean {
    const editor = this.notesEditor;

    if (!editor) {
      return false;
    }

    if (action === 'bold') {
      return editor.isActive('bold');
    }

    if (action === 'italic') {
      return editor.isActive('italic');
    }

    if (action === 'underline') {
      return editor.isActive('underline');
    }

    if (action === 'bullet') {
      return editor.isActive('bulletList');
    }

    if (action === 'number') {
      return editor.isActive('orderedList');
    }

    if (action === 'check') {
      return editor.isActive('taskList');
    }

    return editor.isActive('details');
  }

  private openSimilarGameDetail(game: GameEntry): void {
    if (!this.selectedGame) {
      this.openGameDetail(game);
      return;
    }

    if (this.getGameKey(this.selectedGame) === this.getGameKey(game)) {
      return;
    }

    if (this.shouldBlockDetailNavigationForUnsavedNotes()) {
      void this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    this.detailNavigationStack.push(this.selectedGame);
    this.openGameDetailInternal(game);
  }

  private openGameDetailInternal(game: GameEntry): void {
    this.logManualDebug('detail.open', {
      gameKey: this.getGameKey(game),
      gameTitle: this.getGameDisplayTitle(game),
      listType: this.listType,
      isDesktopDetailLayout: this.isDesktopDetailLayout,
    });

    const keepDesktopNotesPaneOpen = this.isDesktopDetailLayout && this.isNotesOpen;
    this.selectedGame = game;
    this.debugLogService.trace('modal.game_detail.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isGameDetailModalOpen = true;
    this.cancelGameDetailFabEntrance();
    this.isGameDetailFabVisible = false;
    this.isGameDetailFabEntered = false;
    this.isVideosModalOpen = false;
    this.isWebsitesModalOpen = false;
    this.resetNoteEditorState();
    if (keepDesktopNotesPaneOpen && this.listType === 'collection') {
      this.savedNoteValue = this.normalizeNotesValue(game.notes);
      this.noteDraft = this.savedNoteValue;
      this.notesEditor?.commands.setContent(toNotesEditorContent(this.savedNoteValue), {
        emitUpdate: false,
      });
      this.isNoteDirty = false;
      this.isNotesOpen = true;
    }
    this.resetDetailTextExpansion();
    this.similarDetailMode = 'library';
    this.isSimilarDiscoveryDetailModalOpen = false;
    this.isSimilarDiscoveryDetailLoading = false;
    this.similarDiscoveryDetailErrorMessage = '';
    this.similarDiscoveryDetail = null;
    this.isSimilarDiscoveryInLibrary = false;
    this.isSimilarDiscoveryAddLoading = false;
    this.similarDiscoveryDetailRelatedGames = [];
    this.visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryDetailRelatedLoading = false;
    this.similarDiscoveryDetailRelatedError = '';
    this.visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
    this.similarDiscoveryGames = [];
    this.visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryGamesLoading = false;
    this.resetImagePickerState();
    this.resetReviewPickerState();
    this.resetPricingPickerState();
    this.resetManualPickerState();
    this.resetRomPickerState();
    this.changeDetectorRef.markForCheck();
    void this.loadDetailCoverUrl(game);
    void this.loadSimilarLibraryGamesForDetail(game);
    void this.resolveManualForGame(game);
    void this.resolveRomForGame(game);
    this.logManualDebug('detail.open.manual_resolution_queued', {
      gameKey: this.getGameKey(game),
    });
    this.scrollDetailToTop();
  }

  private scrollDetailToTop(): void {
    window.requestAnimationFrame(() => {
      void this.detailContent?.scrollToTop(0);
    });
  }

  async closeGameDetailModal(): Promise<void> {
    if (this.isNoteSaving) {
      await this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    if (this.isNoteDirty) {
      if (await this.confirmDiscardPausedNotes()) {
        this.resetNotesToLastSaved();
      } else {
        await this.presentToast(
          'Notes have unsaved changes. Please wait for auto-save.',
          'warning'
        );
        return;
      }
    }

    this.closeGameDetailModalInternal();
  }

  private closeGameDetailModalInternal(): void {
    if (this.detailOnly) {
      // No list prunes the cache here: it would keep every game opened for the page's life.
      this.clearDetailGamePayloadCache();
    }
    this.cancelGameDetailFabEntrance();
    this.isGameDetailModalOpen = false;
    this.isGameDetailFabVisible = false;
    this.isGameDetailFabEntered = false;
    this.isImagePickerModalOpen = false;
    this.isHltbPickerModalOpen = false;
    this.isPricingPickerModalOpen = false;
    this.isEditMetadataModalOpen = false;
    this.isEditMetadataSaving = false;
    this.isManualPickerModalOpen = false;
    this.isRomPickerModalOpen = false;
    this.isNotesOpen = false;
    this.isNotesModalOpen = false;
    this.isVideosModalOpen = false;
    this.isWebsitesModalOpen = false;
    this.selectedGame = null;
    this.detailNavigationStack = [];
    this.similarDetailMode = 'library';
    this.isSimilarDiscoveryDetailModalOpen = false;
    this.isSimilarDiscoveryDetailLoading = false;
    this.similarDiscoveryDetailErrorMessage = '';
    this.similarDiscoveryDetail = null;
    this.isSimilarDiscoveryInLibrary = false;
    this.isSimilarDiscoveryAddLoading = false;
    this.similarDiscoveryDetailRelatedGames = [];
    this.visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryDetailRelatedLoading = false;
    this.similarDiscoveryDetailRelatedError = '';
    this.similarLibraryGames = [];
    this.visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
    this.isSimilarLibraryGamesLoading = false;
    this.similarDiscoveryGames = [];
    this.visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryGamesLoading = false;
    this.similarLibraryLoadRequestId += 1;
    this.similarDiscoveryLoadRequestId += 1;
    this.similarDiscoveryDetailLoadRequestId += 1;
    this.manualResolutionRequestId += 1;
    this.resetDetailTextExpansion();
    this.resetImagePickerState();
    this.resetHltbPickerState();
    this.resetReviewPickerState();
    this.resetPricingPickerState();
    this.resetManualPickerState();
    this.resetRomPickerState();
    this.resetNoteEditorState();
    this.editMetadataTitle = '';
    this.editMetadataPlatformIgdbId = null;
    this.editMetadataPlatformOptions = [];
    this.editMetadataCustomCoverUrl = '';
    this.changeDetectorRef.markForCheck();
  }

  onGameDetailModalDidPresent(): void {
    this.debugLogService.trace('modal.game_detail.did_present', {
      igdbGameId: this.selectedGame?.igdbGameId,
      platformIgdbId: this.selectedGame?.platformIgdbId,
      title: this.selectedGame?.title,
    });
    this.cancelGameDetailFabEntrance();
    this.isGameDetailFabVisible = true;
    this.isGameDetailFabEntered = false;
    this.changeDetectorRef.markForCheck();

    if (this.shouldReduceMotion()) {
      this.isGameDetailFabEntered = true;
      this.changeDetectorRef.markForCheck();
      return;
    }

    this.gameDetailFabEntranceFrameId = window.requestAnimationFrame(() => {
      this.gameDetailFabEntranceFrameId = null;
      this.gameDetailFabEntranceTimeoutId = window.setTimeout(() => {
        this.gameDetailFabEntranceTimeoutId = null;
        this.isGameDetailFabEntered = true;
        this.changeDetectorRef.markForCheck();
      }, GameListComponent.GAME_DETAIL_FAB_ENTRANCE_DELAY_MS);
    });
  }

  onGameDetailModalDidDismiss(): void {
    this.debugLogService.trace('modal.game_detail.did_dismiss', {
      igdbGameId: this.selectedGame?.igdbGameId,
      platformIgdbId: this.selectedGame?.platformIgdbId,
      title: this.selectedGame?.title,
    });
    this.closeGameDetailModalInternal();
  }

  private cancelGameDetailFabEntrance(): void {
    if (this.gameDetailFabEntranceFrameId !== null) {
      window.cancelAnimationFrame(this.gameDetailFabEntranceFrameId);
      this.gameDetailFabEntranceFrameId = null;
    }

    if (this.gameDetailFabEntranceTimeoutId !== null) {
      window.clearTimeout(this.gameDetailFabEntranceTimeoutId);
      this.gameDetailFabEntranceTimeoutId = null;
    }
  }

  private shouldReduceMotion(): boolean {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    return false;
  }

  isDetailTextExpanded(field: 'summary' | 'storyline'): boolean {
    return this.detailTextExpanded[field];
  }

  toggleDetailText(field: 'summary' | 'storyline'): void {
    this.detailTextExpanded[field] = !this.detailTextExpanded[field];
    this.changeDetectorRef.markForCheck();
  }

  scrollToTop(): void {
    this.listViewport?.scrollToIndex(0, 'smooth');
  }

  shouldShowDetailTextToggle(value: string | null | undefined): boolean {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized.length > 260;
  }

  onSeriesItemClick(game: GameEntry): void {
    void this.openMetadataFilterSelection(
      'series',
      getMetadataSelectionValues(game, 'series'),
      getMetadataSelectionTitle('series')
    );
  }

  onDeveloperItemClick(game: GameEntry): void {
    void this.openMetadataFilterSelection(
      'developer',
      getMetadataSelectionValues(game, 'developer'),
      getMetadataSelectionTitle('developer')
    );
  }

  onFranchiseItemClick(game: GameEntry): void {
    void this.openMetadataFilterSelection(
      'franchise',
      getMetadataSelectionValues(game, 'franchise'),
      getMetadataSelectionTitle('franchise')
    );
  }

  onPublisherItemClick(game: GameEntry): void {
    void this.openMetadataFilterSelection(
      'publisher',
      getMetadataSelectionValues(game, 'publisher'),
      getMetadataSelectionTitle('publisher')
    );
  }

  onGenreItemClick(game: GameEntry): void {
    void this.openMetadataFilterSelection(
      'genre',
      getMetadataSelectionValues(game, 'genre'),
      getMetadataSelectionTitle('genre')
    );
  }

  onDetailDeveloperClick(): void {
    if (this.selectedGame) {
      this.onDeveloperItemClick(this.selectedGame);
    }
  }

  onDetailSeriesClick(): void {
    if (this.selectedGame) {
      this.onSeriesItemClick(this.selectedGame);
    }
  }

  onDetailFranchiseClick(): void {
    if (this.selectedGame) {
      this.onFranchiseItemClick(this.selectedGame);
    }
  }

  onDetailPublisherClick(): void {
    if (this.selectedGame) {
      this.onPublisherItemClick(this.selectedGame);
    }
  }

  onDetailGenreClick(): void {
    if (this.selectedGame) {
      this.onGenreItemClick(this.selectedGame);
    }
  }

  getDetailGamePayload(game: GameEntry): GameCatalogResult {
    const gameKey = this.getGameKey(game);
    const cached = this.detailGamePayloadByGameKey.get(gameKey);
    const displayPlatform = this.getGameDisplayPlatform(game);
    const displayTitle = this.getGameDisplayTitle(game);
    const coverUrl = this.getDetailCoverUrl(game);

    if (
      cached &&
      cached.game === game &&
      cached.coverUrl === coverUrl &&
      cached.displayTitle === displayTitle &&
      cached.platformName === displayPlatform.name &&
      cached.platformIgdbId === displayPlatform.igdbId
    ) {
      return cached.payload;
    }

    const payload: GameCatalogResult = {
      ...game,
      title: displayTitle,
      coverUrl,
      platforms: [displayPlatform.name],
      platform: displayPlatform.name,
      platformOptions: [{ id: displayPlatform.igdbId, name: displayPlatform.name }],
    };

    this.detailGamePayloadByGameKey.set(gameKey, {
      game,
      coverUrl,
      displayTitle,
      platformName: displayPlatform.name,
      platformIgdbId: displayPlatform.igdbId,
      payload,
    });

    return payload;
  }

  closeRatingModal(): void {
    this.isRatingModalOpen = false;
    this.ratingTargetGame = null;
    this.ratingDraft = 3;
    this.clearRatingOnSave = false;
    this.changeDetectorRef.markForCheck();
  }

  onRatingRangeChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: number | null }>;
    const rawValue = customEvent.detail.value;
    const snappedValue =
      typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? Math.round(rawValue * 2) / 2
        : rawValue;
    const normalized = normalizeGameRating(snappedValue);

    if (normalized !== null) {
      this.ratingDraft = normalized;
      this.clearRatingOnSave = false;
    }
  }

  readonly formatRatingPin = (value: number): string => {
    return this.formatRatingValue(Math.round(value * 2) / 2);
  };

  formatRatingValue(value: number): string {
    return value.toFixed(1).replace(/\.0$/, '');
  }

  markRatingForClear(): void {
    this.clearRatingOnSave = true;
  }

  async saveRatingFromModal(): Promise<void> {
    if (!this.ratingTargetGame) {
      return;
    }

    const target = this.ratingTargetGame;
    const nextRating = this.clearRatingOnSave ? null : this.ratingDraft;

    try {
      const updated = await this.gameShelfService.setGameRating(
        target.igdbGameId,
        target.platformIgdbId,
        nextRating
      );

      if (this.selectedGame && this.getGameKey(this.selectedGame) === this.getGameKey(updated)) {
        this.selectedGame = updated;
      }

      await this.presentToast('Game rating updated.');
      this.closeRatingModal();
    } catch {
      await this.presentToast('Unable to update game rating.', 'danger');
    }
  }

  getDetailActionsTriggerId(): string {
    return `game-detail-actions-trigger-${this.listType}-${String(this.instanceId)}`;
  }

  get gameDetailModalElement(): HTMLElement | undefined {
    return this.gameDetailModalRef?.nativeElement;
  }

  getDetailActionsPopoverId(): string {
    return `game-detail-actions-popover-${this.listType}-${String(this.instanceId)}`;
  }

  trackByExternalId(_: number, game: GameEntry): string {
    return `${game.igdbGameId}::${String(game.platformIgdbId)}`;
  }

  trackBySectionKey(_: number, section: GameGroupSection): string {
    return section.key;
  }

  onGroupedAccordionChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | string[] | null }>;
    const rawValue = customEvent.detail.value;

    if (Array.isArray(rawValue)) {
      this.expandedSectionKeys = rawValue
        .filter((value) => typeof value === 'string')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      this.markExpandedSectionsAsRendered(this.expandedSectionKeys);
      this.changeDetectorRef.markForCheck();
      return;
    }

    if (typeof rawValue === 'string' && rawValue.trim().length > 0) {
      this.expandedSectionKeys = [rawValue.trim()];
      this.markExpandedSectionsAsRendered(this.expandedSectionKeys);
      this.changeDetectorRef.markForCheck();
      return;
    }

    this.expandedSectionKeys = [];
    this.changeDetectorRef.markForCheck();
  }

  isSectionRendered(sectionKey: string): boolean {
    const normalized = sectionKey.trim();
    return normalized.length > 0 && this.renderedSectionKeys.has(normalized);
  }

  onImageError(event: Event, game?: GameEntry): void {
    const target = event.target;

    if (target instanceof HTMLImageElement) {
      if (this.imageErrorLogCount < GameListComponent.IMAGE_ERROR_LOG_LIMIT) {
        this.imageErrorLogCount += 1;
        this.debugLogService.warn('game_row_image_error', {
          gameKey: game ? this.getGameKey(game) : null,
          igdbGameId: game?.igdbGameId ?? null,
          platformIgdbId: game?.platformIgdbId ?? null,
          attemptedSrc: target.currentSrc || target.src || null,
        });
      }
      target.src = 'assets/icon/placeholder.png';
    }
  }

  async uploadCustomImageFromEditMetadata(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    if (!isNativePlatform()) {
      await this.pickAndApplyCustomCover(() => pickImageFromPhotoLibrary());
      return;
    }

    this.debugLogService.trace('ui.alert.presented', { type: 'image_source_select' });
    const alert = await this.alertController.create({
      header: 'Choose Image Source',
      buttons: [
        {
          text: 'Photo Library',
          handler: () => {
            this.debugLogService.trace('ui.alert.dismissed', {
              type: 'image_source_select',
              role: 'photo_library',
            });
            void this.pickAndApplyCustomCoverFromLibrary();
          },
        },
        {
          text: 'Browse Files',
          handler: () => {
            this.debugLogService.trace('ui.alert.dismissed', {
              type: 'image_source_select',
              role: 'browse_files',
            });
            void this.pickAndApplyCustomCoverFromFiles();
          },
        },
        {
          text: 'Cancel',
          role: 'cancel',
          handler: () => {
            this.debugLogService.trace('ui.alert.dismissed', {
              type: 'image_source_select',
              role: 'cancel',
            });
          },
        },
      ],
    });

    await alert.present();
  }

  onEditMetadataCustomCoverUrlChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    this.editMetadataCustomCoverUrl = customEvent.detail.value ?? '';
  }

  /** Saves a pasted http(s) image URL as the custom cover, the same way the box art picker does. */
  async applyCustomImageUrlFromEditMetadata(): Promise<void> {
    const game = this.selectedGame;

    if (!game || this.isEditMetadataCustomCoverUrlApplying) {
      return;
    }

    const raw = this.editMetadataCustomCoverUrl.trim();
    const url = /^https?:\/\//i.test(raw) ? sanitizeExternalHttpUrlString(raw) : null;

    if (url === null) {
      await this.presentToast('Enter a valid http or https image URL.', 'danger');
      return;
    }

    this.isEditMetadataCustomCoverUrlApplying = true;

    try {
      const updated = await this.gameShelfService.setGameCustomCover(
        game.igdbGameId,
        game.platformIgdbId,
        url
      );
      this.applyUpdatedGame(updated, { refreshCover: true });
      this.editMetadataCustomCoverPreview = this.getBoxArtOptionSrc(url);
      this.editMetadataCustomCoverUrl = '';
      await this.presentToast('Custom image updated.');
    } catch {
      await this.presentToast('Unable to set custom image.', 'danger');
    } finally {
      this.isEditMetadataCustomCoverUrlApplying = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  private async pickAndApplyCustomCoverFromLibrary(): Promise<void> {
    await this.pickAndApplyCustomCover(() => pickImageFromPhotoLibrary());
  }

  private async pickAndApplyCustomCoverFromFiles(): Promise<void> {
    await this.pickAndApplyCustomCover(() => pickImageFromFiles());
  }

  private async pickAndApplyCustomCover(pick: () => Promise<PickFileOutcome>): Promise<void> {
    this.debugLogService.trace('file_picker.image.start');
    try {
      const result = await pick();
      this.debugLogService.trace('file_picker.image.result', { status: result.status });

      if (result.status === 'picked') {
        await this.applyCustomCoverFile(result.file);
      }
    } catch (error: unknown) {
      this.debugLogService.error('custom_cover.pick_failed', error);
      await this.presentToast('Unable to pick image.', 'danger');
    }
  }

  private async applyCustomCoverFile(file: File): Promise<void> {
    const game = this.selectedGame;

    if (!game) {
      return;
    }

    const normalizedImage = await this.readImageFileAsDataUrl(file);

    if (!normalizedImage) {
      await this.presentToast('Unable to process image file.', 'danger');
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameCustomCover(
        game.igdbGameId,
        game.platformIgdbId,
        normalizedImage.dataUrl
      );
      this.applyUpdatedGame(updated, { refreshCover: true });
      this.editMetadataCustomCoverPreview = normalizedImage.dataUrl;
      await this.presentToast(
        normalizedImage.compressed
          ? 'Custom image compressed and updated.'
          : 'Custom image updated.'
      );
    } catch {
      await this.presentToast('Unable to set custom image.', 'danger');
    }
  }

  openRowActionsPopover(game: GameEntry, event: Event, slidingItem: IonItemSliding): void {
    event.stopPropagation();
    this.rowActionsGame = game;
    this.rowActionsPopoverEvent = event;
    this.rowActionsSlidingItem = slidingItem;
    this.debugLogService.trace('popover.row_actions.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isRowActionsPopoverOpen = true;
  }

  onActionsOptionSwipe(game: GameEntry, slidingItem: IonItemSliding, event?: Event): void {
    this.rowActionsGame = game;
    this.rowActionsPopoverEvent = this.resolveRowActionsPopoverEvent(event, slidingItem);
    this.rowActionsSlidingItem = slidingItem;
    this.debugLogService.trace('popover.row_actions.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isRowActionsPopoverOpen = true;
  }

  onRowActionsPopoverDismiss(): void {
    this.debugLogService.trace('popover.row_actions.dismissed');
    this.isRowActionsPopoverOpen = false;
    this.rowActionsPopoverEvent = undefined;
    this.rowActionsGame = null;
    const slidingItem = this.rowActionsSlidingItem;
    this.rowActionsSlidingItem = null;
    void slidingItem?.close();
  }

  async refreshSelectedGameMetadataFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    await this.refreshSelectedGameMetadata();
  }

  async refreshSelectedGameCompletionTimesFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    await this.refreshSelectedGameCompletionTimes();
  }

  async refreshSelectedGameReviewFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    await this.refreshSelectedGameReviewScore();
  }

  async refreshSelectedGamePricingFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    await this.refreshSelectedGamePricing();
  }

  async refreshSelectedGameMetacriticFromPopover(): Promise<void> {
    await this.refreshSelectedGameReviewFromPopover();
  }

  async openExternalMetadataFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    this.isExternalMetadataModalOpen = true;
    this.externalMetadataPendingAction = null;
    this.externalMetadataProvider = null;
    this.changeDetectorRef.markForCheck();
  }

  closeExternalMetadataModal(): void {
    this.isExternalMetadataModalOpen = false;
    this.externalMetadataPendingAction = null;
    this.externalMetadataProvider = null;
    this.changeDetectorRef.markForCheck();
  }

  startExternalMetadataAction(action: ExternalMetadataAction): void {
    this.externalMetadataPendingAction = action;
    this.externalMetadataProvider = null;
    this.changeDetectorRef.markForCheck();
    setTimeout(() => {
      void this.externalMetadataProviderSelect?.open();
    }, 0);
  }

  async onExternalMetadataProviderChange(event: Event): Promise<void> {
    const customEvent = event as CustomEvent<{ value?: ExternalMetadataProvider | null }>;
    const provider = customEvent.detail.value ?? null;
    const action = this.externalMetadataPendingAction;
    this.externalMetadataPendingAction = null;
    this.externalMetadataProvider = null;

    if (!action || !provider) {
      this.changeDetectorRef.markForCheck();
      return;
    }

    await this.executeExternalMetadataAction(action, provider);
  }

  onExternalMetadataProviderDismiss(): void {
    if (this.externalMetadataPendingAction === null) {
      return;
    }
    this.externalMetadataPendingAction = null;
    this.externalMetadataProvider = null;
    this.changeDetectorRef.markForCheck();
  }

  async openFixHltbMatchFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame) {
      return;
    }

    await this.openHltbPickerModal(this.selectedGame);
  }

  async openFixReviewMatchFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame) {
      return;
    }

    await this.openReviewPickerModal(this.selectedGame);
  }

  async openFixPricingMatchFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame || !this.hasPriceCandidates(this.selectedGame)) {
      return;
    }

    this.openPricingPickerModal(this.selectedGame);
    await this.runPricingPickerSearch();
  }

  async openFixMetacriticMatchFromPopover(): Promise<void> {
    await this.openFixReviewMatchFromPopover();
  }

  async openImagePickerFromPopover(): Promise<void> {
    await this.openImagePickerModal();
    await this.dismissDetailActionsPopover();
  }

  async resetCustomImageFromEditMetadata(): Promise<void> {
    await this.resetSelectedGameCustomImage();
  }

  private async resetSelectedGameCustomImage(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameCustomCover(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        null
      );
      this.applyUpdatedGame(updated, { refreshCover: true });
      this.editMetadataCustomCoverPreview = null;
      await this.presentToast('Custom image reset.');
    } catch {
      await this.presentToast('Unable to reset custom image.', 'danger');
    }
  }

  async openFixMatchFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    this.openFixMatchModal();
  }

  async openEditMetadataFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    await this.openEditMetadataModal();
  }

  async openManualPickerFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    this.openManualPickerModal();
  }

  async openRomPickerFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();
    this.openRomPickerModal();
  }

  async deleteSelectedGameFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame) {
      return;
    }

    const target = this.selectedGame;
    const confirmed = await this.confirmDelete({
      header: 'Delete Game',
      message: `Delete ${this.describeGameOnRows(target, [target])}?${this.describeOtherPlatformsKept(target, [target])}`,
      confirmText: 'Delete',
    });

    if (!confirmed) {
      return;
    }

    await this.removeGame(target);
    this.closeGameDetailModalInternal();
  }

  openFixMatchModal(): void {
    if (!this.selectedGame) {
      return;
    }

    this.fixMatchInitialQuery = this.selectedGame.title;
    this.fixMatchInitialPlatformIgdbId = this.selectedGame.platformIgdbId;
    this.debugLogService.trace('modal.fix_match.opened', {
      igdbGameId: this.selectedGame.igdbGameId,
      platformIgdbId: this.selectedGame.platformIgdbId,
      title: this.selectedGame.title,
    });
    this.isFixMatchModalOpen = true;
    this.changeDetectorRef.markForCheck();
  }

  closeFixMatchModal(): void {
    this.isFixMatchModalOpen = false;
    this.fixMatchInitialQuery = '';
    this.fixMatchInitialPlatformIgdbId = null;
    this.changeDetectorRef.markForCheck();
  }

  async openEditMetadataModal(): Promise<void> {
    const requestedGame = this.selectedGame;

    if (!requestedGame || this.isEditMetadataSaving) {
      return;
    }

    try {
      const platforms = await firstValueFrom(this.gameShelfService.listSearchPlatforms());
      this.editMetadataPlatformOptions = platforms.filter((option) => {
        return typeof option.id === 'number' && Number.isInteger(option.id) && option.id > 0;
      });
    } catch {
      this.editMetadataPlatformOptions = [];
      await this.presentToast('Unable to load platforms.', 'danger');
      return;
    }

    // The detail may have switched games during the lookup (e.g. a tapped push);
    // opening now would prefill this game's fields but save them to the other.
    const game = this.selectedGame;
    if (!game || this.getGameKey(game) !== this.getGameKey(requestedGame)) {
      return;
    }

    const displayPlatform = this.getGameDisplayPlatform(game);
    this.editMetadataTitle = this.getGameDisplayTitle(game);
    this.editMetadataPlatformIgdbId = this.normalizePlatformSelectionValue(displayPlatform.igdbId);
    this.editMetadataCustomCoverPreview = null;
    this.editMetadataCustomCoverUrl = '';
    this.debugLogService.trace('modal.edit_metadata.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isEditMetadataModalOpen = true;
    this.changeDetectorRef.markForCheck();
  }

  closeEditMetadataModal(): void {
    this.isEditMetadataModalOpen = false;
    this.isEditMetadataSaving = false;
    this.editMetadataTitle = '';
    this.editMetadataPlatformIgdbId = null;
    this.editMetadataPlatformOptions = [];
    this.editMetadataCustomCoverPreview = null;
    this.editMetadataCustomCoverUrl = '';
    this.changeDetectorRef.markForCheck();
  }

  onEditMetadataTitleChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    this.editMetadataTitle = customEvent.detail.value ?? '';
  }

  onEditMetadataPlatformChange(value: number | string | null | undefined): void {
    this.editMetadataPlatformIgdbId = this.normalizePlatformSelectionValue(value);
  }

  resetEditMetadataTitle(): void {
    if (!this.selectedGame) {
      this.editMetadataTitle = '';
      return;
    }

    this.editMetadataTitle = this.selectedGame.title;
  }

  resetEditMetadataPlatform(): void {
    if (!this.selectedGame) {
      this.editMetadataPlatformIgdbId = null;
      return;
    }

    this.editMetadataPlatformIgdbId = this.normalizePlatformSelectionValue(
      this.selectedGame.platformIgdbId
    );
  }

  async saveEditMetadata(): Promise<void> {
    const game = this.selectedGame;

    if (!game || this.isEditMetadataSaving) {
      return;
    }

    const title = this.editMetadataTitle.trim();
    const platformSelection = this.resolveEditMetadataPlatformSelection();

    if (this.editMetadataPlatformIgdbId !== null && platformSelection === null) {
      await this.presentToast('Select a valid platform.', 'warning');
      return;
    }

    this.isEditMetadataSaving = true;

    try {
      const updated = await this.gameShelfService.setGameCustomMetadata(
        game.igdbGameId,
        game.platformIgdbId,
        {
          title: title.length > 0 ? title : null,
          platform: platformSelection,
        }
      );
      this.applyUpdatedGame(updated);
      this.isEditMetadataSaving = false;
      this.closeEditMetadataModal();
      await this.presentToast('Metadata updated.');
    } catch {
      await this.presentToast('Unable to update metadata.', 'danger');
    } finally {
      this.isEditMetadataSaving = false;
    }
  }

  async onFixMatchSelected(result: GameCatalogResult): Promise<void> {
    if (!this.selectedGame) {
      this.closeFixMatchModal();
      return;
    }

    const current = this.selectedGame;

    try {
      const { entry: updated, droppedCopyLocationIds } = await this.gameShelfService.rematchGame(
        current.igdbGameId,
        current.platformIgdbId,
        result
      );
      this.ngZone.run(() => {
        this.applyUpdatedGame(updated, { refreshCover: true });
        this.closeFixMatchModal();
      });
      const removed = this.describeCopiesRemovedByRematch(droppedCopyLocationIds);
      await this.presentToast(
        removed ? `Game match updated. ${removed}` : 'Game match updated.',
        removed ? 'warning' : 'primary'
      );
    } catch {
      await this.presentToast('Unable to update game match.', 'danger');
    }
  }

  /** Names the copies a rematch didn't keep because their location can't hold the new platform. */
  private describeCopiesRemovedByRematch(locationIds: readonly string[]): string | null {
    const namesById = new Map(
      this.copySettingsService.getLocations().map((location) => [location.id, location.name])
    );
    const removed = locationIds.map((id) => namesById.get(id) ?? 'Unknown location');

    if (removed.length === 0) {
      return null;
    }

    const noun = removed.length === 1 ? 'copy' : 'copies';
    return `Removed ${noun} at ${removed.join(', ')}: wrong platform for the new match.`;
  }

  async openSelectedGameTagsFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame) {
      return;
    }

    await this.openTagsPicker(this.selectedGame);
  }

  async openSelectedGameTagsFromDetail(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    await this.openTagsPicker(this.selectedGame);
  }

  /**
   * Adds the open Collection game on another of its IGDB platforms, through the same platform
   * picker as search (it offers only platforms not in the library), then shows the new row.
   */
  async addAnotherPlatformFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    const game = this.selectedGame;
    if (!game || game.listType !== 'collection' || this.isAddPlatformLoading) {
      return;
    }

    this.isAddPlatformLoading = true;
    const loading = await this.loadingController.create({
      message: 'Loading platforms...',
      spinner: 'crescent',
    });
    await loading.present();

    let catalog: GameCatalogResult;
    try {
      catalog = await firstValueFrom(this.igdbProxyService.getGameById(game.igdbGameId));
    } catch {
      await loading.dismiss().catch(() => undefined);
      this.isAddPlatformLoading = false;
      await this.presentToast('Unable to load platforms for this game.', 'danger');
      return;
    }
    await loading.dismiss().catch(() => undefined);

    try {
      const result = await this.addToLibraryWorkflow.addToLibrary(catalog, 'collection');
      // The lookup and picker are slow: only switch if this game's page is still the one open.
      const stillOpen =
        this.isGameDetailModalOpen &&
        this.selectedGame !== null &&
        this.getGameKey(this.selectedGame) === this.getGameKey(game);
      if (result.status === 'added' && result.entry && stillOpen) {
        this.onDetailPlatformSelect(result.entry);
      }
    } catch {
      await this.presentToast('Unable to add the platform.', 'danger');
    } finally {
      this.isAddPlatformLoading = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  async moveSelectedGameFromPopover(): Promise<void> {
    await this.dismissDetailActionsPopover();

    if (!this.selectedGame) {
      return;
    }

    const target = this.selectedGame;
    const kept = this.describeOtherPlatformsKept(target, [target]);

    if (kept.length === 0) {
      await this.moveGame(target);
    } else {
      // Another platform stays behind, so name the one that moved.
      const targetList = this.getOtherListType();
      const message = `Moved ${this.describeGameOnRows(target, [target])} to ${this.getListLabel(targetList)}.${kept}`;
      await this.gameShelfService.moveGame(target.igdbGameId, target.platformIgdbId, targetList);
      await this.presentToast(message);
    }

    await this.closeGameDetailModal();
  }

  openSelectedGameRatingFromDetail(): void {
    if (!this.selectedGame) {
      return;
    }

    const game = this.selectedGame;
    this.openRatingPicker(
      planDetailRatingEdit(game, this.getDetailRatingSource(game), (row) =>
        this.getGameDisplayPlatformLabel(row)
      )
    );
  }

  /**
   * Keeps the open game in step with a copy saved on its page. Left stale, the next list
   * refresh that rebuilds the detail payload would hand the Copies section the old copies.
   */
  onSelectedGameCopiesChange(updated: GameEntry): void {
    this.applyUpdatedGame(updated, { refreshManual: false, refreshSimilar: false });
  }

  async onSelectedGameStatusChange(value: GameStatus | null | undefined): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    const normalized = normalizeGameStatus(value);

    try {
      const updated = await this.gameShelfService.setGameStatus(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        normalized
      );
      this.applyUpdatedGame(updated);
    } catch {
      await this.presentToast('Unable to update game status.', 'danger');
    }
  }

  async onSelectedGameCompletedAtChange(completedAt: string | null): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameTimestamps(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        { completedAt }
      );
      if (updated) {
        this.applyUpdatedGame(updated);
      }
    } catch {
      await this.presentToast('Unable to update the completion date.', 'danger');
    }
  }

  async clearSelectedGameStatus(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameStatus(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        null
      );
      this.applyUpdatedGame(updated);
      await this.presentToast('Game status cleared.');
    } catch {
      await this.presentToast('Unable to clear game status.', 'danger');
    }
  }

  async onSelectedGamePriorityChange(priority: GamePriority | null): Promise<void> {
    if (this.selectedGame) {
      await this.updateGamePriority(this.selectedGame, priority);
    }
  }

  async refreshSelectedGameMetadata(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    try {
      const updated = await this.gameShelfService.refreshGameMetadata(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId
      );
      this.applyUpdatedGame(updated, { refreshCover: true });
      await this.presentToast('Game metadata refreshed.');
    } catch {
      await this.presentToast('Unable to refresh game metadata.', 'danger');
    }
  }

  async refreshSelectedGameCompletionTimes(): Promise<void> {
    if (!this.selectedGame || this.isHltbUpdateLoading) {
      return;
    }

    this.isHltbUpdateLoading = true;
    const loading = await this.loadingController.create({
      message: 'Updating HLTB data...',
      spinner: 'crescent',
    });
    await loading.present();

    try {
      const updated = await this.gameShelfService.refreshGameCompletionTimes(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      await loading.dismiss().catch(() => undefined);

      if (hasHltbData(updated)) {
        await this.presentToast('HLTB data updated.');
      } else {
        await this.openHltbPickerModal(updated);
      }
    } catch {
      await loading.dismiss().catch(() => undefined);
      await this.presentToast('Unable to update HLTB data.', 'danger');
    } finally {
      this.isHltbUpdateLoading = false;
    }
  }

  async refreshSelectedGameReviewScore(): Promise<void> {
    if (!this.selectedGame || this.isReviewUpdateLoading) {
      return;
    }

    this.isReviewUpdateLoading = true;
    const loading = await this.loadingController.create({
      message: 'Updating review data...',
      spinner: 'crescent',
    });
    await loading.present();

    try {
      const updated = await this.gameShelfService.refreshGameMetacriticScore(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      await loading.dismiss().catch(() => undefined);

      if (hasReviewData(updated)) {
        await this.presentToast('Review data updated.');
      } else {
        await this.openReviewPickerModal(updated);
      }
    } catch {
      await loading.dismiss().catch(() => undefined);
      await this.presentToast('Unable to update review data.', 'danger');
    } finally {
      this.isReviewUpdateLoading = false;
    }
  }

  async refreshSelectedGameMetacriticScore(): Promise<void> {
    await this.refreshSelectedGameReviewScore();
  }

  async refreshSelectedGamePricing(): Promise<void> {
    if (!this.selectedGame || this.isPricingPickerLoading) {
      return;
    }
    if (this.selectedGame.listType !== 'wishlist') {
      await this.presentToast('Pricing is only available for wishlist games.', 'warning');
      return;
    }

    if (!this.gameShelfService.isPricingSupportedPlatform(this.selectedGame.platformIgdbId)) {
      await this.presentToast('Pricing is not supported for this platform.', 'warning');
      return;
    }

    if (this.hasPriceCandidates(this.selectedGame)) {
      this.openPricingPickerModal(this.selectedGame);
      await this.runPricingPickerSearch();
      return;
    }

    const loading = await this.loadingController.create({
      message: 'Updating pricing...',
      spinner: 'crescent',
    });
    await loading.present();

    try {
      const updated = await this.gameShelfService.refreshGamePricing(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      await loading.dismiss().catch(() => undefined);

      if (this.gameShelfService.hasUnifiedPriceData(updated)) {
        await this.presentToast('Pricing updated.');
      } else {
        await this.presentToast('No pricing found for this game.', 'warning');
      }
    } catch {
      await loading.dismiss().catch(() => undefined);
      await this.presentToast('Unable to update pricing.', 'danger');
    }
  }

  closeImagePickerModal(): void {
    const nextState = createClosedImagePickerState(this.imagePickerSearchRequestId);
    this.imagePickerSearchRequestId = nextState.imagePickerSearchRequestId;
    this.imagePickerQuery = nextState.imagePickerQuery;
    this.imagePickerResults = nextState.imagePickerResults;
    this.imagePickerError = nextState.imagePickerError;
    this.isImagePickerLoading = nextState.isImagePickerLoading;
    this.isImagePickerModalOpen = nextState.isImagePickerModalOpen;
    this.changeDetectorRef.markForCheck();
  }

  closeHltbPickerModal(): void {
    this.resetHltbPickerState();
    this.changeDetectorRef.markForCheck();
  }

  closeReviewPickerModal(): void {
    this.resetReviewPickerState();
    this.changeDetectorRef.markForCheck();
  }

  closePricingPickerModal(): void {
    this.resetPricingPickerState();
    this.changeDetectorRef.markForCheck();
  }

  closeMetacriticPickerModal(): void {
    this.closeReviewPickerModal();
  }

  async runImagePickerSearch(): Promise<void> {
    const requestId = ++this.imagePickerSearchRequestId;
    const normalized = this.imagePickerQuery.trim();

    if (normalized.length < 2) {
      this.ngZone.run(() => {
        if (requestId !== this.imagePickerSearchRequestId) {
          return;
        }

        this.imagePickerResults = [];
        this.imagePickerIgdbCoverUrl = null;
        this.imagePickerError = null;
        this.isImagePickerLoading = false;
        this.changeDetectorRef.markForCheck();
      });
      return;
    }

    this.ngZone.run(() => {
      if (requestId !== this.imagePickerSearchRequestId) {
        return;
      }

      this.isImagePickerLoading = true;
      this.imagePickerError = null;
      this.imagePickerResults = [];
      this.changeDetectorRef.markForCheck();
    });

    try {
      const results = await Promise.race([
        firstValueFrom(
          this.gameShelfService.searchBoxArtByTitle(
            normalized,
            this.selectedGame?.platform ?? null,
            this.selectedGame?.platformIgdbId ?? null,
            this.selectedGame?.igdbGameId
          )
        ),
        this.delayReject<string[]>(10000, 'image_picker_search_timeout'),
      ]);

      this.ngZone.run(() => {
        if (requestId !== this.imagePickerSearchRequestId) {
          return;
        }

        this.imagePickerResults = this.filterOutImagePickerIgdbCover(results);
      });
    } catch (error: unknown) {
      this.ngZone.run(() => {
        if (requestId !== this.imagePickerSearchRequestId) {
          return;
        }

        this.imagePickerResults = [];
        this.imagePickerError = formatRateLimitedUiError(error, 'Unable to load box art results.');
      });
    } finally {
      this.ngZone.run(() => {
        if (requestId !== this.imagePickerSearchRequestId) {
          return;
        }

        this.isImagePickerLoading = false;
        this.changeDetectorRef.markForCheck();
      });
    }
  }

  onImagePickerQueryChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string }>;
    this.imagePickerQuery = (customEvent.detail.value ?? '').replace(/^\s+/, '');
  }

  onHltbPickerQueryChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    this.hltbPickerQuery = customEvent.detail.value ?? '';
  }

  onReviewPickerQueryChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    this.reviewPickerQuery = customEvent.detail.value ?? '';
  }

  onMetacriticPickerQueryChange(event: Event): void {
    this.onReviewPickerQueryChange(event);
  }

  onPricingPickerQueryChange(event: Event): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    this.pricingPickerQuery = customEvent.detail.value ?? '';
  }

  /** Display only: TheGamesDB blocks direct image requests on iOS. The original URL is saved. */
  getBoxArtOptionSrc(url: string): string {
    return toDetailMediaRenderUrl(url) ?? getDetailMediaPlaceholderSrc();
  }

  async applySelectedImage(url: string): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameCustomCover(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        url
      );
      this.applyUpdatedGame(updated, { refreshCover: true });
      this.closeImagePickerModal();
      await this.presentToast('Game image updated.');
    } catch {
      await this.presentToast('Unable to update game image.', 'danger');
    }
  }

  async runHltbPickerSearch(): Promise<void> {
    const normalized = this.hltbPickerQuery.trim();
    this.hasHltbPickerSearched = true;

    if (normalized.length < 2) {
      this.ngZone.run(() => {
        this.hltbPickerResults = [];
        this.hltbPickerError = 'Enter at least 2 characters.';
        this.changeDetectorRef.markForCheck();
      });
      return;
    }

    this.ngZone.run(() => {
      this.isHltbPickerLoading = true;
      this.hltbPickerError = null;
      this.changeDetectorRef.markForCheck();
    });

    try {
      const candidates = await firstValueFrom(
        this.gameShelfService.searchHltbCandidates(normalized, null, null)
      );
      this.ngZone.run(() => {
        this.hltbPickerResults = dedupeHltbCandidates(candidates).slice(0, 30);
      });
    } catch (error: unknown) {
      this.ngZone.run(() => {
        this.hltbPickerResults = [];
        this.hltbPickerError = formatRateLimitedUiError(error, 'Unable to search HLTB right now.');
      });
    } finally {
      this.ngZone.run(() => {
        this.isHltbPickerLoading = false;
        this.changeDetectorRef.markForCheck();
      });
    }
  }

  async applySelectedHltbCandidate(candidate: HltbMatchCandidate): Promise<void> {
    const target = this.hltbPickerTargetGame;

    if (!target) {
      return;
    }

    this.isHltbPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGameCompletionTimesWithQuery(
        target.igdbGameId,
        target.platformIgdbId,
        {
          title: candidate.title,
          releaseYear: candidate.releaseYear,
          platform: candidate.platform,
          preferredGameId: candidate.hltbGameId ?? null,
          preferredUrl: candidate.hltbUrl ?? null,
        }
      );
      this.applyUpdatedGame(updated);
      this.closeHltbPickerModal();
      if (hasHltbData(updated)) {
        await this.presentToast('HLTB data updated.');
      } else {
        await this.presentToast('No HLTB match found for this game.', 'warning');
      }
    } catch {
      this.isHltbPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update HLTB data.', 'danger');
    }
  }

  async useOriginalHltbLookup(): Promise<void> {
    const target = this.hltbPickerTargetGame;

    if (!target) {
      return;
    }

    this.isHltbPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGameCompletionTimes(
        target.igdbGameId,
        target.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      this.closeHltbPickerModal();
      if (hasHltbData(updated)) {
        await this.presentToast('HLTB data updated.');
      } else {
        await this.presentToast('No HLTB match found for this game.', 'warning');
      }
    } catch {
      this.isHltbPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update HLTB data.', 'danger');
    }
  }

  async runReviewPickerSearch(): Promise<void> {
    const normalized = this.reviewPickerQuery.trim();
    const target = this.reviewPickerTargetGame;
    this.hasReviewPickerSearched = true;

    if (normalized.length < 2) {
      this.ngZone.run(() => {
        this.reviewPickerResults = [];
        this.reviewPickerError = 'Enter at least 2 characters.';
        this.changeDetectorRef.markForCheck();
      });
      return;
    }

    this.ngZone.run(() => {
      this.isReviewPickerLoading = true;
      this.reviewPickerError = null;
      this.changeDetectorRef.markForCheck();
    });

    try {
      const candidates = await firstValueFrom(
        this.gameShelfService.searchReviewCandidates(
          normalized,
          target?.releaseYear ?? null,
          target?.platform ?? null,
          target?.platformIgdbId ?? null
        )
      );
      this.ngZone.run(() => {
        this.reviewPickerResults = dedupeReviewCandidates(candidates).slice(0, 30);
      });
    } catch (error: unknown) {
      this.ngZone.run(() => {
        this.reviewPickerResults = [];
        this.reviewPickerError = formatRateLimitedUiError(
          error,
          'Unable to search reviews right now.'
        );
      });
    } finally {
      this.ngZone.run(() => {
        this.isReviewPickerLoading = false;
        this.changeDetectorRef.markForCheck();
      });
    }
  }

  async applySelectedReviewCandidate(candidate: ReviewMatchCandidate): Promise<void> {
    const target = this.reviewPickerTargetGame;

    if (!target) {
      return;
    }

    this.isReviewPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGameMetacriticScoreWithQuery(
        target.igdbGameId,
        target.platformIgdbId,
        {
          title: candidate.title,
          releaseYear: candidate.releaseYear,
          platform: candidate.platform,
          platformIgdbId: target.platformIgdbId,
          mobygamesGameId: candidate.mobygamesGameId ?? null,
          preferredUrl: candidate.reviewUrl ?? candidate.metacriticUrl ?? null,
        }
      );
      this.applyUpdatedGame(updated);
      this.closeReviewPickerModal();
      if (hasReviewData(updated)) {
        await this.presentToast('Review data updated.');
      } else {
        await this.presentToast('No review match found for this game.', 'warning');
      }
    } catch {
      this.isReviewPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update review data.', 'danger');
    }
  }

  async applySelectedMetacriticCandidate(candidate: ReviewMatchCandidate): Promise<void> {
    await this.applySelectedReviewCandidate(candidate);
  }

  async runPricingPickerSearch(): Promise<void> {
    const normalized = this.pricingPickerQuery.trim();
    const target = this.pricingPickerTargetGame;
    this.hasPricingPickerSearched = true;

    if (!target) {
      this.ngZone.run(() => {
        this.pricingPickerResults = [];
        this.pricingPickerError = 'Select a game first.';
        this.changeDetectorRef.markForCheck();
      });
      return;
    }

    if (normalized.length < 2) {
      this.ngZone.run(() => {
        this.pricingPickerResults = [];
        this.pricingPickerError = 'Enter at least 2 characters.';
        this.changeDetectorRef.markForCheck();
      });
      return;
    }

    this.ngZone.run(() => {
      this.isPricingPickerLoading = true;
      this.pricingPickerError = null;
      this.changeDetectorRef.markForCheck();
    });

    try {
      const candidates = await firstValueFrom(
        this.gameShelfService.searchPricingCandidates(
          target.igdbGameId,
          target.platformIgdbId,
          normalized
        )
      );
      this.ngZone.run(() => {
        this.pricingPickerResults = this.dedupePricingCandidates(candidates).slice(0, 30);
      });
    } catch (error: unknown) {
      this.ngZone.run(() => {
        this.pricingPickerResults = [];
        this.pricingPickerError = formatRateLimitedUiError(
          error,
          'Unable to search pricing right now.'
        );
      });
    } finally {
      this.ngZone.run(() => {
        this.isPricingPickerLoading = false;
        this.changeDetectorRef.markForCheck();
      });
    }
  }

  async applySelectedPricingCandidate(candidate: PriceMatchCandidate): Promise<void> {
    const target = this.pricingPickerTargetGame;

    if (!target) {
      return;
    }

    this.isPricingPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGamePricingWithQuery(
        target.igdbGameId,
        target.platformIgdbId,
        {
          title: candidate.title,
          preferredUrl: candidate.url,
        }
      );
      this.applyUpdatedGame(updated);
      this.closePricingPickerModal();
      if (this.gameShelfService.hasUnifiedPriceData(updated)) {
        await this.presentToast('Pricing updated.');
      } else {
        await this.presentToast('No pricing match found for this game.', 'warning');
      }
    } catch {
      this.isPricingPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update pricing.', 'danger');
    }
  }

  async useOriginalReviewLookup(): Promise<void> {
    const target = this.reviewPickerTargetGame;

    if (!target) {
      return;
    }

    this.isReviewPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGameMetacriticScore(
        target.igdbGameId,
        target.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      this.closeReviewPickerModal();
      if (hasReviewData(updated)) {
        await this.presentToast('Review data updated.');
      } else {
        await this.presentToast('No review match found for this game.', 'warning');
      }
    } catch {
      this.isReviewPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update review data.', 'danger');
    }
  }

  async useOriginalPricingLookup(): Promise<void> {
    const target = this.pricingPickerTargetGame;

    if (!target) {
      return;
    }

    this.isPricingPickerLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.refreshGamePricing(
        target.igdbGameId,
        target.platformIgdbId
      );
      this.applyUpdatedGame(updated);
      this.closePricingPickerModal();
      if (this.gameShelfService.hasUnifiedPriceData(updated)) {
        await this.presentToast('Pricing updated.');
      } else {
        await this.presentToast('No pricing found for this game.', 'warning');
      }
    } catch {
      this.isPricingPickerLoading = false;
      this.changeDetectorRef.markForCheck();
      await this.presentToast('Unable to update pricing.', 'danger');
    }
  }

  formatDate(value: string | null): string {
    if (!value) {
      return 'Unknown';
    }

    const timestamp = Date.parse(value);

    if (Number.isNaN(timestamp)) {
      return value;
    }

    return new Date(timestamp).toLocaleDateString();
  }

  formatMetadataList(values: string[] | undefined): string {
    if (!Array.isArray(values)) {
      return 'Unknown';
    }

    const normalized = values
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter((value) => value.length > 0);

    return normalized.length > 0 ? normalized.join(', ') : 'Unknown';
  }

  hasMetadataValue(values: string[] | undefined): boolean {
    return normalizeMetadataOptions(values).length > 0;
  }

  formatCompletionHours(value: number | null | undefined): string {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return 'Unknown';
    }

    const normalized = Math.round(value * 10) / 10;
    const hasDecimal = Math.abs(normalized - Math.trunc(normalized)) > 0;
    return `${normalized.toFixed(hasDecimal ? 1 : 0)} hours`;
  }

  formatRowMainHours(value: number | null | undefined): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }

    const normalized = Math.round(value * 10) / 10;
    const hasDecimal = Math.abs(normalized - Math.trunc(normalized)) > 0;
    return `${normalized.toFixed(hasDecimal ? 1 : 0)} h`;
  }

  /**
   * The values a list row shows for How Long to Beat and review score: a grouped card falls back
   * to another platform's when the shown one has none, matching how the list sorts it.
   */
  getRowMetricsGame(game: GameEntry): GameEntry {
    return this.metricsByCardKey?.get(this.getGameKey(game)) ?? game;
  }

  getRowHltbHoursLabel(game: GameEntry): string | null {
    const preferred = this.selectRowHltbHours(game);
    return this.formatRowMainHours(preferred);
  }

  getRowPriceLabel(game: GameEntry): string | null {
    if (this.listType !== 'wishlist') {
      return null;
    }

    const amount = game.priceIsFree === true ? 0 : game.priceAmount;

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return null;
    }

    return GameListComponent.CHF_CURRENCY_FORMATTER.format(amount);
  }

  isRowPriceOnDiscount(game: GameEntry): boolean {
    return this.gameShelfService.isGameOnDiscount(game);
  }

  getRowReviewScore(game: GameEntry): number | null {
    const score = game.reviewScore ?? game.metacriticScore;

    if (typeof score !== 'number' || !Number.isFinite(score) || score <= 0 || score > 100) {
      return null;
    }

    return Math.round(score);
  }

  hasValidRowReviewScore(game: GameEntry): boolean {
    return this.getRowReviewScore(game) !== null;
  }

  getRowReviewBadgeClass(game: GameEntry): ReviewScoreBand {
    const score = this.getRowReviewScore(game);
    return score !== null ? getReviewScoreBand(score) : 'mc-bad';
  }

  getGameTypeBadgeLabel(game: GameEntry): string | null {
    const gameType = game.gameType ?? null;

    if (!gameType || gameType === 'main_game') {
      return null;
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

  get detailWebsiteItems(): DetailWebsiteModalItem[] {
    return buildDetailWebsiteModalItems({
      websites: this.getActiveDetailWebsites(),
      buildSearchUrl: (provider) => this.buildShortcutSearchUrl(provider),
    });
  }

  get detailVideos(): GameVideo[] {
    const activeDetailGame = this.getActiveDetailGameForUi();
    return Array.isArray(activeDetailGame?.videos) ? activeDetailGame.videos : [];
  }

  get hasDetailVideosShortcut(): boolean {
    return this.detailVideos.some((video) => isValidYouTubeVideoId(video.videoId));
  }

  openVideosModal(): void {
    if (!this.hasDetailVideosShortcut) {
      return;
    }

    this.debugLogService.trace('modal.videos.opened', {
      igdbGameId: this.selectedGame?.igdbGameId,
      platformIgdbId: this.selectedGame?.platformIgdbId,
      title: this.selectedGame?.title,
    });
    this.isVideosModalOpen = true;
  }

  closeVideosModal(): void {
    this.isVideosModalOpen = false;
  }

  openWebsitesModal(): void {
    if (this.detailWebsiteItems.length === 0) {
      return;
    }

    this.debugLogService.trace('modal.websites.opened', {
      igdbGameId: this.selectedGame?.igdbGameId,
      platformIgdbId: this.selectedGame?.platformIgdbId,
      title: this.selectedGame?.title,
    });
    this.isWebsitesModalOpen = true;
  }

  closeWebsitesModal(): void {
    this.isWebsitesModalOpen = false;
  }

  openDetailWebsite(item: DetailWebsiteModalItem): void {
    this.closeWebsitesModal();
    this.openExternalUrl(item.url);
  }

  get shouldShowOpenManualButton(): boolean {
    return (
      !this.isSimilarDiscoveryDetailModalOpen &&
      this.manualResolvedUrl !== null &&
      this.canShowManualButtonsForSelectedGame()
    );
  }

  get shouldShowOpenRomButton(): boolean {
    return (
      !this.isSimilarDiscoveryDetailModalOpen &&
      this.romResolvedUrl !== null &&
      this.canShowRomButtonsForSelectedGame()
    );
  }

  get shouldShowFindManualButton(): boolean {
    if (this.isSimilarDiscoveryDetailModalOpen) {
      return false;
    }

    if (!this.selectedGame) {
      return false;
    }

    if (!this.canShowManualButtonsForSelectedGame()) {
      return false;
    }

    return !this.manualCatalogUnavailable || this.manualResolvedSource === 'override';
  }

  get shouldShowFindRomButton(): boolean {
    if (this.isSimilarDiscoveryDetailModalOpen) {
      return false;
    }

    if (!this.selectedGame) {
      return false;
    }

    if (!this.canShowRomButtonsForSelectedGame()) {
      return false;
    }

    return !this.romCatalogUnavailable || this.romResolvedSource === 'override';
  }

  async openManualPdf(): Promise<void> {
    const url = this.manualResolvedUrl;

    if (!url) {
      return;
    }

    this.debugLogService.trace('browser.open_document_url', { url });
    try {
      await openDocumentUrl(url);
    } catch (error: unknown) {
      console.error('[game-list] manual_open_failed', error);
      await this.presentToast('Unable to open manual.', 'danger');
    }
  }

  async openRomInEmulator(): Promise<void> {
    const game = this.selectedGame;
    const romUrl = this.romResolvedUrl;

    if (!game || !romUrl) {
      return;
    }

    const displayPlatform = this.getGameDisplayPlatform(game);
    const canonicalPlatformIgdbId =
      this.platformCustomizationService.resolveCanonicalPlatformIgdbId(
        displayPlatform.name,
        displayPlatform.igdbId
      );

    if (canonicalPlatformIgdbId === null) {
      await this.presentEmulatorUnsupportedToast();
      return;
    }

    const core = resolveEmulatorJsCore(canonicalPlatformIgdbId);

    if (!core) {
      await this.presentEmulatorUnsupportedToast();
      return;
    }

    const origin =
      typeof globalThis.location !== 'undefined' ? globalThis.location.origin.trim() : '';

    if (origin.length === 0) {
      return;
    }

    const biosRelative = resolveEmulatorJsBiosRelativePath(core, {
      romUrl,
      canonicalPlatformIgdbId,
    });
    const biosBase =
      typeof environment.biosBaseUrl === 'string' ? environment.biosBaseUrl.trim() : '';

    const defaultShader = resolveEmulatorJsShader(canonicalPlatformIgdbId);

    let launchUrl: string;

    try {
      const biosUrl =
        biosRelative && biosBase.length > 0
          ? buildEmulatorJsBiosUrl(origin, biosBase, biosRelative)
          : null;

      launchUrl = buildEmulatorJsPlayShellUrl({
        origin,
        core,
        romUrl,
        gameTitle: game.title,
        pathToData: environment.emulatorJsPathToData,
        biosUrl,
        biosBaseUrl: biosBase,
        romBaseUrl: environment.romsBaseUrl,
        debug: environment.emulatorJsDebug,
        defaultShader,
        loaderIntegrity: environment.emulatorJsLoaderIntegrity,
      });
    } catch {
      const toast = await this.toastController.create({
        message: 'Unable to start the emulator.',
        duration: 2800,
        color: 'danger',
      });
      await toast.present();
      return;
    }

    this.emulatorJsLaunchUrl = launchUrl;
    this.debugLogService.trace('modal.emulator_js.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isEmulatorJsModalOpen = true;
    this.changeDetectorRef.markForCheck();
  }

  closeEmulatorJsModal(): void {
    this.isEmulatorJsModalOpen = false;
    this.emulatorJsLaunchUrl = null;
    this.changeDetectorRef.markForCheck();
  }

  private async presentEmulatorUnsupportedToast(): Promise<void> {
    const toast = await this.toastController.create({
      message: 'In-browser play is not available for this platform yet.',
      duration: 3200,
      color: 'medium',
    });
    await toast.present();
  }

  openManualPickerModal(): void {
    const blockReason =
      this.manualCatalogUnavailable && this.manualResolvedSource !== 'override'
        ? (this.manualCatalogUnavailableReason ?? 'Manual catalog is unavailable.')
        : null;

    this.openCatalogPickerModal(
      blockReason,
      (query) => {
        this.debugLogService.trace('modal.manual_picker.opened', {
          igdbGameId: this.selectedGame?.igdbGameId,
          platformIgdbId: this.selectedGame?.platformIgdbId,
          title: this.selectedGame?.title,
        });
        this.isManualPickerModalOpen = true;
        this.manualPickerQuery = query;
        this.manualPickerResults = [];
        this.manualPickerError = null;
        this.isManualPickerLoading = false;
      },
      () => this.runManualPickerSearch()
    );
  }

  closeManualPickerModal(): void {
    this.closeCatalogPickerModal(() => {
      this.isManualPickerModalOpen = false;
      this.manualPickerQuery = '';
      this.manualPickerResults = [];
      this.manualPickerError = null;
      this.isManualPickerLoading = false;
    });
  }

  onManualPickerQueryInput(event: Event): void {
    this.updateCatalogPickerQuery(event, (query) => {
      this.manualPickerQuery = query;
    });
  }

  async runManualPickerSearch(): Promise<void> {
    const game = this.selectedGame;

    if (!game) {
      return;
    }

    this.isManualPickerLoading = true;
    this.manualPickerError = null;
    this.changeDetectorRef.markForCheck();

    try {
      const response = await firstValueFrom(
        this.manualService.searchManuals(game.platformIgdbId, this.manualPickerQuery)
      );
      this.manualCatalogUnavailable = response.unavailable;
      this.manualCatalogUnavailableReason = response.reason;
      this.manualPickerResults = response.items;

      if (response.unavailable) {
        this.manualPickerError = response.reason ?? 'Manual catalog is unavailable.';
      } else if (response.items.length === 0) {
        this.manualPickerError = 'No manuals found for this search.';
      }
    } catch {
      this.manualPickerError = 'Unable to search manuals right now.';
      this.manualPickerResults = [];
    } finally {
      this.isManualPickerLoading = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  async applyManualMatch(candidate: ManualCandidate): Promise<void> {
    const game = this.selectedGame;

    if (!game) {
      return;
    }

    this.manualService.setOverride(game, candidate.relativePath);
    this.closeManualPickerModal();
    await this.resolveManualForGame(game);
    await this.presentToast('Manual match saved.');
  }

  async clearManualMatchOverride(): Promise<void> {
    const game = this.selectedGame;

    if (!game) {
      return;
    }

    this.manualService.clearOverride(game);
    await this.resolveManualForGame(game);
    await this.presentToast('Manual override cleared.');
  }

  private openCatalogPickerModal(
    blockReason: string | null,
    initializeState: (query: string) => void,
    runSearch: () => Promise<void>
  ): void {
    if (blockReason) {
      void this.presentToast(blockReason, 'warning');
      return;
    }

    const game = this.selectedGame;
    if (!game) {
      return;
    }

    initializeState(game.title.trim());
    this.changeDetectorRef.markForCheck();
    void runSearch();
  }

  private closeCatalogPickerModal(resetState: () => void): void {
    resetState();
    this.changeDetectorRef.markForCheck();
  }

  private updateCatalogPickerQuery(event: Event, setQuery: (query: string) => void): void {
    const customEvent = event as CustomEvent<{ value?: string | null }>;
    setQuery((customEvent.detail.value ?? '').replace(/^\s+/, ''));
  }

  openRomPickerModal(): void {
    const blockReason =
      this.romCatalogUnavailable && this.romResolvedSource !== 'override'
        ? (this.romCatalogUnavailableReason ?? 'ROM catalog is unavailable.')
        : null;

    this.openCatalogPickerModal(
      blockReason,
      (query) => {
        this.debugLogService.trace('modal.rom_picker.opened', {
          igdbGameId: this.selectedGame?.igdbGameId,
          platformIgdbId: this.selectedGame?.platformIgdbId,
          title: this.selectedGame?.title,
        });
        this.isRomPickerModalOpen = true;
        this.romPickerQuery = query;
        this.romPickerResults = [];
        this.romPickerError = null;
        this.isRomPickerLoading = false;
      },
      () => this.runRomPickerSearch()
    );
  }

  closeRomPickerModal(): void {
    this.closeCatalogPickerModal(() => {
      this.isRomPickerModalOpen = false;
      this.romPickerQuery = '';
      this.romPickerResults = [];
      this.romPickerError = null;
      this.isRomPickerLoading = false;
    });
  }

  onRomPickerQueryInput(event: Event): void {
    this.updateCatalogPickerQuery(event, (query) => {
      this.romPickerQuery = query;
    });
  }

  async runRomPickerSearch(): Promise<void> {
    const game = this.selectedGame;
    if (!game) {
      return;
    }

    this.isRomPickerLoading = true;
    this.romPickerError = null;
    this.changeDetectorRef.markForCheck();

    try {
      const response = await firstValueFrom(
        this.romService.searchRoms(game.platformIgdbId, this.romPickerQuery)
      );
      this.romCatalogUnavailable = response.unavailable;
      this.romCatalogUnavailableReason = response.reason;
      this.romPickerResults = response.items;

      if (response.unavailable) {
        this.romPickerError = response.reason ?? 'ROM catalog is unavailable.';
      } else if (response.items.length === 0) {
        this.romPickerError = 'No ROMs found for this search.';
      }
    } catch {
      this.romPickerError = 'Unable to search ROMs right now.';
      this.romPickerResults = [];
    } finally {
      this.isRomPickerLoading = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  async applyRomMatch(candidate: RomCandidate): Promise<void> {
    const game = this.selectedGame;
    if (!game) {
      return;
    }

    this.romService.setOverride(game, candidate.relativePath);
    this.closeRomPickerModal();
    await this.resolveRomForGame(game);
    await this.presentToast('ROM match saved.');
  }

  async clearRomMatchOverride(): Promise<void> {
    const game = this.selectedGame;
    if (!game) {
      return;
    }

    this.romService.clearOverride(game);
    await this.resolveRomForGame(game);
    await this.presentToast('ROM override cleared.');
  }

  getTagTextColor(color: string): string {
    const normalized = color.trim();

    if (!/^#[0-9a-fA-F]{6}$/.test(normalized)) {
      return '#ffffff';
    }

    const red = Number.parseInt(normalized.slice(1, 3), 16);
    const green = Number.parseInt(normalized.slice(3, 5), 16);
    const blue = Number.parseInt(normalized.slice(5, 7), 16);
    const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;

    return luminance > 0.6 ? '#000000' : '#ffffff';
  }

  getGroupCountLabel(count: number): string {
    return count === 1 ? '1 game' : `${String(count)} games`;
  }

  getStatusIconName(game: GameEntry): string | null {
    const status = normalizeGameStatus(game.status);
    return status ? getGameStatusIcon(status) : null;
  }

  getStatusIconColor(game: GameEntry): string {
    const status = normalizeGameStatus(game.status);
    return status ? getGameStatusColor(status) : 'var(--ion-color-medium)';
  }

  canSetPriority(game: GameEntry): boolean {
    return isGamePriorityApplicable(game);
  }

  canSetRating(game: GameEntry): boolean {
    return isDoneGameStatus(game.status) || this.getRowRatingSource(game) !== null;
  }

  getPriorityIndicator(game: GameEntry): GamePriorityOption | null {
    const priority = resolveEffectiveGamePriority(game);
    return priority !== null ? getGamePriorityOption(priority) : null;
  }

  /**
   * Only for games that are done, or share a rating with another platform of a grouped game;
   * the others show just a priority.
   */
  getRatingIndicator(game: GameEntry): GameRating | null {
    const source = this.getRowRatingSource(game) ?? game;
    return this.canSetRating(game) ? normalizeGameRating(source.rating) : null;
  }

  private getRowRatingSource(game: GameEntry): GameEntry | null {
    return this.ratingSourceByRowKey?.get(this.getGameKey(game)) ?? null;
  }

  /** The platform whose rating the open game borrows, when it's grouped and has none itself. */
  getDetailRatingSource(game: GameEntry): GameEntry | null {
    const group = this.getDetailPlatformGroup(game);
    return group?.grouped ? findRatingSource(game, group) : null;
  }

  /** Whether another platform of the grouped game uses the open platform's rating. */
  isDetailRatingShared(game: GameEntry): boolean {
    const group = this.getDetailPlatformGroup(game);
    return group?.grouped === true && lendsRating(game, group);
  }

  getDetailBorrowedRating(game: GameEntry): GameRating | null {
    return normalizeGameRating(this.getDetailRatingSource(game)?.rating);
  }

  getDetailBorrowedRatingPlatform(game: GameEntry): string {
    const source = this.getDetailRatingSource(game);
    return source ? this.getGameDisplayPlatformLabel(source) : '';
  }

  getGameKey(game: GameEntry): string {
    return `${game.igdbGameId}::${String(game.platformIgdbId)}`;
  }

  getRowCoverUrl(game: GameEntry): string {
    const displayCoverUrl = this.getDisplayCoverUrl(game);

    if (typeof displayCoverUrl === 'string' && displayCoverUrl.startsWith('data:image/')) {
      return displayCoverUrl;
    }

    const gameKey = this.getGameKey(game);
    const existing = this.rowCoverUrlByGameKey.get(gameKey);

    if (existing) {
      return existing;
    }

    if (!this.rowCoverLoadingGameKeys.has(gameKey)) {
      void this.loadRowCoverUrl(game);
    }

    return this.getFallbackCoverUrl(displayCoverUrl, 'thumb');
  }

  /**
   * More Like This tiles are wider than rows, so TheGamesDB covers use its medium art there:
   * the row-size art (150px wide) looks blurry at tile size.
   */
  getSimilarTileCoverUrl(game: GameEntry): string {
    return (
      buildThumbImageUrl(this.getDisplayCoverUrl(game), environment.gameApiBaseUrl, 'tile') ??
      'assets/icon/placeholder.png'
    );
  }

  getDetailCoverUrl(game: GameEntry): string {
    const displayCoverUrl = this.getDisplayCoverUrl(game);

    if (typeof displayCoverUrl === 'string' && displayCoverUrl.startsWith('data:image/')) {
      return displayCoverUrl;
    }

    const gameKey = this.getGameKey(game);
    const existing = this.detailCoverUrlByGameKey.get(gameKey);

    if (existing) {
      return existing;
    }

    if (!this.detailCoverLoadingGameKeys.has(gameKey)) {
      void this.loadDetailCoverUrl(game);
    }

    return this.getFallbackCoverUrl(displayCoverUrl, 'detail');
  }

  private getOtherListType(): ListType {
    return this.listType === 'collection' ? 'wishlist' : 'collection';
  }

  private getFallbackCoverUrl(
    coverUrl: string | null | undefined,
    variant: 'thumb' | 'detail'
  ): string {
    const normalized = typeof coverUrl === 'string' ? coverUrl.trim() : '';

    if (!normalized) {
      return 'assets/icon/placeholder.png';
    }

    if (variant === 'thumb' && normalized.includes('cdn.thegamesdb.net/images/')) {
      return normalized.replace(/\/images\/(?:original|large|medium)\//, '/images/small/');
    }

    return this.withIgdbRetinaVariant(normalized);
  }

  private withIgdbRetinaVariant(url: string): string {
    return url.replace(
      /(\/igdb\/image\/upload\/)(t_[^/]+)(\/)/,
      (_match, prefix: string, sizeToken: string, suffix: string) => {
        if (sizeToken.endsWith('_2x')) {
          return `${prefix}${sizeToken}${suffix}`;
        }

        return `${prefix}${sizeToken}_2x${suffix}`;
      }
    );
  }

  private getDisplayCoverUrl(game: GameEntry): string | null {
    const customCoverUrl =
      typeof game.customCoverUrl === 'string' ? game.customCoverUrl.trim() : '';
    const safeCustomCoverUrl = this.resolveSafeCustomCoverUrl(customCoverUrl);

    if (safeCustomCoverUrl !== null) {
      return safeCustomCoverUrl;
    }

    return game.coverUrl;
  }

  private resolveSafeCustomCoverUrl(value: string): string | null {
    if (!value) {
      return null;
    }

    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) {
      return value;
    }

    if (!/^(https?:\/\/|\/\/)/i.test(value)) {
      return null;
    }

    return sanitizeExternalHttpUrlString(value);
  }

  private async loadRowCoverUrl(game: GameEntry): Promise<void> {
    const gameKey = this.getGameKey(game);
    const displayCoverUrl = this.getDisplayCoverUrl(game);

    if (typeof displayCoverUrl === 'string' && displayCoverUrl.startsWith('data:image/')) {
      this.rowCoverUrlByGameKey.set(gameKey, displayCoverUrl);
      this.changeDetectorRef.markForCheck();
      return;
    }

    if (this.rowCoverLoadingGameKeys.has(gameKey)) {
      return;
    }

    this.rowCoverLoadingGameKeys.add(gameKey);

    try {
      const resolved = await this.imageCacheService.resolveImageUrl(
        gameKey,
        displayCoverUrl,
        'thumb'
      );
      this.rowCoverUrlByGameKey.set(gameKey, resolved);
      this.changeDetectorRef.markForCheck();
    } catch {
      this.rowCoverUrlByGameKey.set(gameKey, this.getFallbackCoverUrl(displayCoverUrl, 'thumb'));
      this.changeDetectorRef.markForCheck();
    } finally {
      this.rowCoverLoadingGameKeys.delete(gameKey);
    }
  }

  private async loadDetailCoverUrl(game: GameEntry): Promise<void> {
    const gameKey = this.getGameKey(game);
    const displayCoverUrl = this.getDisplayCoverUrl(game);

    if (typeof displayCoverUrl === 'string' && displayCoverUrl.startsWith('data:image/')) {
      this.detailCoverUrlByGameKey.set(gameKey, displayCoverUrl);
      this.changeDetectorRef.markForCheck();
      return;
    }

    if (this.detailCoverLoadingGameKeys.has(gameKey)) {
      return;
    }

    this.detailCoverLoadingGameKeys.add(gameKey);

    try {
      const resolved = await this.imageCacheService.resolveImageUrl(
        gameKey,
        displayCoverUrl,
        'detail'
      );
      this.detailCoverUrlByGameKey.set(gameKey, resolved);
      this.changeDetectorRef.markForCheck();
    } catch {
      this.detailCoverUrlByGameKey.set(
        gameKey,
        this.getFallbackCoverUrl(displayCoverUrl, 'detail')
      );
      this.changeDetectorRef.markForCheck();
    } finally {
      this.detailCoverLoadingGameKeys.delete(gameKey);
    }
  }

  private toggleGameSelection(gameKey: string): void {
    if (this.selectedGameKeys.has(gameKey)) {
      this.selectedGameKeys.delete(gameKey);
    } else {
      this.selectedGameKeys.add(gameKey);
    }

    if (this.selectedGameKeys.size === 0) {
      this.selectionModeActive = false;
    }

    this.emitSelectionState();
  }

  private syncSelectionWithDisplayedGames(): void {
    if (!this.selectionModeActive) {
      return;
    }

    const displayedIds = new Set(this.getSelectableGames().map((game) => this.getGameKey(game)));
    this.selectedGameKeys.forEach((gameKey) => {
      if (!displayedIds.has(gameKey)) {
        this.selectedGameKeys.delete(gameKey);
      }
    });

    if (this.selectedGameKeys.size === 0) {
      this.selectionModeActive = false;
    }
  }

  private pruneDetailGamePayloadCache(games: readonly GameEntry[]): void {
    if (!(this.detailGamePayloadByGameKey instanceof Map)) {
      return;
    }

    const activeGameKeys = new Set(games.map((game) => this.getGameKey(game)));

    for (const key of this.detailGamePayloadByGameKey.keys()) {
      if (!activeGameKeys.has(key)) {
        this.detailGamePayloadByGameKey.delete(key);
      }
    }
  }

  private clearDetailGamePayloadCache(): void {
    if (!(this.detailGamePayloadByGameKey instanceof Map)) {
      return;
    }

    this.detailGamePayloadByGameKey.clear();
  }

  private emitSelectionState(): void {
    this.selectionStateChange.emit({
      active: this.selectionModeActive,
      selectedCount: this.selectedGameKeys.size,
      allDisplayedSelected: this.isAllDisplayedSelected(),
    });
  }

  private syncExpandedSectionKeys(sections: GameGroupSection[]): void {
    const validSectionKeys = new Set(sections.map((section) => section.key));
    const nextExpandedKeys = this.expandedSectionKeys.filter((sectionKey) =>
      validSectionKeys.has(sectionKey)
    );
    let removedRenderedKey = false;

    for (const renderedKey of this.renderedSectionKeys) {
      if (!validSectionKeys.has(renderedKey)) {
        this.renderedSectionKeys.delete(renderedKey);
        removedRenderedKey = true;
      }
    }

    if (nextExpandedKeys.length !== this.expandedSectionKeys.length) {
      this.expandedSectionKeys = nextExpandedKeys;
      this.markExpandedSectionsAsRendered(nextExpandedKeys);
      if (removedRenderedKey) {
        this.changeDetectorRef.markForCheck();
      }
      return;
    }

    for (let index = 0; index < nextExpandedKeys.length; index += 1) {
      if (nextExpandedKeys[index] !== this.expandedSectionKeys[index]) {
        this.expandedSectionKeys = nextExpandedKeys;
        this.markExpandedSectionsAsRendered(nextExpandedKeys);
        if (removedRenderedKey) {
          this.changeDetectorRef.markForCheck();
        }
        return;
      }
    }

    this.markExpandedSectionsAsRendered(nextExpandedKeys);
    if (removedRenderedKey) {
      this.changeDetectorRef.markForCheck();
    }
  }

  private markExpandedSectionsAsRendered(sectionKeys: readonly string[]): void {
    sectionKeys.forEach((sectionKey) => {
      const normalized = sectionKey.trim();

      if (normalized.length > 0) {
        this.renderedSectionKeys.add(normalized);
      }
    });
  }

  private openExternalUrl(url: string): void {
    this.debugLogService.trace('browser.open_url', { url });
    openExternalUrl(url);
  }

  private getSelectedGames(): GameEntry[] {
    const selectedKeys = this.selectedGameKeys;
    return this.getSelectableGames().filter((game) => selectedKeys.has(this.getGameKey(game)));
  }

  /**
   * Group by platform lists each platform of a grouped game in its own section, as its own row,
   * so rows are selected one by one there. Everywhere else a grouped card is one item.
   */
  private isPlatformSplit(): boolean {
    return this.groupBy === 'platform' && (this.rowsByCardKey?.size ?? 0) > 0;
  }

  /** What the list lets you select: cards, or each platform row under Group by platform. */
  private getSelectableGames(): GameEntry[] {
    if (!this.isPlatformSplit()) {
      return this.displayedGames;
    }

    return this.displayedGames.flatMap(
      (game) => this.rowsByCardKey?.get(this.getGameKey(game)) ?? [game]
    );
  }

  /** The rows one list item stands for: a grouped card's matching platforms, else itself. */
  private getCardRows(game: GameEntry): GameEntry[] {
    if (this.isPlatformSplit()) {
      return [game];
    }

    return this.rowsByCardKey?.get(this.getGameKey(game)) ?? [game];
  }

  /**
   * A Collection game's platforms for the detail page, when it has two or more: primary first
   * when grouped, else by date added. Null for one platform and outside the Collection.
   */
  getDetailPlatformGroup(game: GameEntry): DetailPlatformGroup | null {
    if (game.listType !== 'collection') {
      return null;
    }

    const settings = this.platformGroupSettingsService.getSettings();
    const cache = this.detailPlatformGroupCache;
    if (
      cache &&
      cache.games === this.latestListGames &&
      cache.settings === settings &&
      cache.igdbGameId === game.igdbGameId
    ) {
      return cache.group;
    }

    const rows = this.latestListGames.filter(
      (row) => row.igdbGameId === game.igdbGameId && row.listType === 'collection'
    );
    let group: DetailPlatformGroup | null = null;

    if (rows.length > 1) {
      const grouped = !settings.ungroupedGameIds.includes(game.igdbGameId);
      const [ordered] = groupGamesByPlatform(rows, {
        primaryPlatforms: settings.primaryPlatforms,
        ungroupedGameIds: [],
      });
      group = {
        rows: ordered.rows,
        primary: resolvePrimaryRow(rows, settings.primaryPlatforms).primary,
        grouped,
      };
    }

    this.detailPlatformGroupCache = {
      games: this.latestListGames,
      settings,
      igdbGameId: game.igdbGameId,
      group,
    };
    return group;
  }

  getDetailPlatformStatusLabel(row: GameEntry): string {
    return row.status ? getGameStatusLabel(row.status) : 'No status';
  }

  /** Shows another platform of the open game, keeping the back stack. */
  onDetailPlatformSelect(row: GameEntry): void {
    if (this.selectedGame && this.getGameKey(this.selectedGame) === this.getGameKey(row)) {
      return;
    }

    if (this.shouldBlockDetailNavigationForUnsavedNotes()) {
      void this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    this.openGameDetailInternal(row);
  }

  async makeDetailPlatformPrimary(game: GameEntry): Promise<void> {
    this.platformGroupSettingsService.setPrimaryPlatform(game.igdbGameId, game.platformIgdbId);
    this.changeDetectorRef.markForCheck();
    await this.presentToast(
      `${this.getGameDisplayPlatformLabel(game)} is now the primary platform for ${this.getGameDisplayTitle(game)}.`
    );
  }

  async setDetailGameGrouped(game: GameEntry, grouped: boolean): Promise<void> {
    this.platformGroupSettingsService.setGrouped(game.igdbGameId, grouped);
    this.changeDetectorRef.markForCheck();
    await this.presentToast(
      grouped
        ? `${this.getGameDisplayTitle(game)} now shows as one card.`
        : `${this.getGameDisplayTitle(game)} now shows a card for each platform.`
    );
  }

  /** The selected cards' platform rows: every matching platform of a grouped card. */
  private getSelectedRows(): GameEntry[] {
    return this.getSelectedGames().flatMap((game) => this.getCardRows(game));
  }

  private formatGameAndPlatformCount(gameCount: number, rowCount: number): string {
    const games = `${String(gameCount)} game${gameCount === 1 ? '' : 's'}`;
    return rowCount > gameCount ? `${games} (${String(rowCount)} platforms)` : games;
  }

  /**
   * The game's title, naming the platforms when the game is on several in the Collection:
   * "Hades on PC and Switch". Just the title for a one-platform game or outside the Collection.
   */
  private describeGameOnRows(game: GameEntry, rows: GameEntry[]): string {
    const title = this.getGameDisplayTitle(game);

    if (!this.getDetailPlatformGroup(game)) {
      return title;
    }

    const names = rows.map((row) => this.getGameDisplayPlatformLabel(row));
    const platforms =
      names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
        : names[0];
    return `${title} on ${platforms}`;
  }

  /** Sentence saying the game's other Collection platforms stay, or '' when `rows` are all of them. */
  private describeOtherPlatformsKept(game: GameEntry, rows: GameEntry[]): string {
    const group = this.getDetailPlatformGroup(game);
    const keptCount = group ? group.rows.length - rows.length : 0;

    if (keptCount <= 0) {
      return '';
    }

    const kept =
      keptCount === 1
        ? ' Its other platform stays in your Collection.'
        : ' Its other platforms stay in your Collection.';
    return `${kept}${this.describeRatingLost(game, rows)}`;
  }

  /** Sentence saying a grouped game loses its only rating with `rows`, or ''. */
  private describeRatingLost(game: GameEntry, rows: GameEntry[]): string {
    const group = this.getDetailPlatformGroup(game);
    const leaving = new Set(rows.map((row) => this.getGameKey(row)));
    const rated = (group?.rows ?? []).filter((row) => normalizeGameRating(row.rating) !== null);

    if (
      !group?.grouped ||
      rated.length === 0 ||
      rated.some((row) => !leaving.has(this.getGameKey(row)))
    ) {
      return '';
    }

    return ` Your rating is on ${this.getGameDisplayPlatformLabel(rated[0])}, so what stays will be unrated.`;
  }

  /** For a row action on a grouped card that changes only the platform the card shows. */
  private describeShownPlatformOnlyForCard(card: GameEntry): string {
    return this.getCardRows(card).length > 1
      ? ` Only ${this.getGameDisplayPlatformLabel(card)} changes. Its other platforms stay as they are.`
      : '';
  }

  /** Selected cards that hold more than one platform; status edits change only the shown one. */
  private getSelectedGroupedCards(cards: GameEntry[]): GameEntry[] {
    return cards.filter((card) => this.getCardRows(card).length > 1);
  }

  /** Sentence for a bulk sheet saying a grouped card changes only the platform it shows. */
  private describeShownPlatformOnly(cards: GameEntry[]): string {
    const grouped = this.getSelectedGroupedCards(cards);

    if (grouped.length === 0) {
      return '';
    }

    if (grouped.length === 1) {
      const [card] = grouped;
      return ` Only ${this.getGameDisplayPlatformLabel(card)} changes for ${this.getGameDisplayTitle(card)}. Its other platforms stay as they are.`;
    }

    return ` ${String(grouped.length)} of them are on more than one platform: only the platform each card shows changes.`;
  }

  private describeShownPlatformOnlyToast(cards: GameEntry[]): string {
    const grouped = this.getSelectedGroupedCards(cards).length;

    if (grouped === 0) {
      return '';
    }

    return grouped === 1
      ? ' Other platforms unchanged.'
      : ` Shown platform only for ${String(grouped)} games.`;
  }

  private getListLabel(listType: ListType): string {
    return listType === 'collection' ? 'Collection' : 'Wishlist';
  }

  private resolveRowActionsPopoverEvent(
    event: Event | undefined,
    slidingItem: IonItemSliding
  ): Event | undefined {
    if (
      event instanceof MouseEvent &&
      Number.isFinite(event.clientX) &&
      Number.isFinite(event.clientY)
    ) {
      return event;
    }

    const eventTarget = event?.target;

    if (eventTarget instanceof Element) {
      const rect = eventTarget.getBoundingClientRect();

      if (rect.width > 0 && rect.height > 0) {
        return new MouseEvent('click', {
          bubbles: true,
          clientX: Math.max(rect.left + 8, rect.right - 8),
          clientY: rect.top + rect.height / 2,
        });
      }
    }

    const slidingElement = (slidingItem as unknown as { el?: Element }).el;

    if (slidingElement instanceof Element) {
      const rect = slidingElement.getBoundingClientRect();

      if (rect.width > 0 && rect.height > 0) {
        return new MouseEvent('click', {
          bubbles: true,
          clientX: Math.max(rect.left + 8, rect.right - 8),
          clientY: rect.top + rect.height / 2,
        });
      }
    }

    return undefined;
  }

  private normalizeFilters(filters: GameListFilters): GameListFilters {
    this.configureFilteringEngine();
    return this.filteringEngine.normalizeFilters(filters);
  }

  private extractPlatforms(games: GameEntry[]): string[] {
    this.configureFilteringEngine();
    return this.filteringEngine.extractPlatforms(games);
  }

  private extractGenres(games: GameEntry[]): string[] {
    return this.filteringEngine.extractGenres(games);
  }

  private extractCollections(games: GameEntry[]): string[] {
    return this.filteringEngine.extractCollections(games);
  }

  private extractGameTypes(games: GameEntry[]): GameType[] {
    return this.filteringEngine.extractGameTypes(games);
  }

  /** Copies are only tracked on Collection games; emits only when the values change. */
  private emitCopyLocationOptions(
    games: GameEntry[],
    manualOnlyPlatformIds: readonly number[]
  ): void {
    if (this.listType !== 'collection') {
      return;
    }
    const options = collectCopyLocationFilterValues(games, manualOnlyPlatformIds);
    const key = options.join('\n');
    if (key === this.lastCopyLocationOptionsKey) {
      return;
    }
    this.lastCopyLocationOptionsKey = key;
    this.copyLocationOptionsChange.emit(options);
  }

  private extractTags(games: GameEntry[]): string[] {
    return this.filteringEngine.extractTags(games);
  }

  private applyFiltersAndSort(
    games: GameEntry[],
    filters: GameListFilters,
    searchQuery: string,
    timePreference: number,
    pricePreference: number
  ): GameEntry[] {
    this.configureFilteringEngine();
    return this.filteringEngine.applyFiltersAndSort(
      games,
      filters,
      searchQuery,
      timePreference,
      pricePreference
    );
  }

  private groupIntoCards(
    allGames: GameEntry[],
    filteredGames: GameEntry[],
    filters: GameListFilters,
    timePreference: number,
    pricePreference: number
  ): GameCardsView {
    return this.filteringEngine.groupIntoCards(
      allGames,
      filteredGames,
      filters.sortField,
      filters.sortDirection,
      timePreference,
      pricePreference,
      filters.hltbMainHoursMin !== null || filters.hltbMainHoursMax !== null
    );
  }

  private buildGroupedView(games: GameEntry[], groupBy: GameGroupByField): GroupedGamesView {
    this.configureFilteringEngine();
    return this.filteringEngine.buildGroupedView(games, groupBy, this.rowsByCardKey ?? new Map());
  }

  private configureFilteringEngine(): void {
    this.filteringEngine.setPlatformOrder(this.platformOrderService.getDefaultOrder());
    this.filteringEngine.setPlatformDisplayNames(
      this.platformCustomizationService.getDisplayNames()
    );
    this.filteringEngine.setManualOnlyPlatformIds(
      this.copySettingsService.getManualOnlyPlatformIds()
    );
    this.filteringEngine.setPlatformGroupSettings(this.platformGroupSettingsService.getSettings());
  }

  private compareTitles(leftTitle: string, rightTitle: string): number {
    const normalizedLeft = this.normalizeTitleForSort(leftTitle);
    const normalizedRight = this.normalizeTitleForSort(rightTitle);
    const normalizedCompare = normalizedLeft.localeCompare(normalizedRight, undefined, {
      sensitivity: 'base',
    });

    if (normalizedCompare !== 0) {
      return normalizedCompare;
    }

    return leftTitle.localeCompare(rightTitle, undefined, { sensitivity: 'base' });
  }

  private normalizeTitleForSort(title: string): string {
    const normalized = typeof title === 'string' ? title.trim() : '';
    return normalized.replace(/^(?:the|a)\s+/i, '');
  }

  private async runBulkAction<T>(
    games: GameEntry[],
    options: {
      loadingPrefix: string;
      concurrency: number;
      interItemDelayMs: number;
      itemTimeoutMs?: number;
    },
    action: (game: GameEntry) => Promise<T>
  ): Promise<BulkActionResult<T>[]> {
    return runBulkActionWithRetry({
      loadingController: this.loadingController,
      games,
      options,
      retryConfig: {
        maxAttempts: GameListComponent.BULK_MAX_ATTEMPTS,
        retryBaseDelayMs: GameListComponent.BULK_RETRY_BASE_DELAY_MS,
        rateLimitFallbackCooldownMs: GameListComponent.BULK_RATE_LIMIT_FALLBACK_COOLDOWN_MS,
      },
      action,
      delay: (ms: number) => this.delay(ms),
      debugLogService: this.debugLogService,
    });
  }

  private async openMetadataFilterSelection(
    kind: MetadataFilterKind,
    values: string[] | undefined,
    title: string
  ): Promise<void> {
    const options = normalizeMetadataOptions(values);

    if (options.length === 0) {
      return;
    }

    if (options.length === 1) {
      this.applyMetadataFilterSelection(kind, options[0]);
      return;
    }

    this.debugLogService.trace('ui.alert.presented', { type: 'metadata_filter_select', kind });
    const alert = await this.alertController.create({
      header: title,
      inputs: options.map((option, index) => ({
        type: 'radio',
        label: option,
        value: option,
        checked: index === 0,
      })),
      buttons: [
        {
          text: 'Cancel',
          role: 'cancel',
          handler: () => {
            this.debugLogService.trace('ui.alert.dismissed', {
              type: 'metadata_filter_select',
              role: 'cancel',
            });
          },
        },
        {
          text: 'Apply',
          handler: (selectedValue: string | undefined) => {
            this.debugLogService.trace('ui.alert.dismissed', {
              type: 'metadata_filter_select',
              role: 'apply',
            });
            if (typeof selectedValue === 'string' && selectedValue.trim().length > 0) {
              this.applyMetadataFilterSelection(kind, selectedValue);
            }
          },
        },
      ],
    });

    await alert.present();
  }

  private applyMetadataFilterSelection(kind: MetadataFilterKind, value: string): void {
    const normalized = value.trim();

    if (normalized.length === 0) {
      return;
    }

    if (this.isNoteDirty || this.isNoteSaving) {
      void this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return;
    }

    this.closeGameDetailModalInternal();
    this.metadataFilterSelected.emit({ kind, value: normalized });
  }

  private async delay(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });
  }

  private async delayReject<T>(ms: number, message: string): Promise<T> {
    await this.delay(ms);
    throw new Error(message);
  }

  private async loadSimilarLibraryGamesForDetail(game: GameEntry): Promise<void> {
    const requestId = ++this.similarLibraryLoadRequestId;

    this.isSimilarLibraryGamesLoading = true;
    this.similarLibraryGames = [];
    this.visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
    this.changeDetectorRef.markForCheck();

    try {
      const [similarResponse, libraryGames] = await Promise.all([
        Promise.race([
          firstValueFrom(
            this.igdbProxyService.getRecommendationSimilar({
              target: this.getRecommendationTargetForListType(),
              igdbGameId: game.igdbGameId,
              platformIgdbId: game.platformIgdbId,
              limit: GameListComponent.SIMILAR_LIBRARY_FETCH_LIMIT,
            })
          ),
          this.delayReject<RecommendationSimilarResponse>(
            GameListComponent.SIMILAR_LIBRARY_LOAD_TIMEOUT_MS,
            'similar_library_recommendations_timeout'
          ),
        ]),
        Promise.race([
          this.gameShelfService.listLibraryGames(),
          this.delayReject<GameEntry[]>(10000, 'similar_library_load_timeout'),
        ]),
      ]);

      if (requestId !== this.similarLibraryLoadRequestId) {
        return;
      }

      const libraryByIdentity = new Map<string, GameEntry>();
      for (const entry of libraryGames) {
        libraryByIdentity.set(this.getGameKey(entry), entry);
      }

      this.similarLibraryGames = similarResponse.items
        .map((item) => {
          const game =
            libraryByIdentity.get(`${item.igdbGameId}::${String(item.platformIgdbId)}`) ?? null;
          if (!game) {
            return null;
          }

          return { game } satisfies SimilarLibraryGameRow;
        })
        .filter((entry): entry is SimilarLibraryGameRow => entry !== null);
      this.visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
    } catch {
      if (requestId === this.similarLibraryLoadRequestId) {
        this.similarLibraryGames = [];
        this.visibleSimilarLibraryGamesCount = GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
      }
    } finally {
      if (requestId === this.similarLibraryLoadRequestId) {
        this.isSimilarLibraryGamesLoading = false;
        this.changeDetectorRef.markForCheck();
      }
    }
  }

  onSimilarDetailModeChange(value: unknown): void {
    const mode = value === 'library' || value === 'discovery' ? value : null;
    if (!mode || this.similarDetailMode === mode) {
      return;
    }

    this.similarDetailMode = mode;
    this.changeDetectorRef.markForCheck();

    if (!this.selectedGame) {
      return;
    }

    if (mode === 'library') {
      if (this.similarLibraryGames.length === 0 && !this.isSimilarLibraryGamesLoading) {
        void this.loadSimilarLibraryGamesForDetail(this.selectedGame);
      }
      return;
    }

    if (this.similarDiscoveryGames.length === 0 && !this.isSimilarDiscoveryGamesLoading) {
      void this.loadSimilarDiscoveryGamesForDetail(this.selectedGame);
    }
  }

  private async loadSimilarDiscoveryGamesForDetail(game: GameEntry): Promise<void> {
    const requestId = ++this.similarDiscoveryLoadRequestId;

    this.isSimilarDiscoveryGamesLoading = true;
    this.similarDiscoveryGames = [];
    this.visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.changeDetectorRef.markForCheck();

    try {
      const response = await Promise.race([
        firstValueFrom(
          this.igdbProxyService.getRecommendationSimilar({
            target: 'DISCOVERY',
            igdbGameId: game.igdbGameId,
            platformIgdbId: game.platformIgdbId,
            limit: GameListComponent.SIMILAR_DISCOVERY_FETCH_LIMIT,
          })
        ),
        this.delayReject<RecommendationSimilarResponse>(
          GameListComponent.SIMILAR_DISCOVERY_LOAD_TIMEOUT_MS,
          'similar_discovery_load_timeout'
        ),
      ]);

      if (requestId !== this.similarDiscoveryLoadRequestId) {
        return;
      }

      await this.ensureSimilarDiscoveryDisplayMetadata(response.items);

      if (requestId !== this.similarDiscoveryLoadRequestId) {
        return;
      }

      this.similarDiscoveryGames = response.items.map((item) => {
        const metadata =
          this.recommendationDisplayMetadata.get(
            this.buildRecommendationIdentityKey(item.igdbGameId, item.platformIgdbId)
          ) ?? null;

        return {
          igdbGameId: item.igdbGameId,
          platformIgdbId: item.platformIgdbId,
          title: metadata?.title ?? `Game #${item.igdbGameId}`,
          coverUrl: metadata?.coverUrl ?? null,
          platformLabel: metadata?.platformLabel ?? `Platform ${String(item.platformIgdbId)}`,
          releaseYear: metadata?.releaseYear ?? null,
        } satisfies SimilarDiscoveryGameRow;
      });
      this.visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    } catch {
      if (requestId === this.similarDiscoveryLoadRequestId) {
        this.similarDiscoveryGames = [];
        this.visibleSimilarDiscoveryGamesCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
      }
    } finally {
      if (requestId === this.similarDiscoveryLoadRequestId) {
        this.isSimilarDiscoveryGamesLoading = false;
        this.changeDetectorRef.markForCheck();
      }
    }
  }

  private getRecommendationTargetForListType(): RecommendationTarget {
    return this.listType === 'collection' ? 'BACKLOG' : 'WISHLIST';
  }

  getSimilarGamePlatformLabel(row: SimilarLibraryGameRow): string {
    const displayPlatform = this.getGameDisplayPlatform(row.game);
    return this.getPlatformLabel(displayPlatform.name, displayPlatform.igdbId);
  }

  getVisibleSimilarLibraryGames(): SimilarLibraryGameRow[] {
    return this.similarLibraryGames.slice(0, this.visibleSimilarLibraryGamesCount);
  }

  getVisibleSimilarDiscoveryGames(): SimilarDiscoveryGameRow[] {
    return this.getFilteredSimilarDiscoveryGames().slice(0, this.visibleSimilarDiscoveryGamesCount);
  }

  getTotalSimilarDiscoveryGames(): number {
    return this.getFilteredSimilarDiscoveryGames().length;
  }

  canLoadMoreSimilarLibraryGames(): boolean {
    return this.visibleSimilarLibraryGamesCount < this.similarLibraryGames.length;
  }

  canLoadMoreSimilarDiscoveryGames(): boolean {
    return this.visibleSimilarDiscoveryGamesCount < this.getTotalSimilarDiscoveryGames();
  }

  loadMoreSimilarLibraryGames(): void {
    this.visibleSimilarLibraryGamesCount += GameListComponent.SIMILAR_LIBRARY_PAGE_SIZE;
  }

  loadMoreSimilarDiscoveryGames(): void {
    this.visibleSimilarDiscoveryGamesCount += GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
  }

  onSimilarDiscoveryRowClick(row: SimilarDiscoveryGameRow): void {
    if (this.isRecommendationGameIgnored(row.igdbGameId)) {
      return;
    }

    void this.openSimilarDiscoveryDetail(row);
  }

  private async openSimilarDiscoveryDetail(row: SimilarDiscoveryGameRow): Promise<void> {
    if (this.isRecommendationGameIgnored(row.igdbGameId)) {
      return;
    }

    this.debugLogService.trace('modal.similar_discovery.opened', {
      igdbGameId: row.igdbGameId,
      title: row.title,
    });
    this.isSimilarDiscoveryDetailModalOpen = true;
    this.isSimilarDiscoveryDetailLoading = true;
    this.similarDiscoveryDetailErrorMessage = '';
    this.similarDiscoveryDetail = null;
    this.isSimilarDiscoveryInLibrary = false;
    this.isSimilarDiscoveryAddLoading = false;
    this.similarDiscoveryDetailRelatedGames = [];
    this.visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryDetailRelatedLoading = false;
    this.similarDiscoveryDetailRelatedError = '';
    this.changeDetectorRef.markForCheck();

    try {
      const localEntry = await this.gameShelfService.findGameByIdentity(
        row.igdbGameId,
        row.platformIgdbId
      );

      if (localEntry) {
        this.similarDiscoveryDetail = localEntry;
        this.isSimilarDiscoveryInLibrary = true;
        return;
      }

      const catalog = await firstValueFrom(this.igdbProxyService.getGameById(row.igdbGameId));
      this.similarDiscoveryDetail = this.withCatalogPlatformContext(catalog, row.platformIgdbId);
      void this.loadSimilarDiscoveryDetailRelatedGames(row.igdbGameId, row.platformIgdbId);
    } catch (error) {
      this.similarDiscoveryDetailErrorMessage =
        error instanceof Error ? error.message : 'Unable to load game details.';
    } finally {
      this.isSimilarDiscoveryDetailLoading = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  closeSimilarDiscoveryDetailModal(): void {
    this.isSimilarDiscoveryDetailModalOpen = false;
    this.isSimilarDiscoveryDetailLoading = false;
    this.similarDiscoveryDetailErrorMessage = '';
    this.similarDiscoveryDetail = null;
    this.isSimilarDiscoveryInLibrary = false;
    this.isSimilarDiscoveryAddLoading = false;
    this.similarDiscoveryDetailRelatedGames = [];
    this.visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.isSimilarDiscoveryDetailRelatedLoading = false;
    this.similarDiscoveryDetailRelatedError = '';
    this.similarDiscoveryDetailLoadRequestId += 1;
    this.changeDetectorRef.markForCheck();
  }

  async addSimilarDiscoveryDetailToLibrary(): Promise<void> {
    if (
      this.isSimilarDiscoveryInLibrary ||
      this.isSimilarDiscoveryAddLoading ||
      !this.similarDiscoveryDetail ||
      this.isLibraryEntry(this.similarDiscoveryDetail)
    ) {
      return;
    }

    const listType = await this.pickListTypeForAdd();
    if (!listType) {
      return;
    }

    this.isSimilarDiscoveryAddLoading = true;
    this.changeDetectorRef.markForCheck();

    try {
      const addResult = await this.addToLibraryWorkflow.addToLibrary(
        this.similarDiscoveryDetail,
        listType
      );
      if (addResult.status === 'added' && addResult.entry) {
        this.similarDiscoveryDetail = addResult.entry;
      }
      if (addResult.status === 'added' || addResult.status === 'duplicate') {
        this.isSimilarDiscoveryInLibrary = true;
      }
    } finally {
      this.isSimilarDiscoveryAddLoading = false;
      this.changeDetectorRef.markForCheck();
    }
  }

  get isSimilarDiscoveryDetailIgnored(): boolean {
    return (
      !!this.similarDiscoveryDetail &&
      this.isRecommendationGameIgnored(this.similarDiscoveryDetail.igdbGameId)
    );
  }

  ignoreSimilarDiscoveryDetailGame(): void {
    const detail = this.similarDiscoveryDetail;
    if (!detail) {
      return;
    }

    this.recommendationIgnoreService.ignoreGame({
      igdbGameId: detail.igdbGameId,
      title: detail.title,
    });
    this.closeSimilarDiscoveryDetailModal();
  }

  getVisibleSimilarDiscoveryDetailRelatedGames(): SimilarDiscoveryGameRow[] {
    return this.getFilteredSimilarDiscoveryDetailRelatedGames().slice(
      0,
      this.visibleSimilarDiscoveryDetailRelatedCount
    );
  }

  getTotalSimilarDiscoveryDetailRelatedGames(): number {
    return this.getFilteredSimilarDiscoveryDetailRelatedGames().length;
  }

  canLoadMoreSimilarDiscoveryDetailRelatedGames(): boolean {
    return (
      this.visibleSimilarDiscoveryDetailRelatedCount <
      this.getTotalSimilarDiscoveryDetailRelatedGames()
    );
  }

  loadMoreSimilarDiscoveryDetailRelatedGames(): void {
    this.visibleSimilarDiscoveryDetailRelatedCount += GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
  }

  private async loadSimilarDiscoveryDetailRelatedGames(
    igdbGameId: string,
    platformIgdbId: number
  ): Promise<void> {
    const requestId = ++this.similarDiscoveryDetailLoadRequestId;
    this.isSimilarDiscoveryDetailRelatedLoading = true;
    this.similarDiscoveryDetailRelatedGames = [];
    this.visibleSimilarDiscoveryDetailRelatedCount = GameListComponent.SIMILAR_DISCOVERY_PAGE_SIZE;
    this.similarDiscoveryDetailRelatedError = '';
    this.changeDetectorRef.markForCheck();

    try {
      const response = await Promise.race([
        firstValueFrom(
          this.igdbProxyService.getRecommendationSimilar({
            target: 'DISCOVERY',
            igdbGameId,
            platformIgdbId,
            limit: GameListComponent.SIMILAR_DISCOVERY_FETCH_LIMIT,
          })
        ),
        this.delayReject<RecommendationSimilarResponse>(
          GameListComponent.SIMILAR_DISCOVERY_LOAD_TIMEOUT_MS,
          'similar_discovery_detail_load_timeout'
        ),
      ]);

      if (requestId !== this.similarDiscoveryDetailLoadRequestId) {
        return;
      }

      await this.ensureSimilarDiscoveryDisplayMetadata(response.items);
      if (requestId !== this.similarDiscoveryDetailLoadRequestId) {
        return;
      }

      this.similarDiscoveryDetailRelatedGames = response.items
        .filter(
          (item) => !(item.igdbGameId === igdbGameId && item.platformIgdbId === platformIgdbId)
        )
        .map((item) => {
          const metadata =
            this.recommendationDisplayMetadata.get(
              this.buildRecommendationIdentityKey(item.igdbGameId, item.platformIgdbId)
            ) ?? null;

          return {
            igdbGameId: item.igdbGameId,
            platformIgdbId: item.platformIgdbId,
            title: metadata?.title ?? `Game #${item.igdbGameId}`,
            coverUrl: metadata?.coverUrl ?? null,
            platformLabel: metadata?.platformLabel ?? `Platform ${String(item.platformIgdbId)}`,
            releaseYear: metadata?.releaseYear ?? null,
          } satisfies SimilarDiscoveryGameRow;
        });
    } catch (error) {
      if (requestId !== this.similarDiscoveryDetailLoadRequestId) {
        return;
      }
      this.similarDiscoveryDetailRelatedGames = [];
      this.similarDiscoveryDetailRelatedError =
        error instanceof Error ? error.message : 'Unable to load similar recommendations.';
    } finally {
      if (requestId === this.similarDiscoveryDetailLoadRequestId) {
        this.isSimilarDiscoveryDetailRelatedLoading = false;
        this.changeDetectorRef.markForCheck();
      }
    }
  }

  private buildRecommendationIdentityKey(igdbGameId: string, platformIgdbId: number): string {
    return `${igdbGameId}::${String(platformIgdbId)}`;
  }

  private isRecommendationGameIgnored(igdbGameId: string): boolean {
    return this.ignoredRecommendationGameIds.has(igdbGameId);
  }

  private getFilteredSimilarDiscoveryGames(): SimilarDiscoveryGameRow[] {
    const sourceRows = this.similarDiscoveryGames;
    const ignoredIds = this.ignoredRecommendationGameIds;
    if (
      this.cachedFilteredSimilarDiscoveryGames &&
      this.cachedSimilarDiscoveryGamesSource === sourceRows &&
      this.cachedSimilarDiscoveryIgnoredIds === ignoredIds
    ) {
      return this.cachedFilteredSimilarDiscoveryGames;
    }

    const filteredRows =
      ignoredIds.size === 0
        ? sourceRows
        : sourceRows.filter((row) => !this.isRecommendationGameIgnored(row.igdbGameId));

    this.cachedFilteredSimilarDiscoveryGames = filteredRows;
    this.cachedSimilarDiscoveryGamesSource = sourceRows;
    this.cachedSimilarDiscoveryIgnoredIds = ignoredIds;
    return filteredRows;
  }

  private getFilteredSimilarDiscoveryDetailRelatedGames(): SimilarDiscoveryGameRow[] {
    const sourceRows = this.similarDiscoveryDetailRelatedGames;
    const ignoredIds = this.ignoredRecommendationGameIds;
    if (
      this.cachedFilteredSimilarDiscoveryDetailRelatedGames &&
      this.cachedSimilarDiscoveryDetailRelatedSource === sourceRows &&
      this.cachedSimilarDiscoveryDetailRelatedIgnoredIds === ignoredIds
    ) {
      return this.cachedFilteredSimilarDiscoveryDetailRelatedGames;
    }

    const filteredRows =
      ignoredIds.size === 0
        ? sourceRows
        : sourceRows.filter((row) => !this.isRecommendationGameIgnored(row.igdbGameId));

    this.cachedFilteredSimilarDiscoveryDetailRelatedGames = filteredRows;
    this.cachedSimilarDiscoveryDetailRelatedSource = sourceRows;
    this.cachedSimilarDiscoveryDetailRelatedIgnoredIds = ignoredIds;
    return filteredRows;
  }

  private async ensureSimilarDiscoveryDisplayMetadata(
    items: Array<{ igdbGameId: string; platformIgdbId: number }>
  ): Promise<void> {
    const groupedPlatformIds = new Map<string, Set<number>>();

    for (const item of items) {
      const identityKey = this.buildRecommendationIdentityKey(item.igdbGameId, item.platformIgdbId);
      if (this.recommendationDisplayMetadata.has(identityKey)) {
        continue;
      }

      const platformIds = groupedPlatformIds.get(item.igdbGameId);
      if (platformIds) {
        platformIds.add(item.platformIgdbId);
      } else {
        groupedPlatformIds.set(item.igdbGameId, new Set([item.platformIgdbId]));
      }
    }

    if (groupedPlatformIds.size === 0) {
      return;
    }

    await this.populateRecommendationDisplayMetadata(groupedPlatformIds);
  }

  private async populateRecommendationDisplayMetadata(
    groupedPlatformIds: Map<string, Set<number>>
  ): Promise<void> {
    const groupedEntries = Array.from(groupedPlatformIds.entries());

    for (let index = 0; index < groupedEntries.length; index += 4) {
      const batch = groupedEntries.slice(index, index + 4);
      await Promise.all(
        batch.map(async ([igdbGameId, platformIds]) => {
          const catalog =
            this.recommendationCatalogCache.get(igdbGameId) ??
            (await this.fetchRecommendationCatalogResult(igdbGameId));
          if (!catalog) {
            return;
          }

          for (const platformIgdbId of platformIds) {
            this.recommendationDisplayMetadata.set(
              this.buildRecommendationIdentityKey(igdbGameId, platformIgdbId),
              {
                title: catalog.title.trim().length > 0 ? catalog.title : `Game #${igdbGameId}`,
                coverUrl: catalog.coverUrl,
                platformLabel: this.resolveCatalogPlatformLabel(catalog, platformIgdbId),
                releaseYear: catalog.releaseYear ?? null,
              }
            );
          }
        })
      );
    }
  }

  private async fetchRecommendationCatalogResult(
    igdbGameId: string
  ): Promise<GameCatalogResult | null> {
    try {
      const catalog = await firstValueFrom(this.igdbProxyService.getGameById(igdbGameId));
      this.recommendationCatalogCache.set(igdbGameId, catalog);
      return catalog;
    } catch {
      return null;
    }
  }

  private resolveCatalogPlatformLabel(catalog: GameCatalogResult, platformIgdbId: number): string {
    const platformOption = Array.isArray(catalog.platformOptions)
      ? (catalog.platformOptions.find((option) => option.id === platformIgdbId) ?? null)
      : null;

    const platformName =
      platformOption?.name ??
      (catalog.platformIgdbId === platformIgdbId &&
      typeof catalog.platform === 'string' &&
      catalog.platform.trim().length > 0
        ? catalog.platform.trim()
        : null);

    return this.getPlatformLabel(platformName, platformIgdbId);
  }

  private withCatalogPlatformContext(
    catalog: GameCatalogResult,
    platformIgdbId: number
  ): GameCatalogResult {
    return applyGameCatalogPlatformContext(catalog, platformIgdbId);
  }

  private isLibraryEntry(value: GameCatalogResult | GameEntry | null): value is GameEntry {
    if (!value) {
      return false;
    }

    return (
      typeof (value as Partial<GameEntry>).listType === 'string' &&
      ((value as Partial<GameEntry>).listType === 'collection' ||
        (value as Partial<GameEntry>).listType === 'wishlist')
    );
  }

  private async pickListTypeForAdd(): Promise<ListType | null> {
    let selected: ListType = 'collection';
    this.debugLogService.trace('ui.alert.presented', { type: 'add_to_library' });
    const alert = await this.alertController.create({
      header: 'Add to Library',
      message: 'Choose where to save this game.',
      inputs: [
        { type: 'radio', label: 'Collection', value: 'collection', checked: true },
        { type: 'radio', label: 'Wishlist', value: 'wishlist', checked: false },
      ],
      buttons: [
        { text: 'Cancel', role: 'cancel' },
        {
          text: 'Add',
          handler: (value: unknown) => {
            selected = value === 'wishlist' ? 'wishlist' : 'collection';
          },
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'add_to_library', role });
    return role === 'cancel' ? null : selected;
  }

  private getActiveDetailTitleForSearch(): string {
    const activeDetailGame = this.getActiveDetailGameForUi();
    if (activeDetailGame) {
      const activeTitle =
        typeof activeDetailGame.title === 'string' ? activeDetailGame.title.trim() : '';
      if (activeTitle.length > 0) {
        return activeTitle;
      }
    }

    return this.selectedGame?.title.trim() ?? '';
  }

  private getActiveDetailGameForUi(): GameCatalogResult | GameEntry | null {
    if (this.isSimilarDiscoveryDetailModalOpen && this.similarDiscoveryDetail) {
      return this.similarDiscoveryDetail;
    }

    return this.selectedGame;
  }

  private getActiveDetailWebsites(): GameWebsite[] {
    const activeDetailGame = this.getActiveDetailGameForUi();
    return Array.isArray(activeDetailGame?.websites) ? activeDetailGame.websites : [];
  }

  private buildShortcutSearchUrl(provider: DetailWebsiteSearchProvider): string | null {
    return buildDetailWebsiteSearchUrl(this.getActiveDetailTitleForSearch(), provider);
  }

  getGameDisplayTitle(game: GameEntry): string {
    const customTitle = typeof game.customTitle === 'string' ? game.customTitle.trim() : '';

    if (customTitle.length > 0) {
      return customTitle;
    }

    const title = typeof game.title === 'string' ? game.title.trim() : '';
    return title.length > 0 ? title : 'Unknown title';
  }

  getGameDisplayPlatform(game: GameEntry): { name: string; igdbId: number } {
    const customPlatformName =
      typeof game.customPlatform === 'string' ? game.customPlatform.trim() : '';
    const customPlatformIgdbId = this.normalizePlatformSelectionValue(game.customPlatformIgdbId);

    if (customPlatformName.length > 0 && customPlatformIgdbId !== null) {
      return {
        name: customPlatformName,
        igdbId: customPlatformIgdbId,
      };
    }

    return {
      name: game.platform,
      igdbId: game.platformIgdbId,
    };
  }

  /**
   * The platform line on a list row: every matching platform for a grouped card ("PC, PS4"),
   * only the row's own platform where each platform has its own row (group by platform).
   */
  getRowPlatformLabel(game: GameEntry, singlePlatform = false): string {
    const rows = singlePlatform ? undefined : this.rowsByCardKey?.get(this.getGameKey(game));
    if (!rows || rows.length < 2) {
      return this.getGameDisplayPlatformLabel(game);
    }
    return rows.map((row) => this.getGameDisplayPlatformLabel(row)).join(', ');
  }

  getGameDisplayPlatformLabel(game: GameEntry): string {
    const displayPlatform = this.getGameDisplayPlatform(game);
    const label = this.platformCustomizationService
      .getDisplayNameWithAliasSource(displayPlatform.name, displayPlatform.igdbId)
      .trim();
    return label.length > 0 ? label : 'Unknown platform';
  }

  getCompatIndicatorColor(game: GameEntry): string | null {
    if (this.hiddenCompatIndicatorPlatformIds.has(game.platformIgdbId)) {
      return null;
    }

    if (game.compatStatus === 'perfect') {
      return 'compat-perfect';
    }

    if (game.compatStatus === 'playable') {
      return 'compat-playable';
    }

    if (game.compatStatus === 'incomplete') {
      return 'compat-incomplete';
    }

    return null;
  }

  getCompatIndicatorLabel(game: GameEntry): string {
    if (game.compatStatus === 'perfect') {
      return 'Emulation compatibility: Perfect';
    }

    if (game.compatStatus === 'playable') {
      return 'Emulation compatibility: Playable';
    }

    if (game.compatStatus === 'incomplete') {
      return 'Emulation compatibility: Incomplete';
    }

    return '';
  }

  getPlatformLabel(
    platform: string | null | undefined,
    platformIgdbId: number | null | undefined
  ): string {
    const label = this.platformCustomizationService
      .getDisplayNameWithoutAlias(platform, platformIgdbId)
      .trim();
    return label.length > 0 ? label : 'Unknown platform';
  }

  private canShowManualButtonsForSelectedGame(): boolean {
    const game = this.selectedGame;
    if (!game) {
      return false;
    }

    return this.canShowManualButtonsForGame(game);
  }

  private canShowManualButtonsForGame(game: GameEntry): boolean {
    const displayPlatform = this.getGameDisplayPlatform(game);
    const canonicalPlatformIgdbId =
      this.platformCustomizationService.resolveCanonicalPlatformIgdbId(
        displayPlatform.name,
        displayPlatform.igdbId
      );

    return (
      canonicalPlatformIgdbId !== null &&
      GameListComponent.MANUAL_SHORTCUT_PLATFORM_WHITELIST.has(canonicalPlatformIgdbId)
    );
  }

  private canShowRomButtonsForSelectedGame(): boolean {
    const game = this.selectedGame;
    if (!game) {
      return false;
    }

    return this.canShowRomButtonsForGame(game);
  }

  private canShowRomButtonsForGame(game: GameEntry): boolean {
    const displayPlatform = this.getGameDisplayPlatform(game);
    const canonicalPlatformIgdbId =
      this.platformCustomizationService.resolveCanonicalPlatformIgdbId(
        displayPlatform.name,
        displayPlatform.igdbId
      );

    return (
      canonicalPlatformIgdbId !== null && resolveEmulatorJsCore(canonicalPlatformIgdbId) !== null
    );
  }

  private normalizeFilterHours(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      return null;
    }

    return Math.round(value * 10) / 10;
  }

  private selectRowHltbHours(game: GameEntry): number | null {
    const candidates = [game.hltbMainHours, game.hltbMainExtraHours, game.hltbCompletionistHours];

    for (const candidate of candidates) {
      if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
        return candidate;
      }
    }

    return null;
  }

  private async presentToast(
    message: string,
    color: 'primary' | 'danger' | 'warning' = 'primary'
  ): Promise<void> {
    this.debugLogService.trace('ui.toast.presented', { message, color });
    const toast = await this.toastController.create({
      message,
      duration: 1600,
      position: 'bottom',
      color,
    });

    await toast.present();
  }

  private async openImagePickerModal(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    this.debugLogService.trace('modal.image_picker.opened', {
      igdbGameId: this.selectedGame.igdbGameId,
      platformIgdbId: this.selectedGame.platformIgdbId,
      title: this.selectedGame.title,
    });
    const nextState = createOpenedImagePickerState(
      this.imagePickerSearchRequestId,
      this.selectedGame.title
    );
    this.imagePickerSearchRequestId = nextState.imagePickerSearchRequestId;
    this.imagePickerQuery = nextState.imagePickerQuery;
    this.imagePickerResults = nextState.imagePickerResults;
    this.imagePickerIgdbCoverUrl = null;
    this.imagePickerError = nextState.imagePickerError;
    this.isImagePickerLoading = nextState.isImagePickerLoading;
    this.isImagePickerModalOpen = nextState.isImagePickerModalOpen;
    this.changeDetectorRef.markForCheck();
    void this.loadImagePickerIgdbCover(this.selectedGame.igdbGameId);
    await this.runImagePickerSearch();
  }

  private async dismissDetailActionsPopover(): Promise<void> {
    await this.popoverController
      .dismiss(undefined, undefined, this.getDetailActionsPopoverId())
      .catch(() => undefined);
  }

  private async executeExternalMetadataAction(
    action: ExternalMetadataAction,
    provider: ExternalMetadataProvider
  ): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    if (action === 'refresh') {
      if (provider === 'igdb') {
        await this.refreshSelectedGameMetadata();
        return;
      }
      if (provider === 'image') {
        await this.openImagePickerModal();
        return;
      }
      if (provider === 'hltb') {
        await this.refreshSelectedGameCompletionTimes();
        return;
      }
      if (provider === 'review') {
        await this.refreshSelectedGameReviewScore();
        return;
      }
      await this.refreshSelectedGamePricing();
      return;
    }

    if (provider === 'igdb') {
      this.openFixMatchModal();
      return;
    }
    if (provider === 'image') {
      await this.openImagePickerModal();
      return;
    }
    if (provider === 'hltb') {
      await this.openHltbPickerModal(this.selectedGame);
      return;
    }
    if (provider === 'review') {
      await this.openReviewPickerModal(this.selectedGame);
      return;
    }
    if (!this.hasPriceCandidates(this.selectedGame)) {
      await this.presentToast(
        'Fix pricing match is only available for PlayStation and Nintendo Switch games.',
        'warning'
      );
      return;
    }
    this.openPricingPickerModal(this.selectedGame);
    await this.runPricingPickerSearch();
  }

  private async openTagsPicker(game: GameEntry): Promise<void> {
    const tags = await this.gameShelfService.listTags();

    if (tags.length === 0) {
      await this.presentToast('Create a tag first from the Tags page.');
      return;
    }

    let nextTagIds = normalizeTagIds(game.tagIds);
    this.debugLogService.trace('ui.alert.presented', { type: 'game_tags_select' });
    const alert = await this.alertController.create({
      header: 'Game Tags',
      message: `Select tags for ${this.getGameDisplayTitle(game)}.`,
      inputs: tags.map((tag) => buildTagInput(tag, nextTagIds)),
      buttons: [
        {
          text: 'Cancel',
          role: 'cancel',
        },
        {
          text: 'Save',
          role: 'confirm',
          handler: (value: string[] | string | null | undefined) => {
            nextTagIds = parseTagSelection(value);
          },
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'game_tags_select', role });

    if (role !== 'confirm' && role !== 'destructive') {
      return;
    }

    const updated = await this.gameShelfService.setGameTags(
      game.igdbGameId,
      game.platformIgdbId,
      nextTagIds
    );

    this.applyUpdatedGame(updated);

    await this.presentToast('Tags updated.');
  }

  private resetDetailTextExpansion(): void {
    this.detailTextExpanded.summary = false;
    this.detailTextExpanded.storyline = false;
  }

  private resetManualPickerState(): void {
    this.isManualPickerModalOpen = false;
    this.isManualPickerLoading = false;
    this.manualPickerQuery = '';
    this.manualPickerResults = [];
    this.manualPickerError = null;
    this.manualResolvedUrl = null;
    this.manualResolvedRelativePath = null;
    this.manualResolvedSource = null;
    this.manualCatalogUnavailable = false;
    this.manualCatalogUnavailableReason = null;
  }

  private resetRomPickerState(): void {
    this.isRomPickerModalOpen = false;
    this.isRomPickerLoading = false;
    this.romPickerQuery = '';
    this.romPickerResults = [];
    this.romPickerError = null;
    this.romResolvedUrl = null;
    this.romResolvedRelativePath = null;
    this.romResolvedSource = null;
    this.romCatalogUnavailable = false;
    this.romCatalogUnavailableReason = null;
  }

  private resetImagePickerState(): void {
    const nextState = createClosedImagePickerState(this.imagePickerSearchRequestId);
    this.imagePickerSearchRequestId = nextState.imagePickerSearchRequestId;
    this.imagePickerQuery = nextState.imagePickerQuery;
    this.imagePickerResults = nextState.imagePickerResults;
    this.imagePickerIgdbCoverUrl = null;
    this.imagePickerError = nextState.imagePickerError;
    this.isImagePickerLoading = nextState.isImagePickerLoading;
    this.isImagePickerModalOpen = nextState.isImagePickerModalOpen;
  }

  private async loadImagePickerIgdbCover(igdbGameId: string): Promise<void> {
    const coverUrl = await firstValueFrom(this.gameShelfService.getIgdbCoverByGameId(igdbGameId));

    this.ngZone.run(() => {
      if (!this.isImagePickerModalOpen) {
        return;
      }

      if (!this.selectedGame || this.selectedGame.igdbGameId !== igdbGameId) {
        return;
      }

      this.imagePickerIgdbCoverUrl = coverUrl;
      this.imagePickerResults = this.filterOutImagePickerIgdbCover(this.imagePickerResults);
      this.changeDetectorRef.markForCheck();
    });
  }

  private filterOutImagePickerIgdbCover(results: string[]): string[] {
    const igdbCover = this.imagePickerIgdbCoverUrl;

    if (!igdbCover) {
      return results;
    }

    return results.filter((url) => url !== igdbCover);
  }

  private isIgdbCoverUrl(url: string): boolean {
    return /^https:\/\/images\.igdb\.com\/igdb\/image\/upload\//i.test(url.trim());
  }

  private async openHltbPickerModal(game: GameEntry): Promise<void> {
    this.debugLogService.trace('modal.hltb_picker.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    const nextState = createOpenedHltbPickerState(game);
    this.isHltbPickerModalOpen = nextState.isHltbPickerModalOpen;
    this.isHltbPickerLoading = nextState.isHltbPickerLoading;
    this.hasHltbPickerSearched = nextState.hasHltbPickerSearched;
    this.hltbPickerQuery = nextState.hltbPickerQuery;
    this.hltbPickerResults = nextState.hltbPickerResults;
    this.hltbPickerError = nextState.hltbPickerError;
    this.hltbPickerTargetGame = nextState.hltbPickerTargetGame;
    this.changeDetectorRef.markForCheck();
    await this.runHltbPickerSearch();
  }

  private async openReviewPickerModal(game: GameEntry): Promise<void> {
    this.debugLogService.trace('modal.review_picker.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    const nextState = createOpenedReviewPickerState(game);
    this.isReviewPickerModalOpen = nextState.isReviewPickerModalOpen;
    this.isReviewPickerLoading = nextState.isReviewPickerLoading;
    this.hasReviewPickerSearched = nextState.hasReviewPickerSearched;
    this.reviewPickerQuery = nextState.reviewPickerQuery;
    this.reviewPickerResults = nextState.reviewPickerResults;
    this.reviewPickerError = nextState.reviewPickerError;
    this.reviewPickerTargetGame = nextState.reviewPickerTargetGame;
    this.changeDetectorRef.markForCheck();
    await this.runReviewPickerSearch();
  }

  private openPricingPickerModal(game: GameEntry): void {
    this.debugLogService.trace('modal.pricing_picker.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isPricingPickerModalOpen = true;
    this.isPricingPickerLoading = false;
    this.hasPricingPickerSearched = false;
    this.pricingPickerQuery = game.title;
    this.pricingPickerResults = [];
    this.pricingPickerError = null;
    this.pricingPickerTargetGame = game;
    this.changeDetectorRef.markForCheck();
  }

  private resetHltbPickerState(): void {
    const nextState = createClosedHltbPickerState();
    this.isHltbPickerModalOpen = nextState.isHltbPickerModalOpen;
    this.isHltbPickerLoading = nextState.isHltbPickerLoading;
    this.hasHltbPickerSearched = nextState.hasHltbPickerSearched;
    this.hltbPickerQuery = nextState.hltbPickerQuery;
    this.hltbPickerResults = nextState.hltbPickerResults;
    this.hltbPickerError = nextState.hltbPickerError;
    this.hltbPickerTargetGame = nextState.hltbPickerTargetGame;
  }

  private resetReviewPickerState(): void {
    const nextState = createClosedReviewPickerState();
    this.isReviewPickerModalOpen = nextState.isReviewPickerModalOpen;
    this.isReviewPickerLoading = nextState.isReviewPickerLoading;
    this.hasReviewPickerSearched = nextState.hasReviewPickerSearched;
    this.reviewPickerQuery = nextState.reviewPickerQuery;
    this.reviewPickerResults = nextState.reviewPickerResults;
    this.reviewPickerError = nextState.reviewPickerError;
    this.reviewPickerTargetGame = nextState.reviewPickerTargetGame;
  }

  private resetPricingPickerState(): void {
    this.isPricingPickerModalOpen = false;
    this.isPricingPickerLoading = false;
    this.hasPricingPickerSearched = false;
    this.pricingPickerQuery = '';
    this.pricingPickerResults = [];
    this.pricingPickerError = null;
    this.pricingPickerTargetGame = null;
  }

  private dedupePricingCandidates(candidates: PriceMatchCandidate[]): PriceMatchCandidate[] {
    const byKey = new Map<string, PriceMatchCandidate>();

    candidates.forEach((candidate) => {
      const key = `${candidate.title}::${candidate.url ?? ''}::${String(candidate.amount ?? '')}`;
      if (!byKey.has(key)) {
        byKey.set(key, candidate);
      }
    });

    return [...byKey.values()];
  }

  /** PS4/PS5 (PlayStation Store) and Switch (Nintendo eShop): prices with candidates to pick from. */
  hasPriceCandidates(game: Pick<GameEntry, 'platformIgdbId'>): boolean {
    return GameShelfService.hasPriceCandidates(game.platformIgdbId);
  }

  shouldShowExternalMetadataPricingOption(): boolean {
    return (
      !!this.selectedGame &&
      this.selectedGame.listType === 'wishlist' &&
      this.gameShelfService.isPricingSupportedPlatform(this.selectedGame.platformIgdbId)
    );
  }

  areAllSelectedGamesPricingSupported(): boolean {
    const selectedGames = this.getSelectedGames();
    return (
      selectedGames.length > 0 &&
      selectedGames.every(
        (game) =>
          game.listType === 'wishlist' &&
          this.gameShelfService.isPricingSupportedPlatform(game.platformIgdbId)
      )
    );
  }

  private async refreshPricingForBulkGame(game: GameEntry): Promise<GameEntry> {
    if (!this.hasPriceCandidates(game)) {
      return this.gameShelfService.refreshGamePricing(game.igdbGameId, game.platformIgdbId);
    }

    const title = typeof game.title === 'string' ? game.title.trim() : '';

    if (title.length >= 2) {
      try {
        const candidates = await firstValueFrom(
          this.gameShelfService.searchPricingCandidates(game.igdbGameId, game.platformIgdbId, title)
        );
        const candidate = candidates.length > 0 ? candidates[0] : null;

        if (candidate !== null) {
          return await this.gameShelfService.refreshGamePricingWithQuery(
            game.igdbGameId,
            game.platformIgdbId,
            {
              title: candidate.title,
              preferredUrl: candidate.url,
            }
          );
        }
      } catch {
        // Fall back to original lookup when candidate search fails.
      }
    }

    return this.gameShelfService.refreshGamePricing(game.igdbGameId, game.platformIgdbId);
  }

  private async resolveManualForGame(game: GameEntry): Promise<void> {
    this.logManualDebug('manual.resolve.enter', {
      gameKey: this.getGameKey(game),
    });

    if (!this.canShowManualButtonsForGame(game)) {
      this.logManualDebug('manual.resolve.skipped_not_eligible', {
        gameKey: this.getGameKey(game),
      });
      if (this.selectedGame && this.getGameKey(this.selectedGame) === this.getGameKey(game)) {
        this.manualResolvedUrl = null;
        this.manualResolvedRelativePath = null;
        this.manualResolvedSource = null;
        this.manualCatalogUnavailable = false;
        this.manualCatalogUnavailableReason = null;
        this.changeDetectorRef.markForCheck();
      }

      return;
    }

    const requestId = ++this.manualResolutionRequestId;
    const override = this.manualService.getOverride(game);
    this.logManualDebug('manual.resolve.request', {
      gameKey: this.getGameKey(game),
      requestId,
      hasOverride: Boolean(override?.relativePath),
    });

    try {
      const result = await firstValueFrom(
        this.manualService.resolveManual(game, override?.relativePath)
      );

      if (requestId !== this.manualResolutionRequestId) {
        this.logManualDebug('manual.resolve.stale_request', {
          gameKey: this.getGameKey(game),
          requestId,
          currentRequestId: this.manualResolutionRequestId,
        });
        return;
      }

      if (!this.selectedGame || this.getGameKey(this.selectedGame) !== this.getGameKey(game)) {
        this.logManualDebug('manual.resolve.skipped_selected_game_mismatch', {
          gameKey: this.getGameKey(game),
          selectedGameKey: this.selectedGame ? this.getGameKey(this.selectedGame) : null,
        });
        return;
      }

      this.manualCatalogUnavailable = result.unavailable === true;
      this.manualCatalogUnavailableReason = result.reason ?? null;
      this.logManualDebug('manual.resolve.response', {
        gameKey: this.getGameKey(game),
        status: result.status,
        unavailable: this.manualCatalogUnavailable,
        reason: this.manualCatalogUnavailableReason,
        bestMatchRelativePath: result.bestMatch?.relativePath ?? null,
      });

      if (result.bestMatch) {
        this.manualResolvedUrl = result.bestMatch.url;
        this.manualResolvedRelativePath = result.bestMatch.relativePath;
        this.manualResolvedSource = result.bestMatch.source;
      } else {
        this.manualResolvedUrl = null;
        this.manualResolvedRelativePath = null;
        this.manualResolvedSource = null;
      }

      if (override && result.bestMatch?.source !== 'override' && !this.manualCatalogUnavailable) {
        const shouldRemove = await this.confirmManualOverrideRemoval(game);

        if (shouldRemove && this.getGameKey(this.selectedGame) === this.getGameKey(game)) {
          this.manualService.clearOverride(game);
          await this.resolveManualForGame(game);
          return;
        }
      }

      this.changeDetectorRef.markForCheck();
    } catch (error: unknown) {
      this.logManualDebug('manual.resolve.failed', {
        gameKey: this.getGameKey(game),
        error: normalizeHttpError(error),
      });
      if (requestId !== this.manualResolutionRequestId) {
        return;
      }

      this.manualResolvedUrl = null;
      this.manualResolvedRelativePath = null;
      this.manualResolvedSource = null;
      this.manualCatalogUnavailable = true;
      this.manualCatalogUnavailableReason = 'Manual catalog is unavailable.';
      this.changeDetectorRef.markForCheck();
    }
  }

  private async resolveRomForGame(game: GameEntry): Promise<void> {
    if (!this.canShowRomButtonsForGame(game)) {
      if (this.selectedGame && this.getGameKey(this.selectedGame) === this.getGameKey(game)) {
        this.romResolvedUrl = null;
        this.romResolvedRelativePath = null;
        this.romResolvedSource = null;
        this.romCatalogUnavailable = false;
        this.romCatalogUnavailableReason = null;
        this.changeDetectorRef.markForCheck();
      }

      return;
    }

    const requestId = ++this.romResolutionRequestId;
    const override = this.romService.getOverride(game);

    try {
      const result = await firstValueFrom(this.romService.resolveRom(game, override?.relativePath));

      if (requestId !== this.romResolutionRequestId) {
        return;
      }

      if (!this.selectedGame || this.getGameKey(this.selectedGame) !== this.getGameKey(game)) {
        return;
      }

      this.romCatalogUnavailable = result.unavailable === true;
      this.romCatalogUnavailableReason = result.reason ?? null;

      if (result.bestMatch) {
        this.romResolvedUrl = result.bestMatch.url;
        this.romResolvedRelativePath = result.bestMatch.relativePath;
        this.romResolvedSource = result.bestMatch.source;
      } else {
        this.romResolvedUrl = null;
        this.romResolvedRelativePath = null;
        this.romResolvedSource = null;
      }

      if (override && result.bestMatch?.source !== 'override' && !this.romCatalogUnavailable) {
        const shouldRemove = await this.confirmRomOverrideRemoval(game);
        if (shouldRemove && this.getGameKey(this.selectedGame) === this.getGameKey(game)) {
          this.romService.clearOverride(game);
          await this.resolveRomForGame(game);
          return;
        }
      }

      this.changeDetectorRef.markForCheck();
    } catch {
      if (requestId !== this.romResolutionRequestId) {
        return;
      }

      this.romResolvedUrl = null;
      this.romResolvedRelativePath = null;
      this.romResolvedSource = null;
      this.romCatalogUnavailable = true;
      this.romCatalogUnavailableReason = 'ROM catalog is unavailable.';
      this.changeDetectorRef.markForCheck();
    }
  }

  private logManualDebug(eventName: string, payload: Record<string, unknown>): void {
    this.debugLogService.debug(eventName, payload);
  }

  private async confirmManualOverrideRemoval(game: GameEntry): Promise<boolean> {
    this.debugLogService.trace('ui.alert.presented', { type: 'manual_override_removal_confirm' });
    const alert = await this.alertController.create({
      header: 'Manual Not Found',
      message: `Your saved manual match for ${this.getGameDisplayTitle(game)} is no longer available. Remove the custom match and retry auto-match?`,
      buttons: [
        {
          text: 'Keep',
          role: 'cancel',
        },
        {
          text: 'Remove',
          role: 'confirm',
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', {
      type: 'manual_override_removal_confirm',
      role,
    });
    return role === 'confirm';
  }

  private async confirmRomOverrideRemoval(game: GameEntry): Promise<boolean> {
    this.debugLogService.trace('ui.alert.presented', { type: 'rom_override_removal_confirm' });
    const alert = await this.alertController.create({
      header: 'ROM Not Found',
      message: `Your saved ROM match for ${this.getGameDisplayTitle(game)} is no longer available. Remove the custom match and retry auto-match?`,
      buttons: [
        {
          text: 'Keep',
          role: 'cancel',
        },
        {
          text: 'Remove',
          role: 'confirm',
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', {
      type: 'rom_override_removal_confirm',
      role,
    });
    return role === 'confirm';
  }

  private async openStatusPicker(game: GameEntry, note = ''): Promise<void> {
    const currentStatus = normalizeGameStatus(game.status);
    let nextStatus = currentStatus;

    this.debugLogService.trace('ui.alert.presented', { type: 'game_status_select' });
    const alert = await this.alertController.create({
      header: 'Set Status',
      message: `Choose a status for ${this.getGameDisplayTitle(game)}.${note}`,
      inputs: [
        ...this.statusOptions.map((option) => ({
          type: 'radio' as const,
          label: option.label,
          value: option.value,
          checked: currentStatus === option.value,
        })),
      ],
      buttons: [
        {
          text: 'Clear',
          role: 'destructive',
          handler: () => {
            nextStatus = null;
          },
        },
        {
          text: 'Cancel',
          role: 'cancel',
        },
        {
          text: 'Save',
          role: 'confirm',
          handler: (value: string | null | undefined) => {
            nextStatus = normalizeGameStatus(value);
          },
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'game_status_select', role });

    if (role !== 'confirm' && role !== 'destructive') {
      return;
    }

    try {
      const updated = await this.gameShelfService.setGameStatus(
        game.igdbGameId,
        game.platformIgdbId,
        nextStatus
      );

      this.applyUpdatedGame(updated);
    } catch {
      await this.presentToast('Unable to update game status.', 'danger');
    }
  }

  private async openPriorityPicker(game: GameEntry, note = ''): Promise<void> {
    const choice = await this.presentPriorityAlert(
      `Choose a priority for ${this.getGameDisplayTitle(game)}.${note}`,
      resolveEffectiveGamePriority(game),
      'Save'
    );

    if (choice !== undefined) {
      await this.updateGamePriority(game, choice);
    }
  }

  /** The picked priority, null to clear it, or undefined when cancelled. */
  private async presentPriorityAlert(
    message: string,
    current: GamePriority | null,
    confirmText: string
  ): Promise<GamePriority | null | undefined> {
    let choice: GamePriority | null = null;

    this.debugLogService.trace('ui.alert.presented', { type: 'priority_select' });
    const alert = await this.alertController.create({
      header: 'Set Priority',
      message,
      inputs: GAME_PRIORITY_OPTIONS.map((option) => ({
        type: 'radio' as const,
        label: option.label,
        value: option.value,
        checked: current === option.value,
      })),
      buttons: [
        { text: 'Clear', role: 'destructive' },
        { text: 'Cancel', role: 'cancel' },
        {
          text: confirmText,
          role: 'confirm',
          handler: (value: string | null | undefined) => {
            choice = normalizeGamePriority(value);
            // Nothing picked: stay open instead of clearing. Clear is its own button.
            return choice !== null;
          },
        },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'priority_select', role });

    if (role === 'destructive') {
      return null;
    }

    return role === 'confirm' ? choice : undefined;
  }

  private async updateGamePriority(game: GameEntry, priority: GamePriority | null): Promise<void> {
    try {
      const updated = await this.gameShelfService.setGamePriority(
        game.igdbGameId,
        game.platformIgdbId,
        priority
      );
      this.applyUpdatedGame(updated);
      await this.presentToast(
        priority === null ? 'Game priority cleared.' : 'Game priority updated.'
      );
    } catch {
      await this.presentToast('Unable to update game priority.', 'danger');
    }
  }

  private applyUpdatedGame(
    updated: GameEntry,
    options: { refreshCover?: boolean; refreshManual?: boolean; refreshSimilar?: boolean } = {}
  ): void {
    const shouldRefreshManual = options.refreshManual ?? true;
    const shouldRefreshSimilar = options.refreshSimilar ?? true;

    if (this.selectedGame && this.getGameKey(this.selectedGame) === this.getGameKey(updated)) {
      this.selectedGame = updated;
      const normalizedUpdatedNotes = this.normalizeNotesValue(updated.notes);
      this.savedNoteValue = normalizedUpdatedNotes;

      if (!this.isNoteDirty) {
        this.noteDraft = normalizedUpdatedNotes;
      }

      if (shouldRefreshSimilar) {
        void this.loadSimilarLibraryGamesForDetail(updated);
      }

      if (shouldRefreshManual) {
        void this.resolveManualForGame(updated);
        void this.resolveRomForGame(updated);
      }
    }

    if (options.refreshCover) {
      const gameKey = this.getGameKey(updated);
      this.rowCoverUrlByGameKey.delete(gameKey);
      this.detailCoverUrlByGameKey.delete(gameKey);
      void this.loadRowCoverUrl(updated);
      void this.loadDetailCoverUrl(updated);
    }

    this.changeDetectorRef.markForCheck();
  }

  private scheduleNotesAutosave(delayMs = GameListComponent.NOTES_AUTOSAVE_DEBOUNCE_MS): void {
    if (!this.isNotesOpen || !this.selectedGame) {
      return;
    }

    if (this.notesAutosaveTimeoutId !== null) {
      window.clearTimeout(this.notesAutosaveTimeoutId);
      this.notesAutosaveTimeoutId = null;
    }

    if (!this.isNoteDirty) {
      return;
    }

    this.notesAutosaveTimeoutId = window.setTimeout(() => {
      this.notesAutosaveTimeoutId = null;
      void this.persistNotesAutosave();
    }, delayMs);
  }

  private async persistNotesAutosave(): Promise<void> {
    if (!this.selectedGame) {
      return;
    }

    if (this.isNoteSaving) {
      this.scheduleNotesAutosave();
      return;
    }

    const html = this.notesEditor ? this.notesEditor.getHTML() : this.noteDraft;
    const normalizedNotes = this.normalizeNotesValue(html);

    if (this.areNotesEquivalent(normalizedNotes, this.savedNoteValue)) {
      this.notesAutosaveFailureCount = 0;
      this.isNoteDirty = false;
      this.changeDetectorRef.markForCheck();
      return;
    }

    this.isNoteSaving = true;
    this.changeDetectorRef.markForCheck();

    try {
      const updated = await this.gameShelfService.setGameNotes(
        this.selectedGame.igdbGameId,
        this.selectedGame.platformIgdbId,
        normalizedNotes
      );
      // Notes edits do not affect manuals/similar games; skip those refreshes for frequent autosaves.
      this.applyUpdatedGame(updated, { refreshManual: false, refreshSimilar: false });
      // applyUpdatedGame() sets savedNoteValue from the normalized persisted payload.
      const persistedNotes = this.savedNoteValue;
      this.noteDraft = persistedNotes;
      const currentEditorNotes = this.normalizeNotesValue(
        this.notesEditor?.getHTML() ?? this.noteDraft
      );

      if (!this.areNotesEquivalent(currentEditorNotes, persistedNotes)) {
        this.notesEditor?.commands.setContent(toNotesEditorContent(persistedNotes), {
          emitUpdate: false,
        });
      }
      this.notesAutosaveFailureCount = 0;
    } catch {
      this.notesAutosaveFailureCount += 1;
      if (
        this.notesAutosaveFailureCount === 1 ||
        this.notesAutosaveFailureCount === GameListComponent.NOTES_AUTOSAVE_MAX_FAILURES
      ) {
        const message =
          this.notesAutosaveFailureCount === GameListComponent.NOTES_AUTOSAVE_MAX_FAILURES
            ? 'Auto-save paused after repeated failures. Edit notes to retry.'
            : 'Unable to auto-save notes.';
        await this.presentToast(message, 'danger');
      }
    } finally {
      this.isNoteSaving = false;
      const currentNotes = this.normalizeNotesValue(this.notesEditor?.getHTML() ?? this.noteDraft);
      this.isNoteDirty = !this.areNotesEquivalent(currentNotes, this.savedNoteValue);
      if (this.isNoteDirty) {
        if (this.notesAutosaveFailureCount < GameListComponent.NOTES_AUTOSAVE_MAX_FAILURES) {
          this.scheduleNotesAutosave(this.getNotesAutosaveRetryDelayMs());
        }
      }
      this.changeDetectorRef.markForCheck();
    }
  }

  private getNotesAutosaveRetryDelayMs(): number {
    if (this.notesAutosaveFailureCount <= 0) {
      return GameListComponent.NOTES_AUTOSAVE_DEBOUNCE_MS;
    }

    return Math.min(
      GameListComponent.NOTES_AUTOSAVE_RETRY_MAX_DELAY_MS,
      GameListComponent.NOTES_AUTOSAVE_RETRY_BASE_DELAY_MS *
        2 ** (this.notesAutosaveFailureCount - 1)
    );
  }

  private normalizeNotesValue(value: string | null | undefined): string {
    return normalizeEditorNotesValue(value);
  }

  private areNotesEquivalent(
    left: string | null | undefined,
    right: string | null | undefined
  ): boolean {
    return normalizeEditorNotesComparable(left) === normalizeEditorNotesComparable(right);
  }

  private shouldBlockDetailNavigationForUnsavedNotes(): boolean {
    return this.isGameDetailModalOpen && (this.isNoteDirty || this.isNoteSaving);
  }

  private async canDismissNotesGuard(): Promise<boolean> {
    if (!this.isNoteDirty && !this.isNoteSaving) {
      return true;
    }

    if (this.isNoteSaving) {
      await this.presentToast('Notes are still saving. Please wait a moment.', 'warning');
      return false;
    }

    if (await this.confirmDiscardPausedNotes()) {
      this.resetNotesToLastSaved();
      return true;
    }

    await this.presentToast('Notes have unsaved changes. Please wait for auto-save.', 'warning');
    return false;
  }

  private async confirmDiscardPausedNotes(): Promise<boolean> {
    if (!this.isNotesAutosavePaused()) {
      return false;
    }

    this.debugLogService.trace('ui.alert.presented', { type: 'discard_notes_confirm' });
    const alert = await this.alertController.create({
      header: 'Discard unsaved notes?',
      message:
        'Auto-save is paused after repeated failures. Discard unsaved note changes and close?',
      buttons: [
        { text: 'Keep editing', role: 'cancel' },
        { text: 'Discard', role: 'destructive' },
      ],
    });

    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'discard_notes_confirm', role });
    return role === 'destructive';
  }

  private resetNotesToLastSaved(): void {
    this.noteDraft = this.savedNoteValue;
    this.notesEditor?.commands.setContent(toNotesEditorContent(this.savedNoteValue), {
      emitUpdate: false,
    });
    this.isNoteDirty = false;
    this.notesAutosaveFailureCount = 0;
    this.changeDetectorRef.markForCheck();
  }

  private isNotesAutosavePaused(): boolean {
    return (
      this.isNoteDirty &&
      !this.isNoteSaving &&
      this.notesAutosaveFailureCount >= GameListComponent.NOTES_AUTOSAVE_MAX_FAILURES
    );
  }

  private resetNoteEditorState(): void {
    if (this.notesAutosaveTimeoutId !== null) {
      window.clearTimeout(this.notesAutosaveTimeoutId);
      this.notesAutosaveTimeoutId = null;
    }
    this.isNotesOpen = false;
    this.isNotesModalOpen = false;
    this.isNoteDirty = false;
    this.isNoteSaving = false;
    this.notesAutosaveFailureCount = 0;
    this.noteDraft = '';
    this.savedNoteValue = '';
    this.notesEditor?.commands.setContent('<p></p>', { emitUpdate: false });
  }

  private ensureNotesEditor(): void {
    if (this.notesEditor) {
      // Reuse a single editor instance across open/close cycles for session performance.
      return;
    }

    this.notesEditor = new Editor({
      extensions: [
        tiptapStarterKit,
        tiptapUnderline,
        TaskList,
        TaskItem.configure({ nested: true }),
        Details.configure({ persist: true }),
        DetailsSummary,
        DetailsContent,
      ],
      content: '<p></p>',
      onUpdate: ({ editor }) => {
        this.noteDraft = this.normalizeNotesValue(editor.getHTML());
        this.isNoteDirty = !this.areNotesEquivalent(this.noteDraft, this.savedNoteValue);
        this.notesAutosaveFailureCount = 0;
        this.scheduleNotesAutosave();
        this.changeDetectorRef.markForCheck();
      },
      onSelectionUpdate: () => {
        this.changeDetectorRef.markForCheck();
      },
    });
  }

  private openRatingPicker({ target: game, note, rating }: RatingEditPlan): void {
    this.ratingTargetGame = game;
    this.ratingTargetNote = note;
    this.ratingDraft = rating ?? 3;
    this.clearRatingOnSave = false;
    this.debugLogService.trace('modal.rating.opened', {
      igdbGameId: game.igdbGameId,
      platformIgdbId: game.platformIgdbId,
      title: game.title,
    });
    this.isRatingModalOpen = true;
  }

  private async confirmDelete(options: {
    header: string;
    message: string;
    confirmText: string;
  }): Promise<boolean> {
    const alert = await this.alertController.create({
      header: options.header,
      message: options.message,
      buttons: [
        {
          text: 'Cancel',
          role: 'cancel',
        },
        {
          text: options.confirmText,
          role: 'confirm',
          cssClass: 'alert-button-danger',
        },
      ],
    });

    this.debugLogService.trace('ui.alert.presented', {
      type: 'delete_confirm',
      header: options.header,
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    this.debugLogService.trace('ui.alert.dismissed', { type: 'delete_confirm', role });
    return role === 'confirm';
  }

  private resolveEditMetadataPlatformSelection(): { name: string; igdbId: number } | null {
    const selectedId = this.editMetadataPlatformIgdbId;

    if (selectedId === null) {
      return null;
    }

    const selected = this.editMetadataPlatformOptions.find((option) => option.id === selectedId);
    const selectedName = typeof selected?.name === 'string' ? selected.name.trim() : '';
    const normalizedId = this.normalizePlatformSelectionValue(selected?.id);

    if (selectedName.length === 0 || normalizedId === null) {
      return null;
    }

    return {
      name: selectedName,
      igdbId: normalizedId,
    };
  }

  private normalizePlatformSelectionValue(value: unknown): number | null {
    if (typeof value !== 'number' && typeof value !== 'string') {
      return null;
    }
    const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }

  private async readImageFileAsDataUrl(
    file: File
  ): Promise<{ dataUrl: string; compressed: boolean } | null> {
    if (!file.type.startsWith('image/')) {
      return null;
    }

    const originalDataUrl = await this.readFileAsDataUrl(file);

    if (!originalDataUrl) {
      return null;
    }

    if (
      getApproximateStringBytes(originalDataUrl) <=
      GameListComponent.MAX_CUSTOM_COVER_DATA_URL_BYTES
    ) {
      return { dataUrl: originalDataUrl, compressed: false };
    }

    const compressedDataUrl = await this.compressImageDataUrlToFitLimit(
      originalDataUrl,
      GameListComponent.MAX_CUSTOM_COVER_DATA_URL_BYTES,
      getCompressionOutputMimeType(file.type)
    );

    if (!compressedDataUrl) {
      return null;
    }

    return { dataUrl: compressedDataUrl, compressed: true };
  }

  private async readFileAsDataUrl(file: File): Promise<string | null> {
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();

      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        resolve(/^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl) ? dataUrl : null);
      };
      reader.onerror = () => {
        resolve(null);
      };
      reader.onabort = () => {
        resolve(null);
      };
      reader.readAsDataURL(file);
    });
  }

  private async compressImageDataUrlToFitLimit(
    sourceDataUrl: string,
    maxBytes: number,
    mimeType: 'image/webp' | 'image/jpeg'
  ): Promise<string | null> {
    const image = await loadImageFromDataUrl(sourceDataUrl);

    if (!image) {
      return null;
    }

    for (const scaleFactor of GameListComponent.CUSTOM_COVER_SCALE_FACTORS) {
      const targetWidth = Math.max(1, Math.round(image.naturalWidth * scaleFactor));
      const targetHeight = Math.max(1, Math.round(image.naturalHeight * scaleFactor));
      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;

      const context = canvas.getContext('2d');

      if (!context) {
        continue;
      }

      context.drawImage(image, 0, 0, targetWidth, targetHeight);

      let bestDataUrl: string | null = null;
      let low = GameListComponent.MIN_CUSTOM_COVER_QUALITY;
      let high = GameListComponent.MAX_CUSTOM_COVER_QUALITY;

      for (let index = 0; index < GameListComponent.CUSTOM_COVER_QUALITY_STEPS; index += 1) {
        const quality = (low + high) / 2;
        const candidate = encodeCanvasAsDataUrl(canvas, mimeType, quality);

        if (!candidate) {
          break;
        }

        if (getApproximateStringBytes(candidate) <= maxBytes) {
          bestDataUrl = candidate;
          low = quality;
        } else {
          high = quality;
        }
      }

      if (bestDataUrl) {
        return bestDataUrl;
      }
    }

    return null;
  }

  constructor() {
    this.listType$
      .pipe(
        filter((listType): listType is ListType => listType !== null),
        distinctUntilChanged(),
        switchMap((listType) => this.gameRowReleaseDateDisplayService.getPreference$(listType)),
        takeUntilDestroyed()
      )
      .subscribe((releaseDateDisplay) => {
        this.rowReleaseDateDisplay = releaseDateDisplay;
        this.changeDetectorRef.markForCheck();
      });

    this.compatIndicatorDisplayService.hiddenPlatformIds$
      .pipe(takeUntilDestroyed())
      .subscribe((hiddenPlatformIds) => {
        this.hiddenCompatIndicatorPlatformIds = hiddenPlatformIds;
        this.changeDetectorRef.markForCheck();
      });

    this.layoutModeService.mode$.pipe(takeUntilDestroyed()).subscribe((mode) => {
      const nextDesktop = mode === 'desktop';

      if (nextDesktop) {
        this.isNotesModalOpen = false;
      }
      if (!nextDesktop && this.isNotesOpen) {
        this.isNotesModalOpen = true;
      }

      this.isDesktopDetailLayout = nextDesktop;
      this.changeDetectorRef.markForCheck();
    });

    this.recommendationIgnoreService.ignoredIds$
      .pipe(takeUntilDestroyed())
      .subscribe((ignoredIds) => {
        this.ignoredRecommendationGameIds = ignoredIds;

        if (
          this.similarDiscoveryDetail &&
          this.isRecommendationGameIgnored(this.similarDiscoveryDetail.igdbGameId)
        ) {
          this.closeSimilarDiscoveryDetailModal();
        } else {
          this.changeDetectorRef.markForCheck();
        }
      });

    addIcons({
      star,
      checkmark,
      ellipsisHorizontal,
      close,
      closeCircle,
      starOutline,
      play,
      trashBin,
      trophy,
      bookmark,
      pause,
      refresh,
      globe,
      link,
      film,
      search,
      logoGoogle,
      logoYoutube,
      chevronBack,
      documentText,
      book,
      radioButtonOn,
      arrowUp,
      arrowDown,
      remove,
    });
  }
}
