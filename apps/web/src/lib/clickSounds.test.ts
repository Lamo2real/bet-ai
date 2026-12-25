import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOUNDS_KEY, setSoundsOn, soundsOn } from './clickSounds';

const param = () => ({ value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });

/** Counts the sound sources that start. */
function fakeAudio() {
  const start = vi.fn();
  const peaks: number[] = [];
  class FakeAudioContext {
    state = 'running';
    currentTime = 0;
    sampleRate = 8000;
    destination = {};
    resume = () => Promise.resolve();
    createGain = () => ({
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: (v: number) => peaks.push(v) },
      connect: vi.fn(),
    });
    createOscillator = () => ({ type: '', frequency: param(), connect: vi.fn(), start, stop: vi.fn() });
    createBufferSource = () => ({ buffer: null, connect: vi.fn(), start, stop: vi.fn() });
    createBiquadFilter = () => ({ type: '', frequency: param(), Q: param(), connect: vi.fn() });
    createBuffer = (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) });
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return { start, peaks };
}

/** A fresh module, so each test makes its own audio context. */
async function sounds() {
  vi.resetModules();
  return (await import('./clickSounds')).ClickSounds;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('ClickSounds', () => {
  it('plays Screen Tap and Double Buzz by default, quietly', async () => {
    const { start, peaks } = fakeAudio();
    const s = await sounds();
    s.click();
    expect(start).toHaveBeenCalledTimes(2);
    s.fail();
    expect(start).toHaveBeenCalledTimes(4);
    expect(Math.max(...peaks)).toBeLessThan(0.2);
    expect(s.clickNames).toEqual(['Screen Tap']);
    expect(s.failNames).toEqual(['Double Buzz']);
  });

  it('is silent when muted', async () => {
    const { start } = fakeAudio();
    localStorage.setItem(SOUNDS_KEY, 'off');
    const s = await sounds();
    s.click();
    s.fail();
    expect(start).not.toHaveBeenCalled();
  });

  it('is silent before the first click or key press on the page', async () => {
    const { start } = fakeAudio();
    vi.stubGlobal('navigator', { userActivation: { hasBeenActive: false } });
    (await sounds()).fail();
    expect(start).not.toHaveBeenCalled();
  });

  it('does nothing in a browser without Web Audio', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const s = await sounds();
    expect(() => s.click()).not.toThrow();
  });
});

describe('mute setting', () => {
  it('is on at first and remembers the choice', () => {
    expect(soundsOn()).toBe(true);
    setSoundsOn(false);
    expect(soundsOn()).toBe(false);
    expect(localStorage.getItem(SOUNDS_KEY)).toBe('off');
    setSoundsOn(true);
    expect(soundsOn()).toBe(true);
  });

  it('still works until the page closes when storage is blocked', () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    setSoundsOn(false);
    expect(soundsOn()).toBe(false);
    blocked.mockRestore();
    setSoundsOn(true);
    expect(soundsOn()).toBe(true);
  });
});
