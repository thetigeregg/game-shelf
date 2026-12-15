import { isCompatTrackedPlatform, parsePlatformIdList } from './emulation-compat-platforms';

describe('isCompatTrackedPlatform', () => {
  it('returns true for platforms with compatibility tracking', () => {
    expect(isCompatTrackedPlatform(21)).toBe(true); // GameCube
    expect(isCompatTrackedPlatform(8)).toBe(true); // PlayStation 2
  });

  it('returns false for platforms without compatibility tracking', () => {
    expect(isCompatTrackedPlatform(130)).toBe(false); // Switch
    expect(isCompatTrackedPlatform(167)).toBe(false); // PS5
    expect(isCompatTrackedPlatform(18)).toBe(false); // NES
  });

  it('returns false for null, undefined, or non-numeric input', () => {
    expect(isCompatTrackedPlatform(null)).toBe(false);
    expect(isCompatTrackedPlatform(undefined)).toBe(false);
  });
});

describe('parsePlatformIdList', () => {
  it('returns sorted unique positive integer ids', () => {
    expect(parsePlatformIdList(JSON.stringify([37, 8, 8, '5', -1, 2.5, 0]))).toEqual([8, 37]);
  });

  it('returns an empty list for missing or malformed input', () => {
    expect(parsePlatformIdList(null)).toEqual([]);
    expect(parsePlatformIdList('')).toEqual([]);
    expect(parsePlatformIdList('{bad')).toEqual([]);
    expect(parsePlatformIdList('{"8":true}')).toEqual([]);
  });
});
