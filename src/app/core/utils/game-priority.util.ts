import {
  GAME_PRIORITY_VALUES,
  GameEntry,
  GamePriority,
  GamePriorityFilterOption,
} from '../models/game.models';

type GamePriorityFields = Partial<Pick<GameEntry, 'listType' | 'status' | 'priority'>>;

export interface GamePriorityOption {
  value: GamePriority;
  label: string;
  /** Distinct shape per level, so the indicator doesn't rely on colour alone. */
  icon: string;
  color: string;
}

/** Highest first: the order used by pickers, filters and group headings. */
export const GAME_PRIORITY_OPTIONS: readonly GamePriorityOption[] = [
  { value: 'high', label: 'High', icon: 'arrow-up', color: '#eb445a' },
  { value: 'medium', label: 'Medium', icon: 'remove', color: '#f5a623' },
  { value: 'low', label: 'Low', icon: 'arrow-down', color: '#5b9bd5' },
];

export function normalizeGamePriority(value: unknown): GamePriority | null {
  return GAME_PRIORITY_VALUES.find((priority) => priority === value) ?? null;
}

export function normalizeGamePriorityFilterList(value: unknown): GamePriorityFilterOption[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized = value
    .map((entry): GamePriorityFilterOption | null =>
      entry === 'none' ? 'none' : normalizeGamePriority(entry)
    )
    .filter((entry): entry is GamePriorityFilterOption => entry !== null);

  return [...new Set(normalized)];
}

export function getGamePriorityOption(priority: GamePriority): GamePriorityOption | null {
  return GAME_PRIORITY_OPTIONS.find((option) => option.value === priority) ?? null;
}

export function getGamePriorityFilterLabel(priority: GamePriorityFilterOption): string {
  return priority === 'none' ? 'None' : (getGamePriorityOption(priority)?.label ?? priority);
}

/** Completed or dropped: worth a rating, but no longer something to prioritize. */
export function isDoneGameStatus(status: GameEntry['status']): boolean {
  return status === 'completed' || status === 'dropped';
}

/** Library games the user isn't done with; the done ones show a rating instead. */
export function isGamePriorityApplicable(game: GamePriorityFields): boolean {
  const isLibraryGame = game.listType === 'collection' || game.listType === 'wishlist';
  return isLibraryGame && !isDoneGameStatus(game.status);
}

/**
 * The priority to show, filter, sort and group by. A completed or dropped game keeps its
 * stored priority, so it comes back if the status changes, but counts as having none.
 */
export function resolveEffectiveGamePriority(game: GamePriorityFields): GamePriority | null {
  return isGamePriorityApplicable(game) ? normalizeGamePriority(game.priority) : null;
}

/** Sort weight, higher is more important; null without an effective priority. */
export function resolveGamePriorityRank(game: GamePriorityFields): number | null {
  const priority = resolveEffectiveGamePriority(game);
  return priority === null
    ? null
    : GAME_PRIORITY_VALUES.length - GAME_PRIORITY_VALUES.indexOf(priority);
}
