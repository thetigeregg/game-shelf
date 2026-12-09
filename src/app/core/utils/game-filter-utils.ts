import {
  CompatibilityFilterOption,
  CompatibilityStatus,
  GameEntry,
  GameRatingFilterOption,
  GameStatusFilterOption,
  GameType,
  ReleaseStatusFilterOption,
  CopyStatusFilterOption,
  isGameRating,
} from '../models/game.models';

export function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [
    ...new Set(
      value
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item.length > 0)
    ),
  ];
}

export function isGameType(value: unknown): value is GameType {
  return (
    value === 'main_game' ||
    value === 'dlc_addon' ||
    value === 'expansion' ||
    value === 'bundle' ||
    value === 'standalone_expansion' ||
    value === 'mod' ||
    value === 'episode' ||
    value === 'season' ||
    value === 'remake' ||
    value === 'remaster' ||
    value === 'expanded_game' ||
    value === 'port' ||
    value === 'fork' ||
    value === 'pack' ||
    value === 'update'
  );
}

export function normalizeGameTypeList(value: unknown): GameType[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.filter(isGameType))];
}

export function isCompatibilityStatus(value: unknown): value is CompatibilityStatus {
  return value === 'perfect' || value === 'playable' || value === 'incomplete';
}

export function isCompatibilityFilterOption(value: unknown): value is CompatibilityFilterOption {
  return isCompatibilityStatus(value) || value === 'guaranteed';
}

export function normalizeCompatibilityFilterList(value: unknown): CompatibilityFilterOption[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.filter(isCompatibilityFilterOption))];
}

export function isGameStatusFilterOption(value: unknown): value is GameStatusFilterOption {
  return (
    value === 'none' ||
    value === 'playing' ||
    value === 'wantToPlay' ||
    value === 'completed' ||
    value === 'paused' ||
    value === 'dropped' ||
    value === 'replay'
  );
}

export function normalizeGameStatusFilterList(value: unknown): GameStatusFilterOption[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return [...new Set(value.filter(isGameStatusFilterOption))];
}

export function isGameRatingFilterOption(value: unknown): value is GameRatingFilterOption {
  return normalizeGameRatingFilterOption(value) !== null;
}

export function normalizeGameRatingFilterList(value: unknown): GameRatingFilterOption[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = value
    .map((entry) => normalizeGameRatingFilterOption(entry))
    .filter((entry): entry is GameRatingFilterOption => entry !== null);

  return [...new Set(normalized)];
}

function normalizeGameRatingFilterOption(value: unknown): GameRatingFilterOption | null {
  if (value === 'none') {
    return 'none';
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[1-5](?:\.0|\.5)?$/.test(trimmed)) {
      return null;
    }
  }

  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : Number.NaN;

  if (isGameRating(numeric)) {
    return numeric;
  }

  return null;
}

export function normalizeNonNegativeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }

  return Math.round(value * 10) / 10;
}

export function normalizeBooleanFilter(value: unknown): boolean {
  return value === true;
}

export function normalizeReleaseStatusFilter(value: unknown): ReleaseStatusFilterOption {
  return value === 'released' || value === 'unreleased' ? value : 'all';
}

export function normalizeCopyStatusFilter(value: unknown): CopyStatusFilterOption {
  return value === 'hasCopy' || value === 'noCopy' ? value : 'all';
}

export function normalizeTagFilterList(value: unknown, noneTagFilterValue: string): string[] {
  const normalized = normalizeStringList(value);
  const hasNoneTagFilter = normalized.includes(noneTagFilterValue);
  const tagNames = normalized.filter((tag) => tag !== noneTagFilterValue);
  return hasNoneTagFilter ? [noneTagFilterValue, ...tagNames] : tagNames;
}

export function isGameOnDiscount(
  game: Pick<
    GameEntry,
    'priceAmount' | 'priceRegularAmount' | 'priceDiscountPercent' | 'priceIsFree'
  >
): boolean {
  if (game.priceIsFree === true) {
    return false;
  }

  const amount =
    typeof game.priceAmount === 'number' && Number.isFinite(game.priceAmount)
      ? game.priceAmount
      : null;
  const regularAmount =
    typeof game.priceRegularAmount === 'number' && Number.isFinite(game.priceRegularAmount)
      ? game.priceRegularAmount
      : null;

  if (
    amount !== null &&
    regularAmount !== null &&
    amount >= 0 &&
    regularAmount >= 0 &&
    regularAmount > amount
  ) {
    return true;
  }

  const discountPercent =
    typeof game.priceDiscountPercent === 'number' && Number.isFinite(game.priceDiscountPercent)
      ? game.priceDiscountPercent
      : null;
  return discountPercent !== null && discountPercent > 0;
}
