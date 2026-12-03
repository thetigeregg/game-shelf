import type { GameStatus } from '../models/game.models';

export interface GameStatusDisplay {
  label: string;
  icon: string;
  color: string;
}

/** How each status looks everywhere: list rows, game detail and series timelines. */
export const GAME_STATUS_DISPLAY: Readonly<Record<GameStatus, GameStatusDisplay>> = {
  playing: { label: 'Playing', icon: 'play', color: '#2dd36f' },
  wantToPlay: { label: 'Want to Play', icon: 'bookmark', color: '#2196f3' },
  completed: { label: 'Completed', icon: 'trophy', color: '#d4af37' },
  paused: { label: 'Paused', icon: 'pause', color: '#8b5a2b' },
  dropped: { label: 'Dropped', icon: 'trash-bin', color: '#7f8c8d' },
  replay: { label: 'Replay', icon: 'refresh', color: '#7e57c2' },
};

/** Null for a missing or unknown status (e.g. an old value from storage). */
export function findGameStatusDisplay(value: unknown): GameStatusDisplay | null {
  return typeof value === 'string' && Object.hasOwn(GAME_STATUS_DISPLAY, value)
    ? GAME_STATUS_DISPLAY[value as GameStatus]
    : null;
}

export function getGameStatusColor(status: GameStatus): string {
  return GAME_STATUS_DISPLAY[status].color;
}

export function getGameStatusIcon(status: GameStatus): string {
  return GAME_STATUS_DISPLAY[status].icon;
}

export function getGameStatusLabel(status: GameStatus): string {
  return GAME_STATUS_DISPLAY[status].label;
}
