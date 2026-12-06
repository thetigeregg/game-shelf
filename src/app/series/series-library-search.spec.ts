import { describe, expect, it } from 'vitest';
import {
  SERIES_LIBRARY_RESULT_LIMIT,
  type SeriesLibrarySearchGame,
  searchSeriesLibrary,
} from './series-library-search';

function game(overrides: Partial<SeriesLibrarySearchGame> = {}): SeriesLibrarySearchGame {
  return {
    igdbGameId: '1',
    title: 'Pokémon Red',
    customTitle: null,
    coverUrl: null,
    coverSource: 'none',
    gameType: undefined,
    platform: 'Game Boy',
    platformIgdbId: 33,
    releaseDate: null,
    releaseYear: 1996,
    ...overrides,
  };
}

describe('searchSeriesLibrary', () => {
  it('matches titles regardless of case and accents, sorted without a leading article', () => {
    const games = [
      game(),
      game({ igdbGameId: '2', title: 'The Legend of Zelda' }),
      game({ igdbGameId: '3', title: 'A Link to the Past' }),
      game({ igdbGameId: '4', title: 'Kirby' }),
    ];

    expect(searchSeriesLibrary(games, '  POKEMON ', new Set()).items).toMatchObject([
      { igdbGameId: '1', gameType: null, platform: null, platforms: ['Game Boy'] },
    ]);
    expect(searchSeriesLibrary(games, '', new Set()).items.map((item) => item.title)).toEqual([
      'Kirby',
      'The Legend of Zelda',
      'A Link to the Past',
      'Pokémon Red',
    ]);
  });

  it('lists at most the limit and counts every match', () => {
    const games = Array.from({ length: SERIES_LIBRARY_RESULT_LIMIT + 5 }, (_, index) =>
      game({ igdbGameId: String(index), title: `Game ${String(index).padStart(3, '0')}` })
    );

    const result = searchSeriesLibrary(games, '', new Set(['0']));

    expect(result.items).toHaveLength(SERIES_LIBRARY_RESULT_LIMIT);
    expect(result.total).toBe(SERIES_LIBRARY_RESULT_LIMIT + 4);
    expect(result.items[0].title).toBe('Game 001');
  });
});
