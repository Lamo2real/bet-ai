import { useQuery } from '@tanstack/react-query';

/**
 * Which desktop downloads exist right now. .github/workflows/desktop.yml publishes them to the GitHub
 * Release "desktop-latest" under fixed names, with latest.json beside them. A browser cannot read
 * latest.json itself (the download link sends no CORS header), so we read the release's file list from
 * the GitHub API, which does allow it. A file that is not in the list shows "Coming soon", never a link.
 */

export const RELEASE_REPO = 'Lamo2real/bet-ai';
export const RELEASE_TAG = 'desktop-latest';
export const RELEASE_API = `https://api.github.com/repos/${RELEASE_REPO}/releases/tags/${RELEASE_TAG}`;
export const RELEASE_PAGE = `https://github.com/${RELEASE_REPO}/releases/tag/${RELEASE_TAG}`;
const DOWNLOAD_BASE = `https://github.com/${RELEASE_REPO}/releases/download/${RELEASE_TAG}/`;

export type FileKey = 'mac-dmg' | 'windows-exe' | 'windows-msi' | 'linux-appimage' | 'linux-deb';

/** The fixed file names the workflow publishes. Keep in step with desktop.yml. */
export const FILE_NAMES: Record<FileKey, string> = {
  'mac-dmg': 'bet-ai-mac-universal.dmg',
  'windows-exe': 'bet-ai-windows-x64-setup.exe',
  'windows-msi': 'bet-ai-windows-x64.msi',
  'linux-appimage': 'bet-ai-linux-x86_64.AppImage',
  'linux-deb': 'bet-ai-linux-amd64.deb',
};

export interface DesktopFile {
  name: string;
  /** Always the stable download link, never a URL taken from the answer. */
  url: string;
  sizeBytes: number;
}

export interface DesktopRelease {
  /** False when the release could not be read (offline, blocked, GitHub busy). */
  reachable: boolean;
  files: Partial<Record<FileKey, DesktopFile>>;
  /** When the files were last published (UTC ISO string), if known. */
  publishedAt: string | null;
  /** The app version, read from the release title ("bet-ai desktop apps 0.2.0"), if known. */
  version: string | null;
}

export const UNREACHABLE: DesktopRelease = { reachable: false, files: {}, publishedAt: null, version: null };

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)/;

/** The x.y.z version in a release title, or null. */
export function versionFrom(title: unknown): string | null {
  if (typeof title !== 'string') return null;
  const m = VERSION_RE.exec(title);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

/** True when `latest` is a higher x.y.z version than `current`. Unknown versions are never newer. */
export function isNewerVersion(latest: string | null | undefined, current: string | null | undefined): boolean {
  const a = latest ? VERSION_RE.exec(latest) : null;
  const b = current ? VERSION_RE.exec(current) : null;
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(a[i]) - Number(b[i]);
    if (d !== 0) return d > 0;
  }
  return false;
}

interface GitHubAsset {
  name?: unknown;
  size?: unknown;
  state?: unknown;
}

/** Turns the GitHub API answer into our files. Anything unexpected is simply left out. */
export function parseRelease(body: unknown): DesktopRelease {
  if (!body || typeof body !== 'object') return { reachable: true, files: {}, publishedAt: null, version: null };
  const { assets, published_at: publishedAt, name: title } = body as { assets?: unknown; published_at?: unknown; name?: unknown };
  const list: GitHubAsset[] = Array.isArray(assets) ? (assets as GitHubAsset[]) : [];
  const byName = new Map<string, GitHubAsset>();
  for (const a of list) {
    if (typeof a?.name === 'string' && (a.state === undefined || a.state === 'uploaded')) byName.set(a.name, a);
  }
  const files: DesktopRelease['files'] = {};
  for (const key of Object.keys(FILE_NAMES) as FileKey[]) {
    const name = FILE_NAMES[key];
    const asset = byName.get(name);
    if (!asset) continue;
    files[key] = {
      name,
      url: DOWNLOAD_BASE + encodeURIComponent(name),
      sizeBytes: typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : 0,
    };
  }
  return {
    reachable: true,
    files,
    publishedAt: typeof publishedAt === 'string' ? publishedAt : null,
    version: versionFrom(title),
  };
}

const CACHE_KEY = 'betai.desktopRelease.v2';
const CACHE_MS = 10 * 60 * 1000;

function readCache(now: number): DesktopRelease | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(CACHE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as { at: number; release: DesktopRelease };
    return now - cached.at < CACHE_MS ? cached.release : null;
  } catch {
    return null;
  }
}

function writeCache(now: number, release: DesktopRelease): void {
  try {
    globalThis.sessionStorage?.setItem(CACHE_KEY, JSON.stringify({ at: now, release }));
  } catch {
    // Private mode or full storage: we simply ask again next time.
  }
}

/**
 * Reads the release. Never throws: a 404 (nothing published yet) means no files; anything else that
 * goes wrong (offline, the 60 an hour limit for visitors, a blocked request) means "not reachable", and
 * the page then offers the release page link instead.
 */
export async function fetchDesktopRelease(fetchFn: typeof fetch = fetch, now = Date.now()): Promise<DesktopRelease> {
  const cached = readCache(now);
  if (cached) return cached;
  try {
    const res = await fetchFn(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (res.status === 404) {
      const none: DesktopRelease = { reachable: true, files: {}, publishedAt: null, version: null };
      writeCache(now, none);
      return none;
    }
    if (!res.ok) return UNREACHABLE;
    const release = parseRelease(await res.json());
    writeCache(now, release);
    return release;
  } catch {
    return UNREACHABLE;
  }
}

/** The release file list, shared by every caller. `enabled: false` asks nothing (and returns no data). */
export function useDesktopRelease(enabled = true) {
  return useQuery({
    queryKey: ['desktop-release'],
    queryFn: () => fetchDesktopRelease(),
    enabled,
    staleTime: CACHE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/** "84 MB", for the line under a download button. */
export function formatSize(bytes: number): string | null {
  if (!bytes || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}
