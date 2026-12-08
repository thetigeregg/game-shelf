/**
 * IGDB platforms that hold the same games and are treated as one platform when matching files
 * or library entries to games (e.g. a Super Famicom game can sit in an SNES folder).
 *
 * Maps an alias platform id to its canonical id. Platforms not listed are their own group.
 * Game Boy / Game Boy Color, WonderSwan / WonderSwan Color, and TurboGrafx-16 / TurboGrafx-CD
 * are deliberately separate: the newer system's games don't run on the older one.
 */
export const PLATFORM_ALIAS_TO_CANONICAL: Readonly<Record<number, number>> = {
  99: 18, // Family Computer → NES
  51: 18, // Family Computer Disk System → NES
  58: 19, // Super Famicom → SNES
  137: 37, // New Nintendo 3DS → Nintendo 3DS
  159: 20, // Nintendo DSi → Nintendo DS
  510: 24, // e-Reader → Game Boy Advance
  79: 80, // Neo Geo MVS → Neo Geo AES
};

export function canonicalPlatformGroupId(platformIgdbId: number): number {
  return PLATFORM_ALIAS_TO_CANONICAL[platformIgdbId] ?? platformIgdbId;
}

/** Every platform id in the same group as the given one, including itself. */
export function buildEquivalentPlatformIds(platformIgdbId: number): Set<number> {
  const canonicalPlatformId = canonicalPlatformGroupId(platformIgdbId);
  const ids = new Set<number>([canonicalPlatformId, platformIgdbId]);

  for (const [sourceIdRaw, destinationId] of Object.entries(PLATFORM_ALIAS_TO_CANONICAL)) {
    if (destinationId === canonicalPlatformId) {
      ids.add(Number.parseInt(sourceIdRaw, 10));
    }
  }

  return ids;
}
