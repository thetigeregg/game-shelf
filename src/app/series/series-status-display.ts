import type { GameStatus } from '../core/models/game.models';
import type { SeriesTimelineEntry } from '../core/models/series.models';

/** Same labels, icons and colors as the Collection and Wishlist rows. */
const STATUS_DISPLAY: Record<GameStatus, { label: string; icon: string; color: string }> = {
  playing: { label: 'Playing', icon: 'play', color: '#2dd36f' },
  wantToPlay: { label: 'Want to Play', icon: 'bookmark', color: '#2196f3' },
  completed: { label: 'Completed', icon: 'trophy', color: '#d4af37' },
  paused: { label: 'Paused', icon: 'pause', color: '#8b5a2b' },
  dropped: { label: 'Dropped', icon: 'trash-bin', color: '#7f8c8d' },
  replay: { label: 'Replay', icon: 'refresh', color: '#7e57c2' },
};

/** In the order the status picker lists them. */
export const SERIES_STATUS_OPTIONS: ReadonlyArray<{ value: GameStatus; label: string }> = (
  ['playing', 'wantToPlay', 'completed', 'paused', 'dropped', 'replay'] as const
).map((value) => ({ value, label: STATUS_DISPLAY[value].label }));

export function getSeriesStatusLabel(status: GameStatus): string {
  return STATUS_DISPLAY[status].label;
}

export function getSeriesStatusIcon(status: GameStatus): string {
  return STATUS_DISPLAY[status].icon;
}

export function getSeriesStatusColor(status: GameStatus): string {
  return STATUS_DISPLAY[status].color;
}

/** The status color at low opacity, for the background of a finished game's row. */
export function getSeriesStatusTint(status: GameStatus): string {
  const hex = STATUS_DISPLAY[status].color.slice(1);
  const [red, green, blue] = [0, 2, 4].map((start) =>
    Number.parseInt(hex.slice(start, start + 2), 16)
  );
  return `rgba(${String(red)}, ${String(green)}, ${String(blue)}, 0.14)`;
}

export function getSeriesEntryLibraryLabel(entry: SeriesTimelineEntry): string {
  if (entry.inCollection) {
    return 'In collection';
  }
  if (entry.inWishlist) {
    return 'In wishlist';
  }
  return 'Not in library';
}

const GAME_TYPE_LABELS: Record<string, string> = {
  remake: 'Remake',
  remaster: 'Remaster',
  expanded_game: 'Expanded',
  port: 'Port',
  bundle: 'Bundle',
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

/** Why a game is hidden, e.g. "Remaster", "Port" or "Edition"; null for a shown game. */
export function getSeriesHiddenReason(entry: SeriesTimelineEntry): string | null {
  if (entry.hiddenBy === null) {
    return null;
  }
  if (entry.hiddenBy === 'user') {
    return 'By you';
  }
  if (entry.edition) {
    return 'Edition';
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
