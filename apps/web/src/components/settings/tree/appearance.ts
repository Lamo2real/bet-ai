import { Clock, Globe, Image, Layers, Type, Volume2 } from 'lucide-react';
import { soundsOn } from '../../../lib/clickSounds';
import { PRESETS, type PresetKey } from '../../background/presets';
import { ORCHARD_TITLE, timeIn, timeZoneCity } from './format';
import { leaf, type Orchard } from './types';

const GLASS_WORDS: Record<string, string> = {
  FULL: 'Navigation and sheets bend the background like real glass. Lists stay frosted so scrolling stays smooth. (Chrome and Edge. Other browsers show the Lite look.)',
  LITE: 'Panels are frosted: the background behind them is softly blurred.',
  OFF: 'Panels are solid. Fastest, and easiest to read.',
};

const MOTION_WORDS: Record<string, string> = {
  SYSTEM: 'Animations follow your device setting.',
  REDUCED: 'Fades instead of movement. Nothing slides or repeats.',
  FULL: 'Short, gentle animations are on.',
};

export function backgroundName(v: string): string {
  if (v === 'CUSTOM') return 'Your own picture';
  if (v === 'COLOR') return 'Your own colours';
  return PRESETS[v as PresetKey]?.name ?? v;
}

export const appearanceOrchard: Orchard = {
  id: 'appearance',
  number: 4,
  title: ORCHARD_TITLE.appearance,
  description: 'Background, glass effect, time zone, text size, motion and sounds.',
  fruit: 'lemon',
  accent: 'var(--orchard-lemon)',
  summary: (s) => `${backgroundName(s.appearance.background)}, text ${s.appearance.textScale}%`,
  trees: [
    {
      id: 'background',
      title: 'Background',
      description: 'The picture behind the app.',
      icon: Image,
      summary: (s) => backgroundName(s.appearance.background),
      branches: [
        {
          id: 'picture',
          title: 'Picture',
          description: 'Pick a built-in backdrop or use your own photo.',
          leaves: [
            leaf<string>({
              id: 'appearance-background',
              path: 'appearance.background',
              title: 'Background picture',
              description: 'Five built-in backdrops, your own photo, or your own colours.',
              help: 'Your own picture stays on this device and is never uploaded.',
              synonyms: ['wallpaper', 'backdrop', 'theme', 'photo', 'image', 'picture'],
              control: { type: 'image' },
              preview: true,
              fruit: (v) =>
                v === 'CUSTOM'
                  ? 'Your own picture shows behind everything. It stays on this device.'
                  : v === 'COLOR'
                    ? 'Your own colours show behind everything. They stay on this device.'
                    : `${backgroundName(v)} shows behind everything.`,
              summary: (v) => backgroundName(v),
            }),
            leaf<number>({
              id: 'appearance-backgroundDim',
              path: 'appearance.backgroundDim',
              title: 'Darken the background',
              description: 'Makes text easier to read on busy pictures.',
              synonyms: ['dim', 'dark', 'brightness', 'contrast', 'readability'],
              control: { type: 'slider', min: 0, max: 80, step: 5, store: 'int', format: (n) => `${n}%` },
              preview: true,
              fruit: (v) => (v === 0 ? 'The background is shown at full brightness.' : `The background is ${v}% darker, so text is easier to read.`),
              summary: (v) => `${v}% darker`,
            }),
          ],
        },
      ],
    },
    {
      id: 'glass',
      title: 'Glass effect',
      description: 'How the see-through panels look.',
      icon: Layers,
      summary: (s) => ({ FULL: 'Full', LITE: 'Lite', OFF: 'Off' })[s.appearance.glass],
      branches: [
        {
          id: 'glass',
          title: 'Glass effect',
          widget: 'glass-sample',
          leaves: [
            leaf<string>({
              id: 'appearance-glass',
              path: 'appearance.glass',
              title: 'Glass effect',
              description: 'Real glass, frosted, or solid panels.',
              help: 'Full bends the background like a thick glass lens, on navigation and on sheets once they open. Lite only blurs it. Off uses solid panels.',
              synonyms: ['glass', 'blur', 'transparency', 'effect', 'performance'],
              control: {
                type: 'segmented',
                options: [
                  { value: 'FULL', label: 'Full' },
                  { value: 'LITE', label: 'Lite' },
                  { value: 'OFF', label: 'Off' },
                ],
              },
              preview: true,
              fruit: (v) => GLASS_WORDS[v] ?? v,
              summary: (v) => ({ FULL: 'Full', LITE: 'Lite', OFF: 'Off' })[v] ?? v,
            }),
          ],
        },
      ],
    },
    {
      id: 'time',
      title: 'Time and language',
      description: 'Which clock kick-off times use.',
      icon: Globe,
      summary: (s) => timeZoneCity(s.appearance.timeZone),
      branches: [
        {
          id: 'time',
          title: 'Time zone',
          leaves: [
            leaf<string>({
              id: 'appearance-timeZone',
              path: 'appearance.timeZone',
              title: 'Time zone',
              description: 'The clock used for kick-off times.',
              help: 'Every time in the app uses this clock. The app is in English.',
              synonyms: ['time', 'clock', 'timezone', 'zone', 'city', 'language', 'stockholm'],
              control: { type: 'timezone' },
              preview: true,
              fruit: (v) => {
                const now = timeIn(v);
                return `Times show in ${timeZoneCity(v)} time${now ? `. It is ${now} there now` : ''}.`;
              },
              summary: (v) => timeZoneCity(v),
            }),
          ],
        },
      ],
    },
    {
      id: 'text',
      title: 'Text size',
      description: 'Make all words bigger.',
      icon: Type,
      summary: (s) => `${s.appearance.textScale}%`,
      branches: [
        {
          id: 'text',
          title: 'Text size',
          leaves: [
            leaf<number>({
              id: 'appearance-textScale',
              path: 'appearance.textScale',
              title: 'Text size',
              description: 'Normal, bigger or biggest.',
              help: 'Every word and button grows with it. Good for small screens or tired eyes.',
              synonyms: ['font', 'text', 'size', 'zoom', 'bigger', 'readability'],
              control: {
                type: 'segmented',
                options: [
                  { value: 100, label: 'Normal' },
                  { value: 115, label: 'Bigger' },
                  { value: 130, label: 'Biggest' },
                ],
              },
              preview: true,
              fruit: (v) => (v === 100 ? 'Text is at normal size (100%).' : `Text is ${v}% of normal size.`),
              summary: (v) => `${v}%`,
            }),
          ],
        },
      ],
    },
    {
      id: 'motion',
      title: 'Motion',
      description: 'Choose how much the screen moves.',
      icon: Clock,
      summary: (s) => ({ SYSTEM: 'Like my device', REDUCED: 'Reduced', FULL: 'Full' })[s.appearance.motion],
      branches: [
        {
          id: 'motion',
          title: 'Motion',
          leaves: [
            leaf<string>({
              id: 'appearance-motion',
              path: 'appearance.motion',
              title: 'Motion',
              description: 'Follow my device, reduce, or full.',
              help: '"Like my device" uses the setting on your phone or computer. "Reduced" fades instead of movement: nothing slides or draws itself in.',
              synonyms: ['animation', 'motion', 'movement', 'reduce motion', 'accessibility'],
              control: {
                type: 'segmented',
                options: [
                  { value: 'SYSTEM', label: 'Like my device' },
                  { value: 'REDUCED', label: 'Reduced' },
                  { value: 'FULL', label: 'Full' },
                ],
              },
              preview: true,
              fruit: (v) => MOTION_WORDS[v] ?? v,
              summary: (v) => ({ SYSTEM: 'Like my device', REDUCED: 'Reduced', FULL: 'Full' })[v] ?? v,
            }),
          ],
        },
      ],
    },
    {
      id: 'sounds',
      title: 'Sounds',
      description: 'Choose if buttons make a sound.',
      icon: Volume2,
      summary: () => (soundsOn() ? 'On' : 'Off'),
      branches: [
        {
          id: 'sounds',
          title: 'Click sounds',
          leaves: [],
          widget: 'sounds',
          deviceSetting: {
            id: 'appearance-sounds',
            title: 'Click sounds',
            description: 'A soft tap when you press something, a short buzz when it does not work.',
            synonyms: ['sound', 'mute', 'silent', 'volume', 'audio', 'noise', 'quiet'],
          },
        },
      ],
    },
  ],
};
