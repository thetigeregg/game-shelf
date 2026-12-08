import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEquivalentPlatformIds, canonicalPlatformGroupId } from './platform-groups.js';

void test('canonicalPlatformGroupId maps aliases and leaves other platforms alone', () => {
  assert.equal(canonicalPlatformGroupId(58), 19); // Super Famicom → SNES
  assert.equal(canonicalPlatformGroupId(99), 18); // Famicom → NES
  assert.equal(canonicalPlatformGroupId(79), 80); // Neo Geo MVS → AES
  assert.equal(canonicalPlatformGroupId(19), 19);
  assert.equal(canonicalPlatformGroupId(8), 8);
});

void test('Game Boy / Color, WonderSwan / Color, and TurboGrafx-16 / CD stay separate', () => {
  assert.notEqual(canonicalPlatformGroupId(123), canonicalPlatformGroupId(57));
  assert.notEqual(canonicalPlatformGroupId(33), canonicalPlatformGroupId(22));
  assert.notEqual(canonicalPlatformGroupId(86), canonicalPlatformGroupId(150));
});

void test('buildEquivalentPlatformIds returns the whole group from any member', () => {
  assert.deepEqual(
    [...buildEquivalentPlatformIds(18)].sort((a, b) => a - b),
    [18, 51, 99]
  );
  assert.deepEqual(
    [...buildEquivalentPlatformIds(99)].sort((a, b) => a - b),
    [18, 51, 99]
  );
  assert.deepEqual([...buildEquivalentPlatformIds(8)], [8]);
});
