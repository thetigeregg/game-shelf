import type { Pool } from 'pg';
import { config } from '../config.js';
import { syncLaunchboxSourceCopies } from './copies.js';
import { parseLaunchboxPathMap } from './paths.js';
import { runLaunchboxScan, type LaunchboxScanSummary } from './scan.js';

export const LAUNCHBOX_SCAN_DEDUPE_KEY = 'launchbox-scan';

export interface LaunchboxScanJobSummary extends LaunchboxScanSummary {
  /** Games whose `sourceCopies` changed and were patched (each with a sync event). */
  sourceCopiesUpdated: number;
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
  const sourceCopiesUpdated = await syncLaunchboxSourceCopies(pool);
  return { ...summary, sourceCopiesUpdated };
}

/** Runs a queued `launchbox_scan` job. */
export function processQueuedLaunchboxScan(
  pool: Pool,
  payload: Record<string, unknown>
): Promise<LaunchboxScanJobSummary> {
  return runConfiguredLaunchboxScan(pool, { force: payload['force'] === true });
}
