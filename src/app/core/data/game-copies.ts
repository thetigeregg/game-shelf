import type {
  CopyLocation,
  CopyLocationKind,
  GameCopy,
  GameEntry,
  SourceCopy,
  SourceCopyKind,
  SourceCopyStatus,
} from '../models/game.models';

/**
 * IGDB platforms that hold the same games, by alias → canonical id. Mirrors
 * `server/src/platform-groups.ts`; keep the two in step. Game Boy / Color, WonderSwan / Color and
 * TurboGrafx-16 / CD stay separate.
 */
const PLATFORM_ALIAS_TO_CANONICAL: Readonly<Record<number, number>> = {
  99: 18, // Family Computer → NES
  51: 18, // Family Computer Disk System → NES
  58: 19, // Super Famicom → SNES
  137: 37, // New Nintendo 3DS → Nintendo 3DS
  159: 20, // Nintendo DSi → Nintendo DS
  510: 24, // e-Reader → Game Boy Advance
  79: 80, // Neo Geo MVS → Neo Geo AES
};

export function canonicalPlatformGroupId(platformIgdbId: number): number {
  return PLATFORM_ALIAS_TO_CANONICAL[platformIgdbId] ?? platformIgdbId;
}

export const DEFAULT_COPY_LOCATIONS: readonly CopyLocation[] = [
  { id: 'ps-vita', name: 'PS Vita', kind: 'hardware', platformIgdbIds: [46, 38, 7] },
  { id: 'psp', name: 'PSP', kind: 'hardware', platformIgdbIds: [38, 7] },
  { id: 'nintendo-3ds', name: 'Nintendo 3DS', kind: 'hardware', platformIgdbIds: [37, 20] },
  { id: 'nintendo-ds', name: 'Nintendo DS', kind: 'hardware', platformIgdbIds: [20, 24] },
  { id: 'ps5', name: 'PS5', kind: 'consoleLibrary', platformIgdbIds: [167, 48] },
  { id: 'ps4', name: 'PS4', kind: 'consoleLibrary', platformIgdbIds: [48] },
  { id: 'nintendo-switch', name: 'Nintendo Switch', kind: 'hardware', platformIgdbIds: [130] },
  {
    id: 'nintendo-switch-2',
    name: 'Nintendo Switch 2',
    kind: 'hardware',
    platformIgdbIds: [508, 130],
  },
];

/** PS Vita, Nintendo 3DS, PSP and Nintendo DS: only a real-hardware copy counts. */
export const DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS: readonly number[] = [46, 37, 38, 20];

const LOCATION_KINDS: readonly CopyLocationKind[] = ['hardware', 'consoleLibrary', 'other'];
const SOURCE_COPY_KINDS: readonly SourceCopyKind[] = ['nas', 'pc', 'store'];
const SOURCE_COPY_STATUSES: readonly SourceCopyStatus[] = [
  'present',
  'installed',
  'owned',
  'unverified',
  'fileMissing',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizePlatformIds(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const ids = value.filter(
    (id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0
  );
  return [...new Set(ids)];
}

/** Manual copies: valid entries only, one per location (the first wins). */
export function normalizeGameCopies(value: unknown): GameCopy[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const copies: GameCopy[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const locationId = nonEmptyString(item['locationId']);
    const addedAt = nonEmptyString(item['addedAt']);
    if (!locationId || !addedAt || seen.has(locationId)) {
      continue;
    }
    seen.add(locationId);
    copies.push({ locationId, addedAt });
  }
  return copies;
}

/** Server-written LaunchBox copies; anything malformed is dropped. */
export function normalizeSourceCopies(value: unknown): SourceCopy[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const copies: SourceCopy[] = [];
  for (const item of value) {
    if (!isRecord(item) || item['source'] !== 'launchbox') {
      continue;
    }
    const entryId = nonEmptyString(item['entryId']);
    const kind = SOURCE_COPY_KINDS.find((candidate) => candidate === item['kind']);
    const status = SOURCE_COPY_STATUSES.find((candidate) => candidate === item['status']);
    if (!entryId || !kind || !status) {
      continue;
    }
    const fileName = nonEmptyString(item['fileName']);
    copies.push({
      source: 'launchbox',
      entryId,
      title: typeof item['title'] === 'string' ? item['title'] : '',
      kind,
      label: nonEmptyString(item['label']) ?? 'LaunchBox',
      status,
      ...(fileName ? { fileName } : {}),
    });
  }
  return copies.length > 0 ? copies : null;
}

/** The copy-locations setting; falls back to the defaults when missing or unreadable. */
export function normalizeCopyLocations(value: unknown): CopyLocation[] {
  if (!Array.isArray(value)) {
    return DEFAULT_COPY_LOCATIONS.map((location) => ({ ...location }));
  }
  const seen = new Set<string>();
  const locations: CopyLocation[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const id = nonEmptyString(item['id']);
    const name = nonEmptyString(item['name']);
    if (!id || !name || seen.has(id)) {
      continue;
    }
    seen.add(id);
    locations.push({
      id,
      name,
      kind: LOCATION_KINDS.find((kind) => kind === item['kind']) ?? 'other',
      platformIgdbIds: normalizePlatformIds(item['platformIgdbIds']),
    });
  }
  return locations;
}

export function normalizeManualOnlyPlatformIds(value: unknown): number[] {
  return Array.isArray(value)
    ? normalizePlatformIds(value)
    : [...DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS];
}

/** The platform the user sees for a game: a custom platform overrides IGDB's. */
export function effectivePlatformIgdbId(
  game: Pick<GameEntry, 'platformIgdbId' | 'customPlatformIgdbId'>
): number {
  return game.customPlatformIgdbId ?? game.platformIgdbId;
}

/** Whether a location can hold games of this platform (same platform group). */
export function locationFitsPlatform(location: CopyLocation, platformIgdbId: number): boolean {
  const group = canonicalPlatformGroupId(platformIgdbId);
  return location.platformIgdbIds.some((id) => canonicalPlatformGroupId(id) === group);
}

/** Locations offered for adding a copy: they fit the platform and don't hold one already. */
export function addableCopyLocations(
  locations: readonly CopyLocation[],
  platformIgdbId: number,
  copies: readonly GameCopy[]
): CopyLocation[] {
  const used = new Set(copies.map((copy) => copy.locationId));
  return locations.filter(
    (location) => !used.has(location.id) && locationFitsPlatform(location, platformIgdbId)
  );
}

export function isManualOnlyPlatform(
  platformIgdbId: number,
  manualOnlyPlatformIds: readonly number[]
): boolean {
  const group = canonicalPlatformGroupId(platformIgdbId);
  return manualOnlyPlatformIds.some((id) => canonicalPlatformGroupId(id) === group);
}

/** Whether an automatic copy counts as owning the game (see docs/game-copies.md). */
export function isSourceCopyCounted(copy: SourceCopy, manualOnlyPlatform: boolean): boolean {
  return !manualOnlyPlatform && copy.status !== 'fileMissing';
}

/**
 * Whether the game has a copy that counts: any manual copy, or an automatic copy that counts on
 * its platform. This is what "Has a copy" and "No known copy" filter on.
 */
export function hasCountedCopy(
  game: Pick<GameEntry, 'copies' | 'sourceCopies' | 'platformIgdbId' | 'customPlatformIgdbId'>,
  manualOnlyPlatformIgdbIds: readonly number[]
): boolean {
  if (normalizeGameCopies(game.copies).length > 0) {
    return true;
  }
  const sourceCopies = normalizeSourceCopies(game.sourceCopies);
  if (!sourceCopies) {
    return false;
  }
  const manualOnly = isManualOnlyPlatform(effectivePlatformIgdbId(game), manualOnlyPlatformIgdbIds);
  return sourceCopies.some((copy) => isSourceCopyCounted(copy, manualOnly));
}

/** Copy-location filter values for automatic copies, next to the manual location ids. */
export const COPY_SOURCE_FILTER_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'auto:nas', label: 'LaunchBox (NAS)' },
  { value: 'auto:pc', label: 'LaunchBox (PC)' },
  { value: 'auto:store', label: 'Storefronts' },
];

