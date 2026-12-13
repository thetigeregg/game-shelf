import { describe, expect, it } from 'vitest';
import type { CopyLocation, SourceCopy } from '../models/game.models';
import {
  DEFAULT_COPY_LOCATIONS,
  DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS,
  addableCopyLocations,
  buildCopyLocationId,
  canonicalPlatformGroupId,
  collectCopyLocationFilterValues,
  describeSourceCopy,
  effectivePlatformIgdbId,
  hasCountedCopy,
  matchesCopyLocationFilter,
  isManualOnlyPlatform,
  isSourceCopyCounted,
  locationFitsPlatform,
  normalizeCopyLocations,
  normalizeGameCopies,
  normalizeManualOnlyPlatformIds,
  normalizeSourceCopies,
} from './game-copies';

const VITA: CopyLocation = {
  id: 'ps-vita',
  name: 'PS Vita',
  kind: 'hardware',
  platformIgdbIds: [46, 38, 7],
};
const DS: CopyLocation = {
  id: 'nintendo-ds',
  name: 'Nintendo DS',
  kind: 'hardware',
  platformIgdbIds: [20],
};

const COPY: SourceCopy = {
  source: 'launchbox',
  entryId: 'lb-1',
  title: 'Persona 4 Golden',
  kind: 'pc',
  label: 'PC',
  status: 'unverified',
};

