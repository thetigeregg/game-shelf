import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compactMatchTitle,
  findHiddenPlaylistDiscIds,
  launchboxMatchPairKey,
  matchLaunchboxEntries,
  normalizeMatchTitle,
  stripEditionSuffix,
  type MatchableEntry,
  type MatchableGame,
} from './matching.js';

function game(
  igdbGameId: string,
  platformIgdbId: number,
  title: string,
  extra: Partial<MatchableGame> = {}
): MatchableGame {
  return {
    igdbGameId,
    platformIgdbId,
    title,
    customTitle: null,
    customPlatformIgdbId: null,
    ...extra,
  };
}

function entry(
  id: string,
  platformIgdbIds: number[],
  title: string,
  extra: Partial<MatchableEntry> = {}
): MatchableEntry {
  return { id, platformIgdbIds, title, alternateNames: [], applicationPath: '', ...extra };
}

void test('normalizeMatchTitle folds roman numerals, ampersands, and apostrophes', () => {
  assert.equal(
    normalizeMatchTitle('Shin Megami Tensei IV'),
    normalizeMatchTitle('Shin Megami Tensei 4')
  );
  assert.equal(normalizeMatchTitle('Sonic & Knuckles'), 'sonic and knuckles');
  assert.equal(normalizeMatchTitle("Bonk's Adventure"), 'bonks adventure');
});

void test('compactMatchTitle ignores romanization differences', () => {
  const compact = (title: string) => compactMatchTitle(normalizeMatchTitle(title));
  assert.equal(compact('Bushi Seiryuu-den'), compact('Bushi Seiryuuden'));
  assert.equal(compact('Kami wo Tsugu Shoujo'), compact('Kami o Tsugu Shōjo'));
  assert.equal(compact('Kondo ha Puzzle'), compact('Kondo wa Puzzle'));
  assert.equal(compact('DJMax Portable'), compact('DJ Max Portable'));
  assert.equal(compact('Shaman King: Asu he no Ishi'), compact('Shaman King: Asu e no Ishi'));
  assert.notEqual(compact('He-Man: Power of Grayskull'), compact('Man: Power of Grayskull'));
});

void test('exact matches work across same-platform groups but not across separate platforms', () => {
  const results = matchLaunchboxEntries(
    [
      game('1', 58, 'Gokujou Parodius'), // Super Famicom game
      game('2', 22, 'Wario Land II'), // Game Boy Color game
    ],
    [entry('a', [19], 'Gokujou Parodius'), entry('b', [33], 'Wario Land II')]
  );

  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.tier]),
    [['1', 'a', 'exact']]
  );
});

void test('every exact duplicate entry is matched, using the custom title and platform too', () => {
  const results = matchLaunchboxEntries(
    [game('1', 79, 'Original Title', { customTitle: 'Metal Slug', customPlatformIgdbId: 80 })],
    [
      entry('usa', [79], 'Metal Slug'),
      entry('jp', [80], 'Other', { alternateNames: ['Metal Slug'] }),
    ]
  );

  assert.deepEqual(results.map((r) => [r.launchboxGameId, r.tier, r.matchedVia]).sort(), [
    ['jp', 'exact', 'alternateName'],
    ['usa', 'exact', 'title'],
  ]);
});

void test('romanization variants auto-match', () => {
  const [result] = matchLaunchboxEntries(
    [game('1', 33, 'Dragon Ball Z: Goku Gekitou-den')],
    [entry('a', [33], 'Dragon Ball Z: Gokuu Gekitouden')]
  );
  assert.equal(result.tier, 'romanization');
});

void test('sequel numbers must agree for a fuzzy match', () => {
  const results = matchLaunchboxEntries(
    [game('1', 12, 'Castlevania: Lords of Shadow 2'), game('2', 12, 'Dead Rising 2')],
    [
      entry('a', [12], 'Castlevania: Lords of Shadow'),
      entry('b', [12], 'Dead Rising'),
      entry('c', [12], 'Dead Rising 2: Off the Record'),
    ]
  );

  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.tier]),
    [['2', 'c', 'review']]
  );
});

