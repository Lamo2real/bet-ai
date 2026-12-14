/**
 * The four orchard fruits, drawn to match lucide's 24 px grid, 1.5 px round
 * stroke. Always shown next to the orchard number and name, never alone.
 * The orchard colour lives only on these strokes (at reduced saturation, see
 * .st-fruit-glyph); the tiles around them are neutral.
 */
import type { SVGProps } from 'react';

export type Fruit = 'apple' | 'pear' | 'orange' | 'lemon';

const base: SVGProps<SVGSVGElement> = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
};

function Apple(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base} {...props}>
      <path d="M12 7.5c-1.6-1.3-4.6-1.6-6.3.3-2 2.3-1.5 6.7.8 9.8 1.4 1.9 2.9 3 4.2 2.6.5-.2.9-.4 1.3-.4s.8.2 1.3.4c1.3.4 2.8-.7 4.2-2.6 2.3-3.1 2.8-7.5.8-9.8-1.7-1.9-4.7-1.6-6.3-.3Z" />
      <path d="M12 7.5c0-2 .6-3.7 2-4.8" />
      <path d="M12.6 5.2c1.4-.9 3-1 4.1-.4-.6 1.3-2.2 2.1-3.9 1.9" />
    </svg>
  );
}

function Pear(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base} {...props}>
      <path d="M12 6.5c-1.9 0-3 1.4-3.2 3.3-.2 1.5-.9 2.4-1.8 3.5-1 1.2-1.6 2.5-1.6 3.8 0 2.9 2.9 4.4 6.6 4.4s6.6-1.5 6.6-4.4c0-1.3-.6-2.6-1.6-3.8-.9-1.1-1.6-2-1.8-3.5C15 7.9 13.9 6.5 12 6.5Z" />
      <path d="M12 6.5V3" />
      <path d="M12.4 4.4c1-.9 2.4-1.2 3.6-.8-.5 1.2-1.8 1.9-3.2 1.8" />
    </svg>
  );
}

function Orange(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base} {...props}>
      <circle cx="12" cy="13" r="7.5" />
      <path d="M12 5.5c0-1 .4-1.9 1.1-2.5" />
      <path d="M12.4 5.3c1.1-1.1 2.8-1.5 4.2-1-.5 1.4-2 2.3-3.6 2.2" />
      <path d="M8.2 12.2a4.2 4.2 0 0 1 2.6-2.9" />
    </svg>
  );
}

function Lemon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base} {...props}>
      <path d="M4.2 13.9c-.9-.8-.9-2 0-2.8C5.6 7.4 8.6 5 12 5s6.4 2.4 7.8 6.1c.9.8.9 2 0 2.8C18.4 17.6 15.4 20 12 20s-6.4-2.4-7.8-6.1Z" />
      <path d="M2.8 12.5h1.4M19.8 12.5h1.4" />
      <path d="M12 5c.3-1 1.1-1.8 2.2-2" />
    </svg>
  );
}

const MAP = { apple: Apple, pear: Pear, orange: Orange, lemon: Lemon } as const;

export function FruitIcon({ fruit, className, ...props }: { fruit: Fruit } & SVGProps<SVGSVGElement>) {
  const Icon = MAP[fruit];
  return <Icon className={['st-fruit-glyph', className ?? ''].join(' ').trim()} {...props} />;
}