/**
 * Whether the game has a copy at any of the selected filter values: a manual copy at that
 * location, or for `auto:<kind>` an automatic copy of that kind that counts.
 */
export function matchesCopyLocationFilter(
  game: Pick<GameEntry, 'copies' | 'sourceCopies' | 'platformIgdbId' | 'customPlatformIgdbId'>,
  selected: readonly string[],
  manualOnlyPlatformIgdbIds: readonly number[]
): boolean {
  const manualIds = new Set(normalizeGameCopies(game.copies).map((copy) => copy.locationId));
  const sourceCopies = normalizeSourceCopies(game.sourceCopies) ?? [];
  const manualOnly = isManualOnlyPlatform(effectivePlatformIgdbId(game), manualOnlyPlatformIgdbIds);
  return selected.some((value) =>
    value.startsWith('auto:')
      ? sourceCopies.some(
          (copy) => `auto:${copy.kind}` === value && isSourceCopyCounted(copy, manualOnly)
        )
      : manualIds.has(value)
  );
}

/**
 * The copy-location filter values at least one game matches: manual location ids, and
 * `auto:<kind>` for automatic copies that count. Sorted, so callers can compare lists.
 */
export function collectCopyLocationFilterValues(
  games: readonly Pick<
    GameEntry,
    'copies' | 'sourceCopies' | 'platformIgdbId' | 'customPlatformIgdbId'
  >[],
  manualOnlyPlatformIgdbIds: readonly number[]
): string[] {
  const values = new Set<string>();
  for (const game of games) {
    for (const copy of normalizeGameCopies(game.copies)) {
      values.add(copy.locationId);
    }
    const sourceCopies = normalizeSourceCopies(game.sourceCopies);
    if (!sourceCopies) {
      continue;
    }
    const manualOnly = isManualOnlyPlatform(
      effectivePlatformIgdbId(game),
      manualOnlyPlatformIgdbIds
    );
    for (const copy of sourceCopies) {
      if (isSourceCopyCounted(copy, manualOnly)) {
        values.add(`auto:${copy.kind}`);
      }
    }
  }
  return Array.from(values).sort();
}

const STATUS_TEXT: Record<SourceCopyStatus, string> = {
  present: 'file found',
  installed: 'installed',
  owned: 'owned',
  unverified: 'not checked',
  fileMissing: 'file missing',
};

/** Display text for an automatic copy, e.g. "Steam · owned" or "PC · not checked". */
export function describeSourceCopy(copy: Pick<SourceCopy, 'label' | 'status'>): string {
  return `${copy.label} · ${STATUS_TEXT[copy.status]}`;
}

/** A slug id for a new location, unique among the existing ones. */
export function buildCopyLocationId(name: string, existing: readonly CopyLocation[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'location';
  const taken = new Set(existing.map((location) => location.id));
  let id = base;
  for (let suffix = 2; taken.has(id); suffix += 1) {
    id = `${base}-${String(suffix)}`;
  }
  return id;
}
