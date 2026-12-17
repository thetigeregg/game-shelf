import {
  GameEntry,
  GameRating,
  GameStatus,
  Tag,
  isGameRating,
} from '../../core/models/game.models';
import { isDoneGameStatus } from '../../core/utils/game-priority.util';

export function hasHltbData(game: GameEntry): boolean {
  return (
    isPositiveNumber(game.hltbMainHours) ||
    isPositiveNumber(game.hltbMainExtraHours) ||
    isPositiveNumber(game.hltbCompletionistHours)
  );
}

export function hasReviewData(game: GameEntry): boolean {
  return isPositiveScore(game.reviewScore ?? game.metacriticScore);
}

export function normalizeGameStatus(value: string | null | undefined): GameStatus | null {
  if (
    value === 'playing' ||
    value === 'wantToPlay' ||
    value === 'completed' ||
    value === 'paused' ||
    value === 'dropped' ||
    value === 'replay'
  ) {
    return value;
  }

  return null;
}

export function normalizeGameRating(value: number | string | null | undefined): GameRating | null {
  const numeric = typeof value === 'number' ? value : Number.parseFloat(value ?? '');

  if (isGameRating(numeric)) {
    return numeric;
  }

  return null;
}

export interface RatingEditPlan {
  /** The platform whose rating is saved. */
  target: GameEntry;
  /** Sentence for the rating prompt, or ''. */
  note: string;
  /** Where the picker starts; null when there's no rating yet. */
  rating: GameRating | null;
}

/** Edits a borrowed rating on the platform that holds it, so there's still just one. */
export function planBorrowedRatingEdit(
  game: GameEntry,
  source: GameEntry,
  platformLabel: (game: GameEntry) => string
): RatingEditPlan {
  return {
    target: source,
    note: ` This changes your rating on ${platformLabel(source)}, which ${platformLabel(game)} uses too.`,
    rating: normalizeGameRating(source.rating),
  };
}

/**
 * What the game page's rating chip edits. `source` is the platform whose rating `game` borrows.
 * A finished platform gets a rating of its own, for a port that plays differently; any other
 * edits the borrowed one.
 */
export function planDetailRatingEdit(
  game: GameEntry,
  source: GameEntry | null,
  platformLabel: (game: GameEntry) => string
): RatingEditPlan {
  if (!source) {
    return { target: game, note: '', rating: normalizeGameRating(game.rating) };
  }
  if (!isDoneGameStatus(game.status)) {
    return planBorrowedRatingEdit(game, source, platformLabel);
  }
  return {
    target: game,
    note: ` Only ${platformLabel(game)} changes. Your rating on ${platformLabel(source)} stays as it is.`,
    rating: normalizeGameRating(source.rating),
  };
}

export function buildTagInput(
  tag: Tag,
  selectedTagIds: number[]
): { type: 'checkbox'; label: string; value: string; checked: boolean } {
  const tagId = typeof tag.id === 'number' && Number.isInteger(tag.id) && tag.id > 0 ? tag.id : -1;

  return {
    type: 'checkbox',
    label: tag.name,
    value: String(tagId),
    checked: selectedTagIds.includes(tagId),
  };
}

export function parseTagSelection(value: string[] | string | null | undefined): number[] {
  if (Array.isArray(value)) {
    return normalizeTagIds(value.map((entry) => Number.parseInt(entry, 10)));
  }

  if (typeof value === 'string') {
    return normalizeTagIds([Number.parseInt(value, 10)]);
  }

  return [];
}

export function normalizeTagIds(tagIds: number[] | undefined): number[] {
  if (!Array.isArray(tagIds)) {
    return [];
  }

  return [
    ...new Set(
      tagIds
        .filter((tagId) => Number.isInteger(tagId) && tagId > 0)
        .map((tagId) => Math.trunc(tagId))
    ),
  ];
}

function isPositiveNumber(value: number | null | undefined): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isPositiveScore(value: number | null | undefined): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100;
}
