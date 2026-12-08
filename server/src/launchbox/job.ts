import type { Pool } from 'pg';
import { config } from '../config.js';
import { parseLaunchboxPathMap } from './paths.js';
import { runLaunchboxScan, type LaunchboxScanSummary } from './scan.js';

export const LAUNCHBOX_SCAN_DEDUPE_KEY = 'launchbox-scan';

/** Runs a queued `launchbox_scan` job with the configured folder and path map. */
export function processQueuedLaunchboxScan(
  pool: Pool,
  payload: Record<string, unknown>
): Promise<LaunchboxScanSummary> {
  return runLaunchboxScan(pool, {
    platformsDir: config.launchboxPlatformsDir,
    pathMappings: parseLaunchboxPathMap(config.launchboxPathMap),
    maxEntryDropRatio: config.launchboxMaxEntryDropRatio,
    force: payload['force'] === true,
  });
}
