import type { GameStatus } from '../core/models/game.models';
import {
  GAME_STATUS_DISPLAY,
  getGameStatusColor,
  getGameStatusIcon,
  getGameStatusLabel,
} from '../core/utils/game-status-display.util';
import type { SeriesTimelineEntry } from '../core/models/series.models';

/** In the order the status picker lists them. */
export const SERIES_STATUS_OPTIONS: ReadonlyArray<{ value: GameStatus; label: string }> = (
  ['playing', 'wantToPlay', 'completed', 'paused', 'dropped', 'replay'] as const
).map((value) => ({ value, label: GAME_STATUS_DISPLAY[value].label }));

export function getSeriesStatusLabel(status: GameStatus): string {
  return getGameStatusLabel(status);
}

export function getSeriesStatusIcon(status: GameStatus): string {
  return getGameStatusIcon(status);
}

export function getSeriesStatusColor(status: GameStatus): string {
  return getGameStatusColor(status);
}

/** The status color at low opacity, for the background of a finished game's row. */
export function getSeriesStatusTint(status: GameStatus): string {
  const hex = getGameStatusColor(status).slice(1);
  const [red, green, blue] = [0, 2, 4].map((start) =>
    Number.parseInt(hex.slice(start, start + 2), 16)
  );
  return `rgba(${String(red)}, ${String(green)}, ${String(blue)}, 0.14)`;
}

export function getSeriesEntryLibraryLabel(
  entry: Pick<SeriesTimelineEntry, 'inCollection' | 'hasCopy' | 'inWishlist'>
): string {
  if (entry.inCollection) {
    // Owned only when a copy backs it; otherwise it's in Collection with no copy on record.
    return entry.hasCopy ? 'Owned' : 'No known copy';
  }
  if (entry.inWishlist) {
    return 'In wishlist';
  }
  return 'Not in library';
}

/**
 * The pill class for the library label: green for owned, orange for Collection games with no known
 * copy, purple for wishlist, red otherwise.
 */
export function getSeriesEntryLibraryPillClass(
  entry: Pick<SeriesTimelineEntry, 'inCollection' | 'hasCopy' | 'inWishlist'>
): string {
  if (entry.inCollection) {
    return entry.hasCopy ? 'entry-pill-owned' : 'entry-pill-no-copy';
  }
  if (entry.inWishlist) {
    return 'entry-pill-wishlist';
  }
  return 'entry-pill-missing';
}

const GAME_TYPE_LABELS: Record<string, string> = {
  remake: 'Remake',
  remaster: 'Remaster',
  expanded_game: 'Expanded',
  port: 'Port',
  bundle: 'Bundle',
  dlc: 'DLC',
  dlc_addon: 'DLC',
  dlcaddon: 'DLC',
  expansion: 'Expansion',
  episode: 'Episode',
  season: 'Season',
  mod: 'Mod',
  fork: 'Fork',
  update: 'Update',
  pack: 'Pack',
};

/** Why a game is hidden, e.g. "Remaster", "Cancelled" or "Edition"; null for a shown game. */
export function getSeriesHiddenReason(entry: SeriesTimelineEntry): string | null {
  if (entry.hiddenBy === null) {
    return null;
  }
  if (entry.hiddenBy === 'user') {
    return 'By you';
  }
  if (entry.category === 'cancelled') {
    return entry.releaseStatus === 'rumored' ? 'Rumored' : 'Cancelled';
  }
  if (entry.edition) {
    return 'Edition';
  }
  // A main game hidden by the rules can only be hidden for its platforms; a mobile remake keeps
  // its type label, since that rule hides it too.
  if (entry.mobileOnly && entry.category === 'main') {
    return 'Mobile & browser';
  }
  return getSeriesGameTypeLabel(entry.gameType) ?? 'Other';
}

/** "Remaster", "Port", "DLC" and the like; null for a main game or an unknown type. */
export function getSeriesGameTypeLabel(gameType: string | null | undefined): string | null {
  if (!gameType || gameType === 'main_game') {
    return null;
  }
  const known = GAME_TYPE_LABELS[gameType] as string | undefined;
  if (known) {
    return known;
  }
  const words = gameType.replace(/_/g, ' ').trim();
  return words.length > 0 ? words.charAt(0).toUpperCase() + words.slice(1) : null;
}

export function getSeriesEntryYearLabel(entry: SeriesTimelineEntry): string {
  if (entry.releaseDate === null) {
    return 'TBA';
  }
  const year = new Date(entry.releaseDate).getUTCFullYear();
  return Number.isFinite(year) ? String(year) : 'TBA';
}
