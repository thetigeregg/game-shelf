import { describe, expect, it } from 'vitest';
import {
  GAME_STATUS_DISPLAY,
  findGameStatusDisplay,
  getGameStatusColor,
  getGameStatusIcon,
  getGameStatusLabel,
} from './game-status-display.util';

describe('game status display', () => {
  it('gives every status its own icon and color', () => {
    const displays = Object.values(GAME_STATUS_DISPLAY);
    expect(new Set(displays.map((display) => display.icon)).size).toBe(displays.length);
    expect(new Set(displays.map((display) => display.color)).size).toBe(displays.length);
    expect(getGameStatusColor('completed')).toBe('#d4af37');
    expect(getGameStatusIcon('replay')).toBe('refresh');
    expect(getGameStatusLabel('wantToPlay')).toBe('Want to Play');
  });

  it('finds nothing for a missing or unknown status', () => {
    expect(findGameStatusDisplay('paused')?.color).toBe('#8b5a2b');
    expect(findGameStatusDisplay(undefined)).toBeNull();
    expect(findGameStatusDisplay('beaten')).toBeNull();
    expect(findGameStatusDisplay('toString')).toBeNull();
  });
});
