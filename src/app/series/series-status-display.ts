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

/** "Collection", "Wishlist" or "Not in library", for the row's second line. */
export function getSeriesEntryLibraryLabel(entry: SeriesTimelineEntry): string {
  if (entry.inCollection) {
    return 'Collection';
  }
  if (entry.inWishlist) {
    return 'Wishlist';
  }
  return 'Not in library';
}

export function getSeriesEntryYearLabel(entry: SeriesTimelineEntry): string {
  if (entry.releaseDate === null) {
    return 'TBA';
  }
  const year = new Date(entry.releaseDate).getUTCFullYear();
  return Number.isFinite(year) ? String(year) : 'TBA';
}
