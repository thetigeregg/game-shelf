/**
 * Whether a game counts as owned: the app's "Has a copy" rule (hasCountedCopy in
 * src/app/core/data/game-copies.ts). Keep the two in step.
 */

/** The synced setting listing platforms whose LaunchBox copies don't count. */
export const MANUAL_ONLY_PLATFORMS_SETTING_KEY = 'game-shelf:copies:manual-only-platforms';

/** The app's default when the setting was never saved: PS Vita, 3DS, PSP, DS. */
export const DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS: readonly number[] = [46, 37, 38, 20];

/** IGDB platforms that hold the same games, alias → canonical (server/src/platform-groups.ts). */
const PLATFORM_ALIAS_TO_CANONICAL: Readonly<Record<number, number>> = {
  99: 18, // Family Computer → NES
  51: 18, // Family Computer Disk System → NES
  58: 19, // Super Famicom → SNES
  137: 37, // New Nintendo 3DS → Nintendo 3DS
  159: 20, // Nintendo DSi → Nintendo DS
  510: 24, // e-Reader → Game Boy Advance
  79: 80, // Neo Geo MVS → Neo Geo AES
};

function canonicalPlatformGroupId(platformIgdbId: number): number {
  return PLATFORM_ALIAS_TO_CANONICAL[platformIgdbId] ?? platformIgdbId;
}

/** Parses the setting's JSON value; anything but an array falls back to the default. */
export function parseManualOnlyPlatformIds(value: unknown): number[] {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      parsed = null;
    }
  }
  if (!Array.isArray(parsed)) {
    return [...DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS];
  }
  return [
    ...new Set(
      parsed.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0)
    ),
  ];
}

export function hasCountedCopy(
  game: {
    manualCopyCount: number;
    sourceCopies: readonly { status: string }[];
    effectivePlatformIgdbId: number;
  },
  manualOnlyPlatformIds: readonly number[]
): boolean {
  if (game.manualCopyCount > 0) {
    return true;
  }
  const group = canonicalPlatformGroupId(game.effectivePlatformIgdbId);
  const manualOnly = manualOnlyPlatformIds.some((id) => canonicalPlatformGroupId(id) === group);
  return !manualOnly && game.sourceCopies.some((copy) => copy.status !== 'fileMissing');
}
