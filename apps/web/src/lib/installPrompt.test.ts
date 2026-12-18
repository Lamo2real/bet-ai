import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { __resetInstallPrompt, captureInstallPrompt, promptInstall, useInstallPrompt } from './installPrompt';

afterEach(() => __resetInstallPrompt());

function fireBeforeInstall(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  e.prompt = vi.fn(async () => {});
  e.userChoice = Promise.resolve({ outcome });
  window.dispatchEvent(e);
  return e;
}

describe('the browser install prompt', () => {
  captureInstallPrompt(window);

  it('is kept for later and offered once', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current).toBe('unavailable');
    let e!: ReturnType<typeof fireBeforeInstall>;
    act(() => {
      e = fireBeforeInstall('accepted');
    });
    expect(e.defaultPrevented).toBe(true);
    expect(result.current).toBe('available');
    let ok = false;
    await act(async () => {
      ok = await promptInstall();
    });
    expect(e.prompt).toHaveBeenCalledTimes(1);
    expect(ok).toBe(true);
    expect(result.current).toBe('installed');
  });

  it('a dismissed prompt cannot be used again', async () => {
    const { result } = renderHook(() => useInstallPrompt());
    act(() => {
      fireBeforeInstall('dismissed');
    });
    await act(async () => {
      expect(await promptInstall()).toBe(false);
    });
    expect(result.current).toBe('unavailable');
    expect(await promptInstall()).toBe(false);
  });
});
