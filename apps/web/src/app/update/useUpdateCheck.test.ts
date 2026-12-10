import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUpdateCheck } from './useUpdateCheck';
import { fetchDeployedBuildId, parseBuildId } from './version';

const MIN = 60_000;
let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** A fake /version.json: returns whatever `deployed.id` is at the time of the call. */
function deployedServer(initial: string | null) {
  const deployed = { id: initial };
  const fetchBuildId = vi.fn(async () => deployed.id);
  return { deployed, fetchBuildId };
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useUpdateCheck', () => {
  it('shows nothing while the deployed build is the running one', async () => {
    const { fetchBuildId } = deployedServer('build-a');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    await advance(5 * MIN);
    expect(fetchBuildId).toHaveBeenCalledTimes(1);
    expect(result.current.newId).toBeNull();
  });

  it('offers the new build when the deployed id differs, on the 5 minute check', async () => {
    const { fetchBuildId } = deployedServer('build-b');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    await advance(5 * MIN - 1);
    expect(fetchBuildId).not.toHaveBeenCalled();
    expect(result.current.newId).toBeNull();
    await advance(1);
    expect(result.current.newId).toBe('build-b');
  });

  it('Later hides the same new build, and a later build shows it again', async () => {
    const { deployed, fetchBuildId } = deployedServer('build-b');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    await advance(5 * MIN);
    expect(result.current.newId).toBe('build-b');

    act(() => result.current.later());
    expect(result.current.newId).toBeNull();
    await advance(15 * MIN);
    expect(fetchBuildId).toHaveBeenCalledTimes(4);
    expect(result.current.newId).toBeNull();

    deployed.id = 'build-c';
    await advance(5 * MIN);
    expect(result.current.newId).toBe('build-c');
  });

  it('forgets the offer when the deployed build goes back to the running one', async () => {
    const { deployed, fetchBuildId } = deployedServer('build-b');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    await advance(5 * MIN);
    expect(result.current.newId).toBe('build-b');
    deployed.id = 'build-a';
    await advance(5 * MIN);
    expect(result.current.newId).toBeNull();
  });

  it('never polls when turned off (development)', async () => {
    const { fetchBuildId } = deployedServer('build-b');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: false, fetchBuildId }));
    await advance(60 * MIN);
    act(() => setVisibility('visible'));
    await advance(1);
    expect(fetchBuildId).not.toHaveBeenCalled();
    expect(result.current.newId).toBeNull();
  });

  it('stops while the tab is hidden and checks at once when it is visible again', async () => {
    const { fetchBuildId } = deployedServer('build-b');
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    act(() => setVisibility('hidden'));
    await advance(30 * MIN);
    expect(fetchBuildId).not.toHaveBeenCalled();

    act(() => setVisibility('visible'));
    await advance(0);
    expect(fetchBuildId).toHaveBeenCalledTimes(1);
    expect(result.current.newId).toBe('build-b');
  });

  it('stays silent when the check fails', async () => {
    const failingFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const fetchBuildId = () => fetchDeployedBuildId(failingFetch as unknown as typeof fetch);
    const { result } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    await advance(15 * MIN);
    expect(failingFetch).toHaveBeenCalledTimes(3);
    expect(result.current.newId).toBeNull();
  });

  it('stops polling when unmounted', async () => {
    const { fetchBuildId } = deployedServer('build-b');
    const { unmount } = renderHook(() => useUpdateCheck({ currentId: 'build-a', enabled: true, fetchBuildId }));
    unmount();
    await advance(30 * MIN);
    expect(fetchBuildId).not.toHaveBeenCalled();
  });
});

describe('fetchDeployedBuildId', () => {
  it('asks past every cache, with a cache-busting query', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ buildId: 'abc123' }), { status: 200 }));
    await expect(fetchDeployedBuildId(fetchImpl as unknown as typeof fetch)).resolves.toBe('abc123');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/version\.json\?t=\d+$/);
    expect(init.cache).toBe('no-store');
  });

  it('gives null for a network error, an error status or the HTML fallback page', async () => {
    const network = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const notFound = vi.fn(async () => new Response('nope', { status: 404 }));
    const html = vi.fn(async () => new Response('<!doctype html><html></html>', { status: 200 }));
    await expect(fetchDeployedBuildId(network as unknown as typeof fetch)).resolves.toBeNull();
    await expect(fetchDeployedBuildId(notFound as unknown as typeof fetch)).resolves.toBeNull();
    await expect(fetchDeployedBuildId(html as unknown as typeof fetch)).resolves.toBeNull();
  });

  it('accepts only a short plain id', () => {
    expect(parseBuildId({ buildId: 'a1b2c3d4e5f6' })).toBe('a1b2c3d4e5f6');
    expect(parseBuildId({ buildId: '' })).toBeNull();
    expect(parseBuildId({ buildId: '<script>' })).toBeNull();
    expect(parseBuildId({ buildId: 42 })).toBeNull();
    expect(parseBuildId(null)).toBeNull();
  });
});
