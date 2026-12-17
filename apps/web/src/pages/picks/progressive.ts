import { startTransition, useEffect, useState } from 'react';
import { useNavigationType } from 'react-router-dom';

/**
 * Picks drawn in the first frame when the tab opens. A pick card is the heaviest thing in the app
 * (glass, meters, odds, the decision bar), and 19 of them took about 300 ms of script on a phone-speed
 * CPU before anything was painted. The first few fill the screen; the rest follow in the next frame as
 * a transition, which React can pause for a tap.
 */
export const FIRST_PAINT_PICKS = 4;

/**
 * How many list items to draw: {@link FIRST_PAINT_PICKS} on the first frame, then all of them.
 * Back and Forward (a POP navigation) draw everything at once, so the browser can put the scroll
 * position back where it was.
 */
export function useProgressiveCount(total: number): number {
  const navType = useNavigationType();
  const [full, setFull] = useState(navType === 'POP');
  useEffect(() => {
    if (full) return;
    const id = requestAnimationFrame(() => startTransition(() => setFull(true)));
    return () => cancelAnimationFrame(id);
  }, [full]);
  return full ? total : Math.min(total, FIRST_PAINT_PICKS);
}
