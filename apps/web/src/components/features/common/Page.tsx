import type { ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { Skeleton } from '../../ui/Skeleton';
import { ErrorState } from '../../ui/States';
import { errorMessage } from '../../../api/client';
import { SlowNote } from './QueryState';
import './features.css';

/** Vertical stack for a page. Pages do not render their own h1: the top bar does. */
export function PageStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={['f-page', className ?? ''].join(' ')}>{children}</div>;
}

export interface SectionProps {
  title: string;
  /** One short line under the title. */
  description?: ReactNode;
  /** Link or button at the right of the title. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}

/**
 * A titled block of a page. The title starts on the card's inner padding edge, 12 above its card, and
 * the action sits on the same last baseline. On a busy backdrop the head gets one full-width plate band
 * (never a shrink-wrapped pill); on the calm default it sits straight on the backdrop.
 */
export function Section({ title, description, action, children, className, id }: SectionProps) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section className={['f-section', className ?? ''].join(' ')} aria-labelledby={headingId} id={id}>
      <div className="f-section__head plate-band">
        <div className="f-section__titles">
          <h2 className="f-section__title" id={headingId}>
            {title}
          </h2>
          {description ? <p className="f-section__desc">{description}</p> : null}
        </div>
        {action ? <div className="f-section__action">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A router link that looks like a Button. */
export function LinkButton({
  variant = 'secondary',
  size = 'md',
  icon,
  block,
  className,
  children,
  ...rest
}: LinkProps & { variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md' | 'lg'; icon?: ReactNode; block?: boolean }) {
  return (
    <Link className={['btn', `btn--${variant}`, `btn--${size}`, block ? 'btn--block' : '', className ?? ''].join(' ')} {...rest}>
      {icon ? <span className="btn__icon">{icon}</span> : null}
      <span className="btn__label">{children}</span>
    </Link>
  );
}

/** Small "See all" style text link with a chevron. */
export function MoreLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="f-more-link">
      <span>{children}</span>
      <ChevronRight aria-hidden="true" />
    </Link>
  );
}

/**
 * Placeholder cards while a list loads. It is only on screen while something is pending, so it carries
 * the page's loading live region: the label at first, then after about 4 s the "server is waking up"
 * line (SlowNote). Pass `slowNote={false}` when the page already shows that line elsewhere.
 */
export function LoadingCards({
  count = 3,
  height = '9rem',
  label,
  slowNote = true,
}: {
  count?: number;
  height?: string;
  label: string;
  slowNote?: boolean;
}) {
  return (
    <div className="f-loading" aria-busy="true">
      {slowNote ? <SlowNote pending label={label} /> : <span className="visually-hidden" role="status">{label}</span>}
      {Array.from({ length: count }, (_, i) => (
        <LiquidGlass key={i} variant="card" className="f-loading__card" aria-hidden="true">
          <Skeleton width="40%" height="0.9rem" />
          <Skeleton width="75%" height="1.4rem" />
          <Skeleton width="100%" height={height} radius="12px" />
        </LiquidGlass>
      ))}
    </div>
  );
}

/** Error panel from a react-query error, with Try again. */
export function QueryError({
  error,
  onRetry,
  retrying,
  title,
}: {
  error: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  title?: string;
}) {
  return <ErrorState title={title} message={errorMessage(error)} onRetry={onRetry} retrying={retrying} />;
}

/** A label/value pair inside a definition list. */
export function Fact({ label, children, extra }: { label: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className="f-fact">
      <dt className="f-fact__label">
        {label}
        {extra}
      </dt>
      <dd className="f-fact__value">{children}</dd>
    </div>
  );
}

/** A plain notice line (paper mode, demo data, stop betting). Icon + words, never colour alone. */
export function Notice({
  icon,
  title,
  children,
  tone = 'info',
  action,
}: {
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  /** neutral: a fact about the app (paper mode, demo data), not a status. Graphite tile, no colour. */
  tone?: 'neutral' | 'info' | 'warning' | 'danger';
  action?: ReactNode;
}) {
  return (
    <div className={['f-notice', `f-notice--${tone}`].join(' ')} role={tone === 'danger' ? 'alert' : undefined}>
      <span className="f-notice__icon" aria-hidden="true">
        {icon}
      </span>
      <div className="f-notice__body">
        <p className="f-notice__title">{title}</p>
        {children ? <div className="f-notice__text">{children}</div> : null}
      </div>
      {action ? <div className="f-notice__action">{action}</div> : null}
    </div>
  );
}
