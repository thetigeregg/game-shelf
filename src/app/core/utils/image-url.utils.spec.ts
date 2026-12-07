import { describe, expect, it } from 'vitest';
import {
  buildProxyImageUrl,
  buildThumbImageUrl,
  isDataOrBlobUrl,
  normalizeImageSourceUrl,
  toProxyEligibleImageUrl,
  withIgdbRetinaVariant,
} from './image-url.utils';

describe('image-url utils', () => {
  it('normalizes safe external URLs and rejects credential-bearing ones', () => {
    expect(normalizeImageSourceUrl('//images.igdb.com/igdb/image/upload/t_720p/hash.jpg')).toBe(
      'https://images.igdb.com/igdb/image/upload/t_720p/hash.jpg'
    );
    expect(
      normalizeImageSourceUrl('https://user:pass@images.igdb.com/igdb/image/upload/t_720p/hash.jpg')
    ).toBeNull();
  });

  it('allows only safe non-http URL forms', () => {
    expect(normalizeImageSourceUrl('data:image/png;base64,AAA')).toBe('data:image/png;base64,AAA');
    expect(normalizeImageSourceUrl('blob:https://example.com/id')).toBe(
      'blob:https://example.com/id'
    );
    expect(normalizeImageSourceUrl('/assets/cover.jpg')).toBe('/assets/cover.jpg');
    expect(normalizeImageSourceUrl('./assets/cover.jpg')).toBe('./assets/cover.jpg');
    expect(normalizeImageSourceUrl('file:///tmp/cover.jpg')).toBeNull();
    expect(normalizeImageSourceUrl('ftp://example.com/cover.jpg')).toBeNull();
    expect(normalizeImageSourceUrl('javascript:alert(1)')).toBeNull();
  });

  it('passes capacitor://localhost/_capacitor_file_/ URLs through unchanged', () => {
    const nativeUrl =
      'capacitor://localhost/_capacitor_file_/var/mobile/Containers/Data/Application/ABC/Library/Caches/image-cache/abc123';
    expect(normalizeImageSourceUrl(nativeUrl)).toBe(nativeUrl);
    // capacitor:// URLs are not proxy-eligible and should be returned as-is by buildProxyImageUrl
    expect(buildProxyImageUrl(nativeUrl, 'https://api.example.com')).toBe(nativeUrl);
  });

  it('rejects non-convertFileSrc capacitor:// URLs', () => {
    expect(normalizeImageSourceUrl('capacitor://evil.example.com/path')).toBeNull();
    expect(normalizeImageSourceUrl('capacitor://localhost/other')).toBeNull();
  });

  it('applies retina variants and proxy routing with shared eligibility rules', () => {
    const retinaUrl = withIgdbRetinaVariant(
      'https://images.igdb.com/igdb/image/upload/t_720p/hash.jpg'
    );

    expect(retinaUrl).toBe('https://images.igdb.com/igdb/image/upload/t_720p_2x/hash.jpg');
    expect(toProxyEligibleImageUrl(retinaUrl)).toBe(retinaUrl);
    expect(buildProxyImageUrl(retinaUrl, 'https://api.example.com')).toContain(
      encodeURIComponent(retinaUrl)
    );
    expect(buildProxyImageUrl(retinaUrl, ' https://api.example.com/ ')).toBe(
      `https://api.example.com/v1/images/proxy?url=${encodeURIComponent(retinaUrl)}`
    );
  });

  it('does not treat data or blob urls as proxy-eligible but flags them for prefetch skips', () => {
    expect(toProxyEligibleImageUrl('data:image/png;base64,AAA')).toBeNull();
    expect(isDataOrBlobUrl('data:image/png;base64,AAA')).toBe(true);
    expect(isDataOrBlobUrl('blob:https://example.com/id')).toBe(true);
    expect(isDataOrBlobUrl('https://example.com/image.jpg')).toBe(false);
  });

  it('proxies small TheGamesDB box art for thumbs', () => {
    const small = 'https://cdn.thegamesdb.net/images/small/boxart/front/1-1.jpg';

    for (const size of ['original', 'large', 'medium', 'small']) {
      expect(
        buildThumbImageUrl(
          `https://cdn.thegamesdb.net/images/${size}/boxart/front/1-1.jpg`,
          'https://api.example.com'
        )
      ).toBe(`https://api.example.com/v1/images/proxy?url=${encodeURIComponent(small)}`);
    }
  });

  it('uses medium TheGamesDB box art for tiles, and IGDB retina as for rows', () => {
    const api = 'https://api.example.com';
    const medium = 'https://cdn.thegamesdb.net/images/medium/boxart/front/1-1.jpg';

    for (const size of ['original', 'large', 'medium', 'small']) {
      expect(
        buildThumbImageUrl(
          `https://cdn.thegamesdb.net/images/${size}/boxart/front/1-1.jpg`,
          api,
          'tile'
        )
      ).toBe(`${api}/v1/images/proxy?url=${encodeURIComponent(medium)}`);
    }
    expect(
      buildThumbImageUrl('https://images.igdb.com/igdb/image/upload/t_cover_big/a.jpg', api, 'tile')
    ).toBe('https://images.igdb.com/igdb/image/upload/t_cover_big_2x/a.jpg');
  });

  it('keeps other thumbs direct and rejects unusable sources', () => {
    const api = 'https://api.example.com';

    expect(
      buildThumbImageUrl('https://images.igdb.com/igdb/image/upload/t_cover_big/a.jpg', api)
    ).toBe('https://images.igdb.com/igdb/image/upload/t_cover_big_2x/a.jpg');
    expect(buildThumbImageUrl('data:image/png;base64,AAA', api)).toBe('data:image/png;base64,AAA');
    expect(buildThumbImageUrl('blob:https://example.com/id', api)).toBe(
      'blob:https://example.com/id'
    );
    expect(buildThumbImageUrl(' data:image/png;base64,AAA ', api)).toBe(
      'data:image/png;base64,AAA'
    );
    expect(buildThumbImageUrl('https://example.com/a.jpg', api)).toBe('https://example.com/a.jpg');
    expect(buildThumbImageUrl(null, api)).toBeNull();
    expect(buildThumbImageUrl('  ', api)).toBeNull();
    expect(buildThumbImageUrl('javascript:alert(1)', api)).toBeNull();
  });
});
