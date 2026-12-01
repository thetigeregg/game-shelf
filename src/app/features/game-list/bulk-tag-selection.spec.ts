import { describe, expect, it } from 'vitest';
import type { Tag } from '../../core/models/game.models';
import {
  type BulkTagRow,
  type BulkTagState,
  buildBulkTagRows,
  collectTagChanges,
  describeBulkTagRow,
  getNextBulkTagState,
  isBulkTagRowChanged,
} from './bulk-tag-selection';

const tag = (id: number | undefined, name: string): Tag => ({
  id,
  name,
  color: '#000000',
  createdAt: 'x',
  updatedAt: 'x',
});

// RPG on all 5 games, Co-op on 2, Backlog on none.
const tags = [tag(1, 'RPG'), tag(2, 'Co-op'), tag(3, 'Backlog')];
const games = [
  { tagIds: [1, 2] },
  { tagIds: [1, 2] },
  { tagIds: [1] },
  { tagIds: [1] },
  { tagIds: [1, 1] },
];

function rowIn(index: number, state: BulkTagState): BulkTagRow {
  return { ...buildBulkTagRows(tags, games)[index], state };
}

function cycle(row: BulkTagRow, taps: number): BulkTagState[] {
  return Array.from({ length: taps }, () => (row.state = getNextBulkTagState(row)));
}

describe('bulk tag selection', () => {
  it('opens each tag as checked, mixed or unchecked from how many games have it', () => {
    expect(
      buildBulkTagRows(tags, games).map((row) => [row.name, row.state, row.taggedCount])
    ).toEqual([
      ['RPG', 'checked', 5],
      ['Co-op', 'mixed', 2],
      ['Backlog', 'unchecked', 0],
    ]);
  });

  it('treats games without tags as untagged and skips unsaved tags', () => {
    const rows = buildBulkTagRows(
      [tag(undefined, 'Unsaved'), tag(1, 'RPG')],
      [{}, { tagIds: [1] }]
    );
    expect(rows.map((row) => [row.name, row.state])).toEqual([['RPG', 'mixed']]);
  });

  it('lets only a tag that opened mixed return to mixed', () => {
    const [rpg, coop, backlog] = buildBulkTagRows(tags, games);
    expect(cycle(rpg, 3)).toEqual(['unchecked', 'checked', 'unchecked']);
    expect(cycle(coop, 4)).toEqual(['checked', 'unchecked', 'mixed', 'checked']);
    expect(cycle(backlog, 3)).toEqual(['checked', 'unchecked', 'checked']);
  });

  it.each<[number, BulkTagState, string, boolean, number[], number[]]>([
    [0, 'checked', '5 of 5', false, [], []],
    [0, 'unchecked', 'Remove from 5', true, [], [1]],
    [1, 'mixed', '2 of 5', false, [], []],
    [1, 'checked', 'Add to 3', true, [2], []],
    [1, 'unchecked', 'Remove from 2', true, [], [2]],
    [2, 'unchecked', '0 of 5', false, [], []],
    [2, 'checked', 'Add to 5', true, [3], []],
  ])('row %i at %s reads "%s"', (index, state, label, changed, addTagIds, removeTagIds) => {
    const row = rowIn(index, state);
    expect(describeBulkTagRow(row)).toBe(label);
    expect(isBulkTagRowChanged(row)).toBe(changed);
    expect(collectTagChanges([row])).toEqual({ addTagIds, removeTagIds });
  });
});
