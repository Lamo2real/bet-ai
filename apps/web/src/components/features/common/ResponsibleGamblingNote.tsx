import { Link } from 'react-router-dom';
import { AGE_NOTE, LOSS_LIMIT_ADVICE, SUPPORT_CONTACTS, SUPPORT_INTRO } from '../../../lib/responsibleGambling';
import './features.css';

export interface ResponsibleGamblingNoteProps {
  /**
   * `sheet`: inside the ACCEPT BET sheet (confirm step and the loss limit block).
   * `footer`: at the bottom of a page, with a link to Help.
   */
  variant?: 'sheet' | 'footer';
  className?: string;
}

/**
 * Safer gambling note: 18+, set a loss limit first, and free support contacts.
 * The words and numbers live in lib/responsibleGambling.ts.
 */
export function ResponsibleGamblingNote({ variant = 'sheet', className }: ResponsibleGamblingNoteProps) {
  const Tag = variant === 'footer' ? 'footer' : 'aside';
  return (
    <Tag className={['rg-note', `rg-note--${variant}`, className ?? ''].join(' ')} aria-label="Safer gambling">
      <p className="rg-note__lead">
        <strong className="rg-note__age">{AGE_NOTE}</strong> {LOSS_LIMIT_ADVICE}
      </p>
      <p className="rg-note__support">
        {SUPPORT_INTRO}{' '}
        {SUPPORT_CONTACTS.map((c, i) => (
          <span key={c.region} className="rg-note__contact">
            {c.region}:{' '}
            <a href={`tel:${c.tel}`} className="rg-note__link">
              {c.label}
            </a>
            {i < SUPPORT_CONTACTS.length - 1 ? '. ' : '.'}
          </span>
        ))}
      </p>
      {variant === 'footer' ? (
        <p className="rg-note__more">
          Nothing in this app is financial advice, and no bet is ever sure to win.{' '}
          <Link to="/help#edge" className="rg-note__link">
            How betting edge works
          </Link>
        </p>
      ) : null}
    </Tag>
  );
}
