import type { ReactNode } from 'react';
import { CircleExclamationPoint, Inbox, RotateCcw } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Button } from './Button';

export interface EmptyStateProps {
  title: string;
  /** What this place is for and what will show up here. */
  description?: ReactNode;
  icon?: ReactNode;
  /** A next step: a Button or link. */
  action?: ReactNode;
  /** Render without the glass panel (when already inside one). */
  bare?: boolean;
  className?: string;
}

export function EmptyState({ title, description, icon, action, bare = false, className }: EmptyStateProps) {
  const body = (
    <>
      <span className="state__icon" aria-hidden="true">
        {icon ?? <Inbox />}
      </span>
      <h2 className="state__title">{title}</h2>
      {description ? <div className="state__desc">{description}</div> : null}
      {action ? <div className="state__action">{action}</div> : null}
    </>
  );
  if (bare) return <div className={['state', className ?? ''].join(' ')}>{body}</div>;
  return (
    <LiquidGlass variant="panel" className={['state', className ?? ''].join(' ')}>
      {body}
    </LiquidGlass>
  );
}

export interface ErrorStateProps {
  title?: string;
  /** Plain message, usually from ApiClientError. */
  message: string;
  onRetry?: () => void;
  /** Word on the retry button. Default "Try again". */
  retryLabel?: string;
  retrying?: boolean;
  bare?: boolean;
  className?: string;
}

export function ErrorState({
  title = "This didn't load",
  message,
  onRetry,
  retryLabel = 'Try again',
  retrying = false,
  bare = false,
  className,
}: ErrorStateProps) {
  const body = (
    <>
      <span className="state__icon state__icon--error" aria-hidden="true">
        <CircleExclamationPoint />
      </span>
      <h2 className="state__title">{title}</h2>
      <p className="state__desc">{message}</p>
      {onRetry ? (
        <div className="state__action">
          <Button variant="secondary" icon={<RotateCcw aria-hidden="true" />} onClick={onRetry} loading={retrying} loadingLabel="Trying again">
            {retryLabel}
          </Button>
        </div>
      ) : null}
    </>
  );
  if (bare)
    return (
      <div className={['state', className ?? ''].join(' ')} role="alert">
        {body}
      </div>
    );
  return (
    <LiquidGlass variant="panel" className={['state', className ?? ''].join(' ')} role="alert">
      {body}
    </LiquidGlass>
  );
}
