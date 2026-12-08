import { parsePlatformIdFromFolderName } from '../roms.js';

/** LaunchBox platform names (as written in `<Platform>`) → IGDB platform ids. */
export const LAUNCHBOX_PLATFORM_IGDB_IDS: Readonly<Record<string, readonly number[]>> = {
  Arcade: [52],
  'Atari 2600': [59],
  'Atari Jaguar': [62],
  'Atari Lynx': [61],
  'Microsoft MSX': [27],
  'Microsoft MSX2': [53],
  'Microsoft Xbox': [11],
  'Microsoft Xbox 360': [12],
  'Microsoft Xbox One': [49],
  'MS-DOS': [13],
  'NEC PC-9801': [149],
  'NEC TurboGrafx-16': [86],
  'NEC TurboGrafx-CD': [150],
  'Nintendo 3DS': [37],
  'Nintendo 64': [4],
  'Nintendo DS': [20],
  'Nintendo Entertainment System': [18],
  'Nintendo Famicom Disk System': [51],
  'Nintendo Game Boy': [33],
  'Nintendo Game Boy Advance': [24],
  'Nintendo Game Boy Color': [22],
  'Nintendo GameCube': [21],
  'Nintendo Pokemon Mini': [166],
  'Nintendo Switch': [130],
  'Nintendo Virtual Boy': [87],
  'Nintendo Wii': [5],
  'Nintendo Wii U': [41],
  'Panasonic 3DO': [50],
  'Sega 32X': [30],
  'Sega CD': [78],
  'Sega CD 32X': [78, 30],
  'Sega Dreamcast': [23],
  'Sega Game Gear': [35],
  'Sega Genesis': [29],
  'Sega Master System': [64],
  'Sega Saturn': [32],
  'Sega SG-1000': [84],
  'SNK Neo Geo AES': [80],
  'SNK Neo Geo CD': [136],
  'SNK Neo Geo MVS': [79],
  'SNK Neo Geo Pocket': [119],
  'SNK Neo Geo Pocket Color': [120],
  'Sony Playstation': [7],
  'Sony Playstation 2': [8],
  'Sony Playstation 3': [9],
  'Sony Playstation 4': [48],
  'Sony Playstation 5': [167],
  'Sony Playstation Vita': [46],
  'Sony PSP': [38],
  'Super Nintendo Entertainment System': [19],
  Windows: [6],
  WonderSwan: [57],
  'WonderSwan Color': [123],
};

export interface ResolvedLaunchboxPlatform {
  platformIgdbIds: number[];
  /** False when the platform name isn't in the table (a `__pid-N` folder may still resolve it). */
  knownPlatformName: boolean;
}

/**
 * Resolves an entry's IGDB platforms from its LaunchBox platform name plus any `__pid-N` folder
 * in its path (the ROM-folder convention).
 */
export function resolveLaunchboxPlatform(
  platformName: string,
  applicationPath: string
): ResolvedLaunchboxPlatform {
  const ids = new Set<number>();
  const fromName = lookupPlatformName(platformName);
  fromName?.forEach((id) => ids.add(id));

  for (const segment of applicationPath.split(/[\\/]/)) {
    const pid = parsePlatformIdFromFolderName(segment);
    if (pid !== null) {
      ids.add(pid);
    }
  }

  return { platformIgdbIds: [...ids].sort((a, b) => a - b), knownPlatformName: fromName !== null };
}

function lookupPlatformName(platformName: string): readonly number[] | null {
  const trimmed = platformName.trim();
  if (Object.hasOwn(LAUNCHBOX_PLATFORM_IGDB_IDS, trimmed)) {
    return LAUNCHBOX_PLATFORM_IGDB_IDS[trimmed];
  }
  const lower = trimmed.toLowerCase();
  for (const [name, ids] of Object.entries(LAUNCHBOX_PLATFORM_IGDB_IDS)) {
    if (name.toLowerCase() === lower) {
      return ids;
    }
  }
  return null;
}
