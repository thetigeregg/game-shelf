import { DEFAULT_GAME_LIST_FILTERS } from '../core/models/game.models';
import {
  applyMetadataSelectionToFilters,
  parseMetadataFilterSelection,
} from '../features/game-list/metadata-filter.utils';

describe('List-page metadata filter selection', () => {
  it('applies genre selection as a list filter and resets search', () => {
    expect(
      applyMetadataSelectionToFilters({
        kind: 'genre',
        value: '  RPG ',
      })
    ).toEqual({
      ...DEFAULT_GAME_LIST_FILTERS,
      genres: ['RPG'],
    });
  });

  it('reads a metadata link from query params, rejecting unknown kinds and blank values', () => {
    expect(parseMetadataFilterSelection('series', ' Metal Gear ')).toEqual({
      kind: 'series',
      value: 'Metal Gear',
    });
    expect(parseMetadataFilterSelection('platform', 'Switch')).toBeNull();
    expect(parseMetadataFilterSelection('genre', '  ')).toBeNull();
    expect(parseMetadataFilterSelection(null, 'RPG')).toBeNull();
    expect(parseMetadataFilterSelection('genre', null)).toBeNull();
  });

  it('ignores empty metadata values', () => {
    expect(
      applyMetadataSelectionToFilters({
        kind: 'genre',
        value: '   ',
      })
    ).toEqual(DEFAULT_GAME_LIST_FILTERS);
  });
});
