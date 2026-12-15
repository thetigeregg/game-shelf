// Keep in sync with config/emulation-compat-platform-map.json and
// server/src/emulation-compat/platform-map.ts — these are the platforms with
// real per-title emulator compatibility tracking.
export const COMPAT_TRACKED_PLATFORMS: ReadonlyArray<{ igdbId: number; name: string }> = [
  { igdbId: 5, name: 'Wii' },
  { igdbId: 21, name: 'GameCube' },
  { igdbId: 8, name: 'PlayStation 2' },
  { igdbId: 11, name: 'Xbox' },
  { igdbId: 12, name: 'Xbox 360' },
  { igdbId: 9, name: 'PlayStation 3' },
  { igdbId: 41, name: 'Wii U' },
  { igdbId: 46, name: 'PlayStation Vita' },
  { igdbId: 37, name: '3DS' },
];

const COMPAT_TRACKED_PLATFORM_IGDB_IDS: ReadonlySet<number> = new Set(
  COMPAT_TRACKED_PLATFORMS.map((platform) => platform.igdbId)
);

export function isCompatTrackedPlatform(platformIgdbId: number | null | undefined): boolean {
  return typeof platformIgdbId === 'number' && COMPAT_TRACKED_PLATFORM_IGDB_IDS.has(platformIgdbId);
}

/**
 * Parses a stored JSON list of platform IGDB ids into sorted, unique, positive
 * integers. Malformed input yields an empty list.
 */
export function parsePlatformIdList(raw: string | null | undefined): number[] {
  if (!raw) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const ids = parsed.filter((value): value is number => Number.isInteger(value) && value > 0);
    return [...new Set(ids)].sort((left, right) => left - right);
  } catch {
    return [];
  }
}
