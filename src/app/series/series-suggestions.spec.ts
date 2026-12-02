import { describe, expect, it } from 'vitest';
import { countLibrarySeries, mergeSeriesSuggestions } from './series-suggestions';

describe('series suggestions', () => {
  it('counts distinct library games per series, skipping tracked series', () => {
    const counts = countLibrarySeries(
      [
        { igdbGameId: '1', collectionIds: [10, 20] },
        // Same game on another platform counts once.
        { igdbGameId: '1', collectionIds: [10] },
        { igdbGameId: '2', collectionIds: [10, 30] },
        { igdbGameId: '3', collectionIds: [30] },
        { igdbGameId: '4', collectionIds: [5] },
        { igdbGameId: '5' },
      ],
      new Set([20])
    );

    expect(counts).toEqual([
      { igdbCollectionId: 10, libraryGameCount: 2 },
      { igdbCollectionId: 30, libraryGameCount: 2 },
      { igdbCollectionId: 5, libraryGameCount: 1 },
    ]);
  });

  it('adds names in count order and drops series IGDB did not return', () => {
    const suggestions = mergeSeriesSuggestions(
      [
        { igdbCollectionId: 10, libraryGameCount: 3 },
        { igdbCollectionId: 30, libraryGameCount: 1 },
        { igdbCollectionId: 99, libraryGameCount: 1 },
      ],
      [
        { igdbCollectionId: 30, name: 'Zelda', gameCount: 40 },
        { igdbCollectionId: 10, name: 'Mario', gameCount: 90 },
      ]
    );

    expect(suggestions).toEqual([
      { igdbCollectionId: 10, name: 'Mario', gameCount: 90, libraryGameCount: 3 },
      { igdbCollectionId: 30, name: 'Zelda', gameCount: 40, libraryGameCount: 1 },
    ]);
  });
});
