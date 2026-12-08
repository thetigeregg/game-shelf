import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyLaunchboxPath, parseLaunchboxPathMap } from './paths.js';

const MAPPINGS = parseLaunchboxPathMap(
  '\\\\nas-host\\share\\roms=/data/roms; Z:\\games\\=/data/games/ ;invalid;=/x;\\\\nas-host\\share=relative'
);

void test('parseLaunchboxPathMap normalizes pairs, skips invalid ones, and sorts longest first', () => {
  assert.deepEqual(MAPPINGS, [
    { windowsPrefix: '\\\\nas-host\\share\\roms', containerPath: '/data/roms' },
    { windowsPrefix: 'z:\\games', containerPath: '/data/games' },
  ]);
  assert.deepEqual(parseLaunchboxPathMap(''), []);
  assert.deepEqual(parseLaunchboxPathMap('//nas-host/share/roms/=/data/roms'), [
    { windowsPrefix: '\\\\nas-host\\share\\roms', containerPath: '/data/roms' },
  ]);
});

void test('classifyLaunchboxPath translates mapped network and drive paths', () => {
  assert.deepEqual(
    classifyLaunchboxPath('\\\\NAS-HOST\\share\\roms\\snes__pid-19\\Game (USA).sfc', MAPPINGS),
    { kind: 'nas', containerPath: '/data/roms/snes__pid-19/Game (USA).sfc' }
  );
  assert.deepEqual(classifyLaunchboxPath('z:/games/ps3/Folder', MAPPINGS), {
    kind: 'nas',
    containerPath: '/data/games/ps3/Folder',
  });
  assert.deepEqual(classifyLaunchboxPath('\\\\nas-host\\share\\roms', MAPPINGS), {
    kind: 'nas',
    containerPath: '/data/roms',
  });
});

void test('classifyLaunchboxPath does not match partial folder names or escape the mapping', () => {
  assert.deepEqual(classifyLaunchboxPath('\\\\nas-host\\share\\roms2\\a.bin', MAPPINGS), {
    kind: 'unmapped',
    containerPath: null,
  });
  assert.deepEqual(
    classifyLaunchboxPath('\\\\nas-host\\share\\roms\\..\\..\\etc\\passwd', MAPPINGS),
    {
      kind: 'unmapped',
      containerPath: null,
    }
  );
});

void test('classifyLaunchboxPath recognizes store URIs, PC-only paths, and empty paths', () => {
  assert.equal(classifyLaunchboxPath('steam://rungameid/220', MAPPINGS).kind, 'store');
  assert.equal(
    classifyLaunchboxPath('com.epicgames.launcher://apps/Fowl?action=launch', MAPPINGS).kind,
    'store'
  );
  assert.equal(
    classifyLaunchboxPath('..\\Vita3k\\portable\\fs\\ux0\\app\\PCSE00000', MAPPINGS).kind,
    'pc'
  );
  assert.equal(classifyLaunchboxPath('C:\\Program Files\\Example\\game.exe', MAPPINGS).kind, 'pc');
  assert.equal(classifyLaunchboxPath('\\\\other-host\\share\\game.iso', MAPPINGS).kind, 'unmapped');
  assert.equal(classifyLaunchboxPath('   ', MAPPINGS).kind, 'empty');
});