describe('game copies', () => {
  it('maps platform aliases to one group, matching the server', () => {
    expect(canonicalPlatformGroupId(58)).toBe(19);
    expect(canonicalPlatformGroupId(159)).toBe(20);
    expect(canonicalPlatformGroupId(79)).toBe(80);
    expect(canonicalPlatformGroupId(33)).not.toBe(canonicalPlatformGroupId(22));
    expect(canonicalPlatformGroupId(8)).toBe(8);
  });

  it('keeps one valid manual copy per location', () => {
    expect(
      normalizeGameCopies([
        { locationId: 'ps-vita', addedAt: '2026-12-09T00:00:00.000Z' },
        { locationId: 'ps-vita', addedAt: '2026-12-10T00:00:00.000Z' },
        { locationId: ' ', addedAt: '2026-12-09T00:00:00.000Z' },
        { locationId: 'psp' },
        'junk',
        null,
      ])
    ).toEqual([{ locationId: 'ps-vita', addedAt: '2026-12-09T00:00:00.000Z' }]);
    expect(normalizeGameCopies(undefined)).toEqual([]);
  });

  it('keeps valid source copies and returns null when none are left', () => {
    expect(
      normalizeSourceCopies([
        COPY,
        { ...COPY, entryId: 'lb-2', label: '', title: 7 },
        { ...COPY, entryId: 'lb-3', status: 'gone' },
        { ...COPY, entryId: 'lb-4', source: 'steam' },
        { ...COPY, entryId: '' },
        { ...COPY, entryId: 'lb-5', fileName: ' Brain Lord (USA).sfc ' },
        { ...COPY, entryId: 'lb-6', fileName: 3 },
      ])
    ).toEqual([
      COPY,
      { ...COPY, entryId: 'lb-2', label: 'LaunchBox', title: '' },
      { ...COPY, entryId: 'lb-5', fileName: 'Brain Lord (USA).sfc' },
      { ...COPY, entryId: 'lb-6' },
    ]);
    expect(normalizeSourceCopies([{ ...COPY, kind: 'cloud' }])).toBeNull();
    expect(normalizeSourceCopies(null)).toBeNull();
  });

  it('normalizes the locations setting and falls back to the defaults', () => {
    expect(normalizeCopyLocations(undefined)).toEqual(DEFAULT_COPY_LOCATIONS);
    expect(normalizeCopyLocations([])).toEqual([]);
    expect(
      normalizeCopyLocations([
        { id: 'shelf', name: ' Shelf ', kind: 'nope', platformIgdbIds: [7, 7, -1, 'x', 1.5] },
        { id: 'shelf', name: 'Duplicate' },
        { id: 'no-name' },
        3,
      ])
    ).toEqual([{ id: 'shelf', name: 'Shelf', kind: 'other', platformIgdbIds: [7] }]);
    expect(normalizeCopyLocations([{ id: 'x', name: 'X' }])[0]?.platformIgdbIds).toEqual([]);
  });

  it('normalizes manual-only platforms and falls back to the defaults', () => {
    expect(normalizeManualOnlyPlatformIds(undefined)).toEqual(
      DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS
    );
    expect(normalizeManualOnlyPlatformIds([])).toEqual([]);
    expect(normalizeManualOnlyPlatformIds([46, 46, 0])).toEqual([46]);
  });

  it('uses the custom platform when the user set one', () => {
    expect(effectivePlatformIgdbId({ platformIgdbId: 6, customPlatformIgdbId: 46 })).toBe(46);
    expect(effectivePlatformIgdbId({ platformIgdbId: 6, customPlatformIgdbId: null })).toBe(6);
  });

  it('offers locations that fit the platform group and hold no copy yet', () => {
    expect(locationFitsPlatform(DS, 159)).toBe(true); // DSi game, DS location
    expect(locationFitsPlatform(VITA, 37)).toBe(false);
    expect(addableCopyLocations([VITA, DS], 38, [])).toEqual([VITA]);
    expect(
      addableCopyLocations([VITA, DS], 38, [{ locationId: 'ps-vita', addedAt: '2026-12-09' }])
    ).toEqual([]);
  });

  it('counts automatic copies unless the file is missing or the platform is manual-only', () => {
    expect(isManualOnlyPlatform(137, [37])).toBe(true); // New 3DS covered by 3DS
    expect(isManualOnlyPlatform(6, [37])).toBe(false);
    expect(isSourceCopyCounted(COPY, false)).toBe(true);
    expect(isSourceCopyCounted(COPY, true)).toBe(false);
    expect(isSourceCopyCounted({ ...COPY, status: 'fileMissing' }, false)).toBe(false);
  });

  it('has a counted copy with any manual copy or a counted automatic one', () => {
    const base = { platformIgdbId: 38, customPlatformIgdbId: null };
    expect(hasCountedCopy({ ...base, copies: [{ locationId: 'gone', addedAt: 'x' }] }, [38])).toBe(
      true
    );
    expect(hasCountedCopy({ ...base, sourceCopies: [COPY] }, [])).toBe(true);
    expect(hasCountedCopy({ ...base, sourceCopies: [COPY] }, [38])).toBe(false);
    expect(
      hasCountedCopy({ ...base, sourceCopies: [{ ...COPY, status: 'fileMissing' }] }, [])
    ).toBe(false);
    // The custom platform decides whether it's manual-only.
    expect(
      hasCountedCopy({ platformIgdbId: 6, customPlatformIgdbId: 38, sourceCopies: [COPY] }, [38])
    ).toBe(false);
    expect(hasCountedCopy({ ...base, sourceCopies: null }, [])).toBe(false);
    expect(hasCountedCopy(base, [])).toBe(false);
  });

  it('matches a copy location filter by manual location or automatic kind', () => {
    const base = { platformIgdbId: 38, customPlatformIgdbId: null };
    const game = {
      ...base,
      copies: [{ locationId: 'ps-vita', addedAt: 'x' }],
      sourceCopies: [COPY],
    };
    expect(matchesCopyLocationFilter(game, ['ps-vita'], [])).toBe(true);
    expect(matchesCopyLocationFilter(game, ['psp'], [])).toBe(false);
    expect(matchesCopyLocationFilter(game, ['auto:pc'], [])).toBe(true);
    expect(matchesCopyLocationFilter(game, ['auto:nas'], [])).toBe(false);
    // An automatic copy on a manual-only platform doesn't count.
    expect(matchesCopyLocationFilter(game, ['auto:pc'], [38])).toBe(false);
    expect(matchesCopyLocationFilter(base, ['auto:pc', 'psp'], [])).toBe(false);
  });

  it('collects the copy location filter values some game has a copy at', () => {
    const games = [
      {
        platformIgdbId: 38,
        customPlatformIgdbId: null,
        copies: [{ locationId: 'psp', addedAt: 'x' }],
      },
      { platformIgdbId: 38, customPlatformIgdbId: null, sourceCopies: [COPY] },
      {
        platformIgdbId: 6,
        customPlatformIgdbId: null,
        copies: [{ locationId: 'ps-vita', addedAt: 'x' }],
        sourceCopies: [{ ...COPY, kind: 'store' as const, status: 'fileMissing' as const }],
      },
      { platformIgdbId: 6, customPlatformIgdbId: null, copies: null, sourceCopies: null },
    ];
    expect(collectCopyLocationFilterValues(games, [])).toEqual(['auto:pc', 'ps-vita', 'psp']);
    // An automatic copy on a manual-only platform doesn't count, so its source isn't offered.
    expect(collectCopyLocationFilterValues(games, [38])).toEqual(['ps-vita', 'psp']);
    expect(collectCopyLocationFilterValues([], [])).toEqual([]);
  });

  it('describes an automatic copy by place and status', () => {
    expect(describeSourceCopy(COPY)).toBe('PC · not checked');
    expect(describeSourceCopy({ ...COPY, label: 'Steam', status: 'owned' })).toBe('Steam · owned');
    expect(describeSourceCopy({ ...COPY, label: 'LaunchBox', status: 'present' })).toBe(
      'LaunchBox · file found'
    );
    expect(describeSourceCopy({ ...COPY, status: 'installed' })).toBe('PC · installed');
    expect(describeSourceCopy({ ...COPY, status: 'fileMissing' })).toBe('PC · file missing');
  });

  it('builds unique slug ids for new locations', () => {
    expect(buildCopyLocationId('Game Boy Advance SP', [])).toBe('game-boy-advance-sp');
    expect(buildCopyLocationId('PS Vita', [VITA])).toBe('ps-vita-2');
    expect(buildCopyLocationId('!!!', [])).toBe('location');
  });
});
