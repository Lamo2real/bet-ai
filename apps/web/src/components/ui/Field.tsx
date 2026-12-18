import { useId, type ReactNode } from 'react';
import { CircleExclamationPoint } from 'lucide-react';

export interface FieldControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

export interface FieldProps {
  label: ReactNode;
  /** Help text under the label. */
  hint?: ReactNode;
  /** Error text. Replaces nothing: shown in addition to the hint, with an icon. */
  error?: ReactNode;
  /** Extra element next to the label (usually an InfoTip). */
  labelExtra?: ReactNode;
  /** "Fruit": what this setting means in practice, e.g. "The biggest single bet is EUR 10". */
  result?: ReactNode;
  children: (props: FieldControlProps) => ReactNode;
  className?: string;
  /**
   * Announce the error as soon as it appears (role="alert"), for forms where focus may not move to the
   * field, such as the sign-in screens. Off by default, so settings forms stay quiet while typing.
   */
  liveError?: boolean;
}

/** Label + control + hint + error, wired together for screen readers. */
export function Field({ label, hint, error, labelExtra, result, children, className, liveError = false }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const resultId = result ? `${id}-result` : undefined;
  const describedBy = [hintId, errorId, resultId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={['field', error ? 'field--error' : '', className ?? ''].join(' ')}>
      <div className="field__label-row">
        <label htmlFor={id} className="field__label">
          {label}
        </label>
        {labelExtra}
      </div>
      {hint ? (
        <p id={hintId} className="field__hint">
          {hint}
        </p>
      ) : null}
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {error ? (
        <p id={errorId} className="field__error" role={liveError ? 'alert' : undefined}>
          <CircleExclamationPoint aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}
      {result ? (
        <p id={resultId} className="field__result" aria-live="polite">
          {result}
        </p>
      ) : null}
    </div>
  );
}
