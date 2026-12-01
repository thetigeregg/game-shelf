import { describe, expect, it } from 'vitest';
import type { GameEntry, GameStatus } from '../models/game.models';
import {
  GAME_PRIORITY_OPTIONS,
  getGamePriorityFilterLabel,
  getGamePriorityOption,
  isGamePriorityApplicable,
  normalizeGamePriority,
  normalizeGamePriorityFilterList,
  resolveEffectiveGamePriority,
  resolveGamePriorityRank,
} from './game-priority.util';

const STATUSES: (GameStatus | null)[] = [
  null,
  'playing',
  'wantToPlay',
  'paused',
  'replay',
  'completed',
  'dropped',
];

describe('game-priority.util', () => {
  it('normalizes priorities and drops anything else', () => {
    expect(['high', 'medium', 'low'].map(normalizeGamePriority)).toEqual(['high', 'medium', 'low']);
    expect([null, undefined, '', 'max', 'High', 1].map(normalizeGamePriority)).toEqual(
      Array(6).fill(null)
    );
  });

  it('normalizes filter lists, keeping none and removing duplicates', () => {
    expect(normalizeGamePriorityFilterList(['low', 'none', 'low', 'max', null])).toEqual([
      'low',
      'none',
    ]);
    expect(normalizeGamePriorityFilterList('high')).toEqual([]);
    expect(normalizeGamePriorityFilterList(undefined)).toEqual([]);
  });

  it('lists levels highest first with a distinct icon and colour each', () => {
    expect(GAME_PRIORITY_OPTIONS.map((option) => option.value)).toEqual(['high', 'medium', 'low']);
    expect(new Set(GAME_PRIORITY_OPTIONS.map((option) => option.icon)).size).toBe(3);
    expect(new Set(GAME_PRIORITY_OPTIONS.map((option) => option.color)).size).toBe(3);
  });

  it('labels levels and the empty filter', () => {
    expect(getGamePriorityOption('medium')?.label).toBe('Medium');
    expect(getGamePriorityFilterLabel('high')).toBe('High');
    expect(getGamePriorityFilterLabel('none')).toBe('None');
  });

  it('applies to every wishlist game whatever its status', () => {
    for (const status of STATUSES) {
      expect(isGamePriorityApplicable({ listType: 'wishlist', status })).toBe(true);
    }
  });

  it('applies to collection games except completed and dropped ones', () => {
    const applicable = STATUSES.filter((status) =>
      isGamePriorityApplicable({ listType: 'collection', status })
    );

    expect(applicable).toEqual([null, 'playing', 'wantToPlay', 'paused', 'replay']);
  });

  it('does not apply to games outside the library', () => {
    expect(isGamePriorityApplicable({})).toBe(false);
    expect(resolveEffectiveGamePriority({ priority: 'high' })).toBeNull();
  });

  it('hides a stored priority while the game is done and brings it back after', () => {
    const game: Pick<GameEntry, 'listType' | 'status' | 'priority'> = {
      listType: 'collection',
      status: 'completed',
      priority: 'high',
    };

    expect(resolveEffectiveGamePriority(game)).toBeNull();
    expect(resolveGamePriorityRank(game)).toBeNull();
    expect(resolveEffectiveGamePriority({ ...game, status: 'replay' })).toBe('high');
  });

  it('ranks high above medium above low, and unset as unranked', () => {
    const rank = (priority: GameEntry['priority']) =>
      resolveGamePriorityRank({ listType: 'wishlist', priority });

    expect([rank('high'), rank('medium'), rank('low')]).toEqual([3, 2, 1]);
    expect(rank(null)).toBeNull();
  });
});
