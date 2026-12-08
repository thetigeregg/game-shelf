import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveLaunchboxPlatform } from './platforms.js';

void test('resolveLaunchboxPlatform maps LaunchBox platform names', () => {
  assert.deepEqual(resolveLaunchboxPlatform('Sony Playstation 2', 'D:\\ps2\\game.iso'), {
    platformIgdbIds: [8],
    knownPlatformName: true,
  });
  assert.deepEqual(resolveLaunchboxPlatform('Sega CD 32X', '').platformIgdbIds, [30, 78]);
  assert.deepEqual(resolveLaunchboxPlatform('  windows ', '').platformIgdbIds, [6]);
});

void test('resolveLaunchboxPlatform adds __pid-N folders from the path', () => {
  assert.deepEqual(
    resolveLaunchboxPlatform(
      'Nintendo Famicom Disk System',
      '\\\\nas-host\\share\\roms\\fds__pid-18\\Game.fds'
    ).platformIgdbIds,
    [18, 51]
  );
  assert.deepEqual(resolveLaunchboxPlatform('My Custom Platform', '/roms/x__pid-24/y.gba'), {
    platformIgdbIds: [24],
    knownPlatformName: false,
  });
});

void test('resolveLaunchboxPlatform reports unknown names with no ids', () => {
  assert.deepEqual(resolveLaunchboxPlatform('Unknown Console', 'C:\\games\\a.bin'), {
    platformIgdbIds: [],
    knownPlatformName: false,
  });
});
