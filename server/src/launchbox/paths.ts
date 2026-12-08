import path from 'node:path';

/**
 * - `nas`: a Windows path under a mapped prefix; the file can be checked from the container
 * - `unmapped`: a network path (`\\host\share\...`) with no mapping; can't be checked
 * - `store`: a launcher URI (`steam://…`, `com.epicgames.launcher://…`); use InstallationState
 * - `pc`: a relative or local-drive path that only the gaming PC can see; can't be checked
 * - `empty`: no path at all
 */
export type LaunchboxPathKind = 'nas' | 'unmapped' | 'store' | 'pc' | 'empty';

export interface LaunchboxPathMapping {
  /** Normalized: backslashes, lower case, no trailing separator. */
  windowsPrefix: string;
  /** Absolute POSIX path in the container, no trailing slash. */
  containerPath: string;
}

export interface ClassifiedLaunchboxPath {
  kind: LaunchboxPathKind;
  /** Set only for `nas`. */
  containerPath: string | null;
}

const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const DRIVE_PATTERN = /^[a-z]:[\\/]/i;

/**
 * Parses `LAUNCHBOX_PATH_MAP`: `;`-separated `windowsPrefix=containerPath` pairs, e.g.
 * `\\<nas-host>\<share>\roms=/data/roms`. Invalid pairs are skipped. Longer prefixes are tried first.
 */
export function parseLaunchboxPathMap(raw: string): LaunchboxPathMapping[] {
  const mappings: LaunchboxPathMapping[] = [];

  for (const pair of raw.split(';')) {
    const separator = pair.lastIndexOf('=');
    if (separator <= 0) {
      continue;
    }
    const windowsPrefix = normalizeWindowsPrefix(pair.slice(0, separator));
    const containerPath = pair
      .slice(separator + 1)
      .trim()
      .replace(/\/+$/, '');
    if (!windowsPrefix || !path.posix.isAbsolute(containerPath)) {
      continue;
    }
    mappings.push({ windowsPrefix, containerPath: containerPath || '/' });
  }

  return mappings.sort((a, b) => b.windowsPrefix.length - a.windowsPrefix.length);
}

export function classifyLaunchboxPath(
  applicationPath: string,
  mappings: readonly LaunchboxPathMapping[]
): ClassifiedLaunchboxPath {
  const trimmed = applicationPath.trim();
  if (!trimmed) {
    return { kind: 'empty', containerPath: null };
  }
  if (URI_SCHEME_PATTERN.test(trimmed)) {
    return { kind: 'store', containerPath: null };
  }

  const normalized = trimmed.replace(/\//g, '\\');
  const isNetworkPath = normalized.startsWith('\\\\');
  if (isNetworkPath || DRIVE_PATTERN.test(normalized)) {
    const containerPath = translateMappedPath(normalized, mappings);
    if (containerPath) {
      return { kind: 'nas', containerPath };
    }
    return { kind: isNetworkPath ? 'unmapped' : 'pc', containerPath: null };
  }

  return { kind: 'pc', containerPath: null };
}

function translateMappedPath(
  normalizedPath: string,
  mappings: readonly LaunchboxPathMapping[]
): string | null {
  const lower = normalizedPath.toLowerCase();

  for (const mapping of mappings) {
    if (!lower.startsWith(mapping.windowsPrefix)) {
      continue;
    }
    const rest = normalizedPath.slice(mapping.windowsPrefix.length);
    if (rest.length > 0 && !rest.startsWith('\\')) {
      continue; // `\\nas\roms2` must not match the prefix `\\nas\roms`
    }

    const relative = rest.split('\\').filter(Boolean).join('/');
    const resolved = path.posix.normalize(path.posix.join(mapping.containerPath, relative));
    const root = mapping.containerPath === '/' ? '/' : `${mapping.containerPath}/`;
    if (resolved !== mapping.containerPath && !resolved.startsWith(root)) {
      return null; // `..` escaped the mapped directory
    }
    return resolved;
  }

  return null;
}

function normalizeWindowsPrefix(value: string): string {
  return value.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}
