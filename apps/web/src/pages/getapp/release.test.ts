import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_NAMES, RELEASE_API, UNREACHABLE, fetchDesktopRelease, formatSize, isNewerVersion, parseRelease, versionFrom } from './release';

const asset = (name: string, size = 12_345_678) => ({ name, size, state: 'uploaded', browser_download_url: `https://evil.example.test/${name}` });

beforeEach(() => sessionStorage.clear());

describe('reading the desktop-latest release', () => {
  it('maps only the published files, and always uses the stable download link', () => {
    const r = parseRelease({
      published_at: '2026-12-16T21:00:00Z',
      assets: [asset(FILE_NAMES['mac-dmg']), asset('latest.json', 900), asset('SHA256SUMS', 300), asset('something-else.zip')],
    });
    expect(r.reachable).toBe(true);
    expect(Object.keys(r.files)).toEqual(['mac-dmg']);
    expect(r.files['mac-dmg']?.url).toBe('https://github.com/Lamo2real/bet-ai/releases/download/desktop-latest/bet-ai-mac-universal.dmg');
    expect(r.files['windows-exe']).toBeUndefined();
    expect(r.publishedAt).toBe('2026-12-16T21:00:00Z');
  });

  it('ignores files that are still uploading and odd answers', () => {
    expect(parseRelease({ assets: [{ ...asset(FILE_NAMES['linux-deb']), state: 'starter' }] }).files).toEqual({});
    expect(parseRelease(null).files).toEqual({});
    expect(parseRelease({ assets: 'nope' }).files).toEqual({});
    expect(parseRelease({ assets: [{ name: 7 }] }).files).toEqual({});
  });

  it('no release yet (404) means no files, not an error', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 404 }));
    const r = await fetchDesktopRelease(fetchFn as unknown as typeof fetch, 1000);
    expect(fetchFn).toHaveBeenCalledWith(RELEASE_API, expect.objectContaining({ credentials: 'omit' }));
    expect(r).toEqual({ reachable: true, files: {}, publishedAt: null, version: null });
  });

  it('a rate limit, a server error or no connection means unreachable', async () => {
    for (const fetchFn of [
      vi.fn(async () => new Response('{}', { status: 403 })),
      vi.fn(async () => new Response('{}', { status: 502 })),
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    ]) {
      sessionStorage.clear();
      expect(await fetchDesktopRelease(fetchFn as unknown as typeof fetch, 1000)).toEqual(UNREACHABLE);
    }
  });

  it('keeps an answer for 10 minutes, so a visitor does not use up the GitHub limit', async () => {
    const body = { assets: [asset(FILE_NAMES['windows-exe'])] };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const f = fetchFn as unknown as typeof fetch;
    await fetchDesktopRelease(f, 0);
    await fetchDesktopRelease(f, 9 * 60 * 1000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await fetchDesktopRelease(f, 11 * 60 * 1000);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('reads the version from the release title and compares versions', () => {
    expect(parseRelease({ name: 'bet-ai desktop apps 0.2.0', assets: [] }).version).toBe('0.2.0');
    expect(versionFrom('bet-ai desktop apps')).toBeNull();
    expect(isNewerVersion('0.2.0', '0.1.9')).toBe(true);
    expect(isNewerVersion('0.10.0', '0.9.0')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(false);
    expect(isNewerVersion(null, '0.1.0')).toBe(false);
    expect(isNewerVersion('0.2.0', undefined)).toBe(false);
  });

  it('formats sizes', () => {
    expect(formatSize(0)).toBeNull();
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatSize(84 * 1024 * 1024)).toBe('84 MB');
  });
});
