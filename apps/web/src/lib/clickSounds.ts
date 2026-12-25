import { useSyncExternalStore } from 'react';

/**
 * The app's click sounds, made with the Web Audio API (no audio files), and the setting that mutes them.
 * lib/soundFeedback.ts decides when they play. Nothing else should need to call click() or fail().
 *
 * Sound is an extra: where it is missing or blocked, every function here does nothing and never throws.
 */

interface LayerBase {
  /** Seconds the layer lasts. */
  d: number;
  /** Loudness, 0 to 1, before the volume is applied. */
  g: number;
  /** Seconds to wait before it starts. */
  at?: number;
  /** Frequency in Hz (the filter's frequency for noise). */
  f: number;
}
interface ToneLayer extends LayerBase {
  w: OscillatorType;
  /** Slide to this frequency by the end. */
  to?: number;
}
interface NoiseLayer extends LayerBase {
  w: 'noise';
  filter: BiquadFilterType;
  q: number;
}
type Layer = ToneLayer | NoiseLayer;

const CLICKS = {
  'Screen Tap': [
    { w: 'sine', f: 1200, d: 0.035, g: 0.5 },
    { w: 'noise', filter: 'bandpass', f: 3000, q: 2, d: 0.012, g: 0.3 },
  ],
} satisfies Record<string, Layer[]>;

const FAILS = {
  'Double Buzz': [
    { w: 'square', f: 150, d: 0.08, g: 0.3 },
    { w: 'square', f: 150, d: 0.1, g: 0.3, at: 0.11 },
  ],
} satisfies Record<string, Layer[]>;

export type ClickName = keyof typeof CLICKS;
export type FailName = keyof typeof FAILS;

/** Modest on purpose: a click is felt more than heard. */
export const DEFAULT_VOLUME = 0.35;

// ---------- mute setting (this device only) ----------

export const SOUNDS_KEY = 'bet-ai:sounds';

const listeners = new Set<() => void>();
/** The choice while storage is blocked: it lasts until the page closes. */
let unsaved: boolean | null = null;

export function soundsOn(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(SOUNDS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundsOn(on: boolean): void {
  try {
    localStorage.setItem(SOUNDS_KEY, on ? 'on' : 'off');
    unsaved = null;
  } catch {
    unsaved = on;
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Changed in another tab.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function useSoundsOn(): boolean {
  return useSyncExternalStore(subscribe, soundsOn);
}

// ---------- player ----------

let ctx: AudioContext | null = null;

/** The running audio context, or null when the browser has none or would not allow sound yet. */
function audio(): AudioContext | null {
  if (typeof AudioContext === 'undefined') return null;
  // Before the first click or key press browsers refuse sound (and log a warning).
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return null;
  ctx ??= new AudioContext();
  if (ctx.state !== 'running') void ctx.resume().catch(() => {});
  return ctx;
}

function playLayer(ac: AudioContext, l: Layer, volume: number): void {
  const t = ac.currentTime + 0.01 + (l.at ?? 0);
  const end = t + l.d;
  const amp = ac.createGain();
  amp.gain.setValueAtTime(0.0001, t);
  amp.gain.exponentialRampToValueAtTime(Math.max(l.g * volume, 0.0002), t + 0.002);
  amp.gain.exponentialRampToValueAtTime(0.0001, end);
  amp.connect(ac.destination);

  let src: AudioScheduledSourceNode;
  if (l.w === 'noise') {
    const buffer = ac.createBuffer(1, Math.ceil(ac.sampleRate * l.d), ac.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const noise = ac.createBufferSource();
    noise.buffer = buffer;
    const filter = ac.createBiquadFilter();
    filter.type = l.filter;
    filter.frequency.value = l.f;
    filter.Q.value = l.q;
    noise.connect(filter);
    filter.connect(amp);
    src = noise;
  } else {
    const tone = ac.createOscillator();
    tone.type = l.w;
    tone.frequency.setValueAtTime(l.f, t);
    if (l.to) tone.frequency.exponentialRampToValueAtTime(l.to, end);
    tone.connect(amp);
    src = tone;
  }
  src.start(t);
  src.stop(end);
}

function play(layers: readonly Layer[], volume: number): void {
  if (!soundsOn()) return;
  try {
    const ac = audio();
    if (ac) for (const l of layers) playLayer(ac, l, volume);
  } catch {
    /* no sound: the app works the same */
  }
}

export const ClickSounds = {
  click: (name: ClickName = 'Screen Tap', volume: number = DEFAULT_VOLUME) => play(CLICKS[name], volume),
  fail: (name: FailName = 'Double Buzz', volume: number = DEFAULT_VOLUME) => play(FAILS[name], volume),
  /** Wakes the audio up during the click itself: some browsers allow that only inside the event. */
  prepare: () => play([], 0),
  clickNames: Object.keys(CLICKS) as ClickName[],
  failNames: Object.keys(FAILS) as FailName[],
};
