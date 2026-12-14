import { LoaderCircle } from 'lucide-react';
import { useMotionPreference } from '../../lib/motion/preference';

export interface SpinnerProps {
  /** Spoken and, under reduced motion, visible word. Default "Working". */
  label?: string;
  className?: string;
}

/**
 * The one loading loop besides the skeleton band. Under reduced motion it does not rotate: it shows a
 * static three-dot glyph and the word, so "busy" is never carried by movement alone.
 */
export function Spinner({ label = 'Working', className }: SpinnerProps) {
  const motion = useMotionPreference();
  if (motion === 'reduced') {
    return (
      <span className={['spinner', 'spinner--static', className ?? ''].join(' ')} role="status">
        <span className="spinner__dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        <span className="spinner__word">{label}</span>
      </span>
    );
  }
  return (
    <span className={['spinner', className ?? ''].join(' ')} role="status">
      <LoaderCircle className="spinner__ring" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
