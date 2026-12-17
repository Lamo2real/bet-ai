import type { ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import type { ButtonSize } from './Button';

export interface LinkButtonProps extends LinkProps {
  /** accept and decline are actions, never links, so they are not offered here. */
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: ButtonSize;
  icon?: ReactNode;
  block?: boolean;
}

/** Navigation styled with the Button markup, so a change to Button (icon slot, label) reaches links too. */
export function LinkButton({ variant = 'secondary', size = 'md', icon, block, className, children, ...rest }: LinkButtonProps) {
  return (
    <Link className={['btn', `btn--${variant}`, `btn--${size}`, block ? 'btn--block' : '', className ?? ''].join(' ')} {...rest}>
      {icon ? <span className="btn__icon">{icon}</span> : null}
      <span className="btn__label">{children}</span>
    </Link>
  );
}
