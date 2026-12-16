import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS,
  hasCountedCopy,
  parseManualOnlyPlatformIds,
} from './copy-ownership.js';

void test('parseManualOnlyPlatformIds reads the JSON value and falls back to the default', () => {
  assert.deepEqual(parseManualOnlyPlatformIds('[6, 6, 130, -1, 1.5, "x"]'), [6, 130]);
  assert.deepEqual(parseManualOnlyPlatformIds([]), []);
  assert.deepEqual(parseManualOnlyPlatformIds('{"a":1}'), [
    ...DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS,
  ]);
  assert.deepEqual(parseManualOnlyPlatformIds('not json'), [
    ...DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS,
  ]);
  assert.deepEqual(parseManualOnlyPlatformIds(undefined), [
    ...DEFAULT_MANUAL_ONLY_PLATFORM_IGDB_IDS,
  ]);
});

void test('hasCountedCopy needs a manual copy or a present automatic copy off manual-only platforms', () => {
  const game = (overrides: Partial<Parameters<typeof hasCountedCopy>[0]>) => ({
    manualCopyCount: 0,
    sourceCopies: [],
    effectivePlatformIgdbId: 6,
    ...overrides,
  });
  assert.equal(hasCountedCopy(game({}), []), false);
  assert.equal(hasCountedCopy(game({ manualCopyCount: 1 }), [6]), true);
  assert.equal(hasCountedCopy(game({ sourceCopies: [{ status: 'owned' }] }), []), true);
  assert.equal(hasCountedCopy(game({ sourceCopies: [{ status: 'fileMissing' }] }), []), false);
  assert.equal(hasCountedCopy(game({ sourceCopies: [{ status: 'present' }] }), [6]), false);
  // Super Famicom (58) and SNES (19) are one group.
  assert.equal(
    hasCountedCopy(
      game({ effectivePlatformIgdbId: 58, sourceCopies: [{ status: 'present' }] }),
      [19]
    ),
    false
  );
});
