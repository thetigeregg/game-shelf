import type { Pool } from 'pg';
import { config } from '../config.js';
import { syncLaunchboxSourceCopies, withLaunchboxScanLock } from './copies.js';
import { parseLaunchboxPathMap } from './paths.js';
import { runLaunchboxScan, type LaunchboxScanSummary } from './scan.js';

export const LAUNCHBOX_SCAN_DEDUPE_KEY = 'launchbox-scan';

export interface LaunchboxScanJobSummary extends LaunchboxScanSummary {
  /** Games whose `sourceCopies` changed and were patched (each with a sync event). */
  sourceCopiesUpdated: number;
  /** Set when writing copies failed after a successful scan; the next scan tries again. */
  sourceCopiesError?: string;
}

/** Scans with the configured folder and path map, then writes `sourceCopies` onto games. */
export async function runConfiguredLaunchboxScan(
  pool: Pool,
  options: { force: boolean }
): Promise<LaunchboxScanJobSummary> {
  const summary = await runLaunchboxScan(pool, {
    platformsDir: config.launchboxPlatformsDir,
    pathMappings: parseLaunchboxPathMap(config.launchboxPathMap),
    maxEntryDropRatio: config.launchboxMaxEntryDropRatio,
    force: options.force,
  });
  // Under the scan lock, so a decision made meanwhile is never overwritten with stale copies.
  // A failure doesn't fail the scan, whose snapshot is already committed.
  try {
    const sourceCopiesUpdated = await withLaunchboxScanLock(pool, () =>
      syncLaunchboxSourceCopies(pool)
    );
    return { ...summary, sourceCopiesUpdated };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[launchbox] source_copies_sync_failed', { message });
    return { ...summary, sourceCopiesUpdated: 0, sourceCopiesError: message };
  }
}

/** Runs a queued `launchbox_scan` job. */
export function processQueuedLaunchboxScan(
  pool: Pool,
  payload: Record<string, unknown>
): Promise<LaunchboxScanJobSummary> {
  return runConfiguredLaunchboxScan(pool, { force: payload['force'] === true });
}
