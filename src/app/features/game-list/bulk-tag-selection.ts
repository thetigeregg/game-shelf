import { GameEntry, Tag, TagChanges } from '../../core/models/game.models';
import { normalizeTagIds } from './game-list-detail-actions';

export type BulkTagState = 'checked' | 'mixed' | 'unchecked';

export interface BulkTagRow {
  tagId: number;
  name: string;
  /** How many of the selected games had the tag when the picker opened. */
  taggedCount: number;
  gameCount: number;
  initialState: BulkTagState;
  state: BulkTagState;
}

export function buildBulkTagRows(
  tags: readonly Tag[],
  games: readonly Pick<GameEntry, 'tagIds'>[]
): BulkTagRow[] {
  const tagIdsByGame = games.map((game) => new Set(normalizeTagIds(game.tagIds)));

  return tags.flatMap((tag) => {
    const [tagId] = normalizeTagIds(tag.id === undefined ? [] : [tag.id]) as [number?];

    if (tagId === undefined) {
      return [];
    }

    const taggedCount = tagIdsByGame.filter((tagIds) => tagIds.has(tagId)).length;
    const initialState = resolveInitialState(taggedCount, games.length);

    return [
      {
        tagId,
        name: tag.name,
        taggedCount,
        gameCount: games.length,
        initialState,
        state: initialState,
      },
    ];
  });
}

/** Only a tag that opened mixed can return to mixed, which leaves every game as it was. */
export function getNextBulkTagState(row: BulkTagRow): BulkTagState {
  if (row.state === 'mixed') {
    return 'checked';
  }

  if (row.state === 'checked') {
    return 'unchecked';
  }

  return row.initialState === 'mixed' ? 'mixed' : 'checked';
}

export function isBulkTagRowChanged(row: BulkTagRow): boolean {
  return row.state !== row.initialState;
}

export function describeBulkTagRow(row: BulkTagRow): string {
  if (!isBulkTagRowChanged(row)) {
    return `${String(row.taggedCount)} of ${String(row.gameCount)}`;
  }

  return row.state === 'checked'
    ? `Add to ${String(row.gameCount - row.taggedCount)}`
    : `Remove from ${String(row.taggedCount)}`;
}

export function collectTagChanges(rows: readonly BulkTagRow[]): TagChanges {
  const changed = rows.filter((row) => isBulkTagRowChanged(row));

  return {
    addTagIds: changed.filter((row) => row.state === 'checked').map((row) => row.tagId),
    removeTagIds: changed.filter((row) => row.state === 'unchecked').map((row) => row.tagId),
  };
}

function resolveInitialState(taggedCount: number, gameCount: number): BulkTagState {
  if (taggedCount === 0) {
    return 'unchecked';
  }

  return taggedCount === gameCount ? 'checked' : 'mixed';
}
