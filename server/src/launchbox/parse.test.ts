import assert from 'node:assert/strict';
import test from 'node:test';
import { LaunchboxXmlParseError, parseLaunchboxPlatformXml } from './parse.js';

const SAMPLE = `<?xml version="1.0" encoding="utf-8"?>
<LaunchBox>
  <Game>
    <ApplicationPath>\\\\nas-host\\share\\roms\\snes__pid-19\\Brain Lord (USA).sfc</ApplicationPath>
    <DatabaseID>1718</DatabaseID>
    <ID>game-1</ID>
    <Platform>Super Nintendo Entertainment System</Platform>
    <Title>Brain Lord &amp; Friends</Title>
    <InstallationState>Unknown</InstallationState>
    <Source></Source>
    <Hide>false</Hide>
    <Broken>true</Broken>
    <PlayCount>3</PlayCount>
    <PlayTime>5400</PlayTime>
    <LastPlayedDate>2026-11-01T08:13:22.0563221+01:00</LastPlayedDate>
    <SomeFutureField>ignored</SomeFutureField>
  </Game>
  <Game>
    <ApplicationPath>steam://rungameid/220</ApplicationPath>
    <ID>game-2</ID>
    <Platform>Windows</Platform>
    <Title>Half-Life 2</Title>
    <InstallationState>NotInstalled</InstallationState>
    <Source>Steam</Source>
    <Hide>true</Hide>
    <DatabaseID></DatabaseID>
  </Game>
  <Game>
    <Title>No id, skipped</Title>
  </Game>
  <AlternateName>
    <GameID>game-1</GameID>
    <Name>Brain Lord (Japan)</Name>
    <Region>Japan</Region>
  </AlternateName>
  <AlternateName>
    <GameId>game-1</GameId>
    <Name>Brain Lord: Alt</Name>
  </AlternateName>
  <AlternateName>
    <GameID>game-2</GameID>
    <Name></Name>
  </AlternateName>
  <AdditionalApplication>
    <GameID>game-1</GameID>
  </AdditionalApplication>
</LaunchBox>`;

void test('parseLaunchboxPlatformXml reads games, alternate names, and typed fields', () => {
  const entries = parseLaunchboxPlatformXml(SAMPLE);

  assert.equal(entries.length, 2);
  const [rom, store] = entries;
  assert.deepEqual(rom, {
    id: 'game-1',
    title: 'Brain Lord & Friends',
    platformName: 'Super Nintendo Entertainment System',
    applicationPath: '\\\\nas-host\\share\\roms\\snes__pid-19\\Brain Lord (USA).sfc',
    installationState: 'Unknown',
    source: null,
    hidden: false,
    broken: true,
    launchboxDbId: 1718,
    playCount: 3,
    playTimeSeconds: 5400,
    lastPlayedAt: '2026-11-01T07:13:22.056Z',
    alternateNames: ['Brain Lord (Japan)', 'Brain Lord: Alt'],
  });
  assert.equal(store.source, 'Steam');
  assert.equal(store.hidden, true);
  assert.equal(store.launchboxDbId, null);
  assert.equal(store.playCount, null);
  assert.equal(store.lastPlayedAt, null);
  assert.deepEqual(store.alternateNames, []);
});

void test('parseLaunchboxPlatformXml handles a single game and an empty library', () => {
  const single = parseLaunchboxPlatformXml(
    '<LaunchBox><Game><ID>only</ID><Title>Solo</Title></Game></LaunchBox>'
  );
  assert.equal(single.length, 1);
  assert.equal(single[0].title, 'Solo');
  assert.equal(single[0].applicationPath, '');

  assert.deepEqual(parseLaunchboxPlatformXml('<LaunchBox></LaunchBox>'), []);
});

void test('parseLaunchboxPlatformXml rejects malformed XML and a missing root', () => {
  assert.throws(
    () => parseLaunchboxPlatformXml('<LaunchBox><Game><ID>x</ID></LaunchBox>'),
    LaunchboxXmlParseError
  );
  assert.throws(() => parseLaunchboxPlatformXml('<Other></Other>'), /Missing <LaunchBox>/);
  // A truncated file (e.g. caught mid-sync) must fail rather than silently lose games.
  assert.throws(
    () => parseLaunchboxPlatformXml('<LaunchBox><Game><ID>x</ID></Game>'),
    /Invalid XML at line 1/
  );
});

void test('parseLaunchboxPlatformXml ignores unparsable or out-of-range numbers and dates', () => {
  const [entry] = parseLaunchboxPlatformXml(
    '<LaunchBox><Game><ID>a</ID><PlayCount>-1</PlayCount><PlayTime>3000000000</PlayTime><LastPlayedDate>never</LastPlayedDate><DatabaseID>0</DatabaseID></Game></LaunchBox>'
  );
  assert.equal(entry.playCount, null);
  assert.equal(entry.playTimeSeconds, null);
  assert.equal(entry.lastPlayedAt, null);
  assert.equal(entry.launchboxDbId, null);
});
