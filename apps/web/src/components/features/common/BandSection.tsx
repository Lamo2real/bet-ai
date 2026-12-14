import type { ReactNode } from 'react';
import './features.css';

export interface BandSectionProps {
  /** Used for the heading id (`${id}-title`) and as the section id (for #links). */
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * A titled block with a .section-head: the title starts on the card's inner padding edge, 12 px above
 * its card. On the calm default backdrop the head sits on the backdrop; on a busy one it gets the
 * full-width .plate-band (never a shrink-wrapped pill).
 */
export function BandSection({ id, title, description, children, className }: BandSectionProps) {
  return (
    <section className={['band-section', className ?? ''].join(' ')} aria-labelledby={`${id}-title`} id={id}>
      <div className="section-head plate-band">
        <h2 className="section-head__title" id={`${id}-title`}>
          {title}
        </h2>
        {description ? <p className="section-head__desc">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
