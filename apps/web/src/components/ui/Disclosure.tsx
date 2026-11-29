import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export interface DisclosureProps {
  /** Button text, e.g. "Show the evidence". */
  summary: ReactNode;
  /** Optional short text beside the summary, e.g. "4 facts". */
  meta?: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

/** Expander: keeps screens simple while details stay one click away. */
export function Disclosure({ summary, meta, children, defaultOpen = false, open, onOpenChange, className }: DisclosureProps) {
  const [inner, setInner] = useState(defaultOpen);
  const isOpen = open ?? inner;
  const id = useId();
  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setInner(next);
    onOpenChange?.(next);
  };
  return (
    <div className={['disclosure', isOpen ? 'is-open' : '', className ?? ''].join(' ')}>
      <button type="button" className="disclosure__trigger" aria-expanded={isOpen} aria-controls={id} onClick={toggle}>
        <span className="disclosure__summary">{summary}</span>
        {meta ? <span className="disclosure__meta">{meta}</span> : null}
        <ChevronDown className="disclosure__chevron" aria-hidden="true" />
      </button>
      <div id={id} className="disclosure__panel" hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
}