void test('a strong fuzzy match auto-matches and a subtitle prefix is only suggested', () => {
  const results = matchLaunchboxEntries(
    [game('1', 32, 'Cotton 2: Magical Night Dreams'), game('2', 7, 'Ehrgeiz')],
    [
      entry('a', [32], 'Magical Night Dreams: Cotton 2'),
      entry('b', [7], 'Ehrgeiz: God Bless the Ring'),
    ]
  );

  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.tier]),
    [
      ['1', 'strong'],
      ['2', 'review'],
    ]
  );
  assert.equal(results[1].score, 0.6);
});

void test('file names are a fallback name source, URIs are not', () => {
  const results = matchLaunchboxEntries(
    [game('1', 4, 'Glover'), game('2', 6, 'rungameid')],
    [
      entry('a', [4], 'Wrongly Scraped', {
        applicationPath: '\\\\nas-host\\share\\roms\\n64__pid-4\\Glover (USA).z64',
      }),
      entry('b', [6], 'Half-Life 2', { applicationPath: 'steam://rungameid' }),
    ]
  );

  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.matchedVia]),
    [['1', 'a', 'fileName']]
  );
});

void test('when games compete for one entry, the better claim keeps it and the other is demoted', () => {
  const results = matchLaunchboxEntries(
    [game('dkl1', 33, 'Donkey Kong Land'), game('dkl2', 33, 'Donkey Kong Land 2')],
    [entry('a', [33], 'Donkey Kong Land 2', { alternateNames: ['Donkey Kong Land'] })]
  );

  assert.deepEqual(results.map((r) => [r.igdbGameId, r.tier, r.matchedVia]).sort(), [
    ['dkl1', 'review', 'alternateName'],
    ['dkl2', 'exact', 'title'],
  ]);
});

void test('equal claims on one entry all keep their tier', () => {
  const results = matchLaunchboxEntries(
    [game('1', 46, 'Collection'), game('2', 46, 'Collection', { customTitle: null })],
    [entry('a', [46], 'Collection')]
  );
  assert.deepEqual(
    results.map((r) => r.tier),
    ['exact', 'exact']
  );
});

void test('rejected pairs are never suggested again', () => {
  const games = [game('1', 8, 'Ico')];
  const entries = [entry('a', [8], 'Ico')];

  assert.equal(matchLaunchboxEntries(games, entries).length, 1);
  assert.deepEqual(
    matchLaunchboxEntries(games, entries, {
      rejectedPairs: new Set([launchboxMatchPairKey('1', 8, 'a')]),
    }),
    []
  );
});

void test('games on platforms without LaunchBox entries and weak matches stay unmatched', () => {
  assert.deepEqual(
    matchLaunchboxEntries(
      [game('1', 167, 'Astro Bot'), game('2', 8, 'Ico')],
      [entry('a', [8], 'Shadow of the Colossus')]
    ),
    []
  );
});

void test('a lone X or V only suggests a match against a digit', () => {
  const results = matchLaunchboxEntries(
    [game('mmx', 6, 'Mega Man X'), game('ff10', 8, 'Final Fantasy X')],
    [entry('mm10', [6], 'Mega Man 10'), entry('ffx', [8], 'Final Fantasy X')]
  );
  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.tier]),
    [
      ['mmx', 'mm10', 'review'],
      ['ff10', 'ffx', 'exact'],
    ]
  );
});

void test('stripEditionSuffix removes trailing edition words only', () => {
  const base = (title: string) => stripEditionSuffix(normalizeMatchTitle(title));
  assert.equal(base('Fallout 3: Game of the Year Edition'), 'fallout 3');
  assert.equal(base('Batman: Arkham Asylum Game of the Year Edition'), 'batman arkham asylum');
  assert.equal(base('Dark Souls: Prepare to Die Edition'), 'dark souls');
  assert.equal(base('Grim Fandango Remastered'), 'grim fandango');
  assert.equal(base('Resident Evil 2: Dual Shock Ver.'), 'resident evil 2');
  assert.equal(base('Trine 2: Complete Story'), 'trine 2');
  assert.equal(base('Dead or Alive 5 Ultimate'), 'dead or alive 5 ultimate');
  assert.equal(base('Complete'), 'complete');
});

