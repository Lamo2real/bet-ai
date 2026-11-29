export interface BadgeProps {
  count: number;
  /** Spoken label, e.g. "picks waiting". Read as "3 picks waiting". */
  label: string;
  max?: number;
  className?: string;
}

/** Small count bubble. Hidden when zero. The number is always paired with a spoken label. */
export function Badge({ count, label, max = 99, className }: BadgeProps) {
  if (count <= 0) return null;
  const shown = count > max ? `${max}+` : String(count);
  return (
    <span className={['badge', className ?? ''].join(' ')}>
      <span aria-hidden="true">{shown}</span>
      <span className="visually-hidden">{`${count} ${label}`}</span>
    </span>
  );
}
