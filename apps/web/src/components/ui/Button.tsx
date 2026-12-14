import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Check, LoaderCircle, X } from 'lucide-react';

export type ButtonVariant = 'accept' | 'decline' | 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, blocks clicks and announces the busy state. */
  loading?: boolean;
  /** Text shown while loading, e.g. "Placing paper bet". Defaults to the children. */
  loadingLabel?: ReactNode;
  /** Icon before the label. accept and decline have their own by default; pass null to remove. */
  icon?: ReactNode | null;
  /** Stretch to the container width. */
  block?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

const DEFAULT_ICONS: Partial<Record<ButtonVariant, ReactNode>> = {
  accept: <Check aria-hidden="true" strokeWidth={2.75} />,
  decline: <X aria-hidden="true" strokeWidth={2.75} />,
};

/**
 * Buttons always carry a word. accept and decline are the two decision
 * actions: big, different in shape and fill (not only colour), each with an icon.
 * Press: small buttons sink 1 px and scale to 0.98. accept and decline never move or scale on press:
 * only their colour steps and a 1 px inset shadow appears.
 */
export function Button({
  variant = 'secondary',
  size,
  loading = false,
  loadingLabel,
  icon,
  block = false,
  disabled,
  className,
  children,
  type = 'button',
  onClick,
  ref,
  ...rest
}: ButtonProps) {
  const resolvedSize: ButtonSize = size ?? (variant === 'accept' || variant === 'decline' ? 'lg' : 'md');
  const iconNode = icon === null ? null : (icon ?? DEFAULT_ICONS[variant] ?? null);
  const isDisabled = disabled || loading;

  return (
    <button
      ref={ref}
      type={type}
      className={['btn', `btn--${variant}`, `btn--${resolvedSize}`, block ? 'btn--block' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      disabled={disabled}
      aria-disabled={isDisabled || undefined}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="btn__spinner" aria-hidden="true" />
      ) : iconNode ? (
        <span className="btn__icon">{iconNode}</span>
      ) : null}
      <span className="btn__label">{loading && loadingLabel ? loadingLabel : children}</span>
    </button>
  );
}