void test('another edition of the same game auto-matches as strong', () => {
  const results = matchLaunchboxEntries(
    [
      game('fo3', 6, 'Fallout 3'),
      game('re2', 7, 'Resident Evil 2'),
      game('dr2', 12, 'Dead Rising 2'),
      game('mmx', 6, 'Mega Man X Complete'),
    ],
    [
      entry('fo3goty', [6], 'Fallout 3: Game of the Year Edition'),
      entry('re2ds', [7], 'Resident Evil 2: Dual Shock Ver.'),
      entry('dr2otr', [12], 'Dead Rising 2: Off the Record'),
      entry('mm10', [6], 'Mega Man 10'),
    ]
  );
  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.tier]),
    [
      ['fo3', 'fo3goty', 'strong'],
      ['re2', 're2ds', 'strong'],
      ['dr2', 'dr2otr', 'review'], // a different game, not an edition
      ['mmx', 'mm10', 'review'], // a lone X is not 10
    ]
  );
  assert.equal(results[0].score, 0.9);
});

void test('a game with an automatic match gets no extra suggestions', () => {
  const results = matchLaunchboxEntries(
    [game('eba', 20, 'Elite Beat Agents'), game('ouendan', 20, 'Osu! Tatakae! Ouendan')],
    [
      entry('a', [20], 'Elite Beat Agents', { alternateNames: ['Osu! Tatakae! Ouendan'] }),
      entry('b', [20], 'Osu! Tatakae! Ouendan', { alternateNames: ['Elite Beat Agents'] }),
    ]
  );
  assert.deepEqual(
    results.map((r) => [r.igdbGameId, r.launchboxGameId, r.tier]),
    [
      ['eba', 'a', 'exact'],
      ['ouendan', 'b', 'exact'],
    ]
  );
});

void test('a lone-X review claim does not hide a real edition match', () => {
  const results = matchLaunchboxEntries(
    [game('ffx', 8, 'Final Fantasy X')],
    [entry('ff10', [8], 'Final Fantasy 10'), entry('ffxi', [8], 'Final Fantasy X International')]
  );
  assert.deepEqual(
    results.map((r) => [r.launchboxGameId, r.tier]),
    [['ffxi', 'strong']]
  );
});

void test('findHiddenPlaylistDiscIds skips hidden discs next to a visible playlist only', () => {
  const folder = '\\\\nas\\Games\\roms\\psx\\Xenogears';
  const disc = (
    id: string,
    path: string,
    extra: { hidden?: boolean; platformIgdbIds?: number[] } = {}
  ) => ({
    id,
    applicationPath: path,
    platformIgdbIds: extra.platformIgdbIds ?? [7],
    hidden: extra.hidden ?? true,
  });
  const ids = findHiddenPlaylistDiscIds([
    disc('m3u', `${folder}\\Xenogears (USA).m3u`, { hidden: false }),
    disc('d1', `${folder}\\Xenogears (USA) (Disc 1).chd`),
    // Windows paths ignore case.
    disc('d2', `${folder.toUpperCase()}\\Xenogears (USA) (Disc 2).chd`),
    // Visible discs, other folders, other platforms and hidden games elsewhere still count.
    disc('visible', `${folder}\\Xenogears (USA) (Disc 1).cue`, { hidden: false }),
    disc('elsewhere', '\\\\nas\\Games\\roms\\psx\\Other\\Other.chd'),
    disc('saturn', `${folder}\\Xenogears (USA) (Disc 1).chd`, { platformIgdbIds: [32] }),
    disc('no-path', ''),
    // A hidden game of its own in the same folder isn't a disc of the playlist.
    disc('other-game', `${folder}\\Chrono Cross (USA).chd`),
    disc('d3', `${folder}\\Xenogears (USA) [Disk 3 of 3].bin`),
  ]);
  assert.deepEqual([...ids].sort(), ['d1', 'd2', 'd3']);

  // A hidden playlist doesn't hide its discs, and no playlist means nothing is skipped.
  assert.equal(
    findHiddenPlaylistDiscIds([
      disc('m3u', `${folder}\\Xenogears (USA).m3u`),
      disc('d1', `${folder}\\Xenogears (USA) (Disc 1).chd`),
    ]).size,
    0
  );
  assert.deepEqual(
    [
      ...findHiddenPlaylistDiscIds([
        disc('m3u8', '/data/roms/psx/X/X.M3U8', { hidden: false }),
        disc('d1', '/data/roms/psx/X/X (Disc 1).chd'),
      ]),
    ],
    ['d1']
  );
});
