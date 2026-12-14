import { useId, useRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { SlidingIndicator } from './SlidingIndicator';

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label. */
  label: ReactNode;
  /** Words shown inside the track. Defaults to On / Off. */
  onText?: string;
  offText?: string;
  disabled?: boolean;
  id?: string;
  describedBy?: string;
  className?: string;
}

/** On/off control. The state is written as a word, not only shown by colour or position. */
export function Switch({ checked, onChange, label, onText = 'On', offText = 'Off', disabled, id, describedBy, className }: SwitchProps) {
  const autoId = useId();
  const labelId = `${id ?? autoId}-label`;
  return (
    <div className={['switch-row', className ?? ''].join(' ')}>
      <span id={labelId} className="switch-row__label">
        {label}
      </span>
      <button
        id={id ?? autoId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        disabled={disabled}
        className={['switch', checked ? 'is-on' : ''].join(' ')}
        onClick={() => onChange(!checked)}
      >
        <span className="switch__thumb" aria-hidden="true" />
        <span className="switch__text" aria-hidden="true">
          {checked ? onText : offText}
        </span>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Slider
// ---------------------------------------------------------------------------

export interface SliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** How the value reads, e.g. v => `${v}%`. Used for the visible output and aria-valuetext. */
  format?: (value: number) => string;
}

export function Slider({ value, onChange, min, max, step = 1, format, className, ...rest }: SliderProps) {
  const pct = max === min ? 0 : ((value - min) / (max - min)) * 100;
  const text = format ? format(value) : String(value);
  return (
    <div className={['slider', className ?? ''].join(' ')}>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
        style={{ ['--slider-fill' as string]: `${pct}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        {...rest}
      />
      <output className="slider__value tabular" aria-hidden="true">
        {text}
      </output>
    </div>
  );
}

// ---------------------------------------------------------------------------
// MoneyInput
// ---------------------------------------------------------------------------

export interface MoneyInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> {
  /** Decimal string, e.g. "10.00". */
  value: string;
  onChange: (value: string) => void;
  currency: string;
  /** Max decimals allowed while typing. */
  decimals?: number;
}

const MONEY_TYPING = (dp: number) => new RegExp(`^\\d*(\\.\\d{0,${dp}})?$`);

/**
 * Money as text, never as a float. Accepts "10", "10.5", "10.50"; a comma is
 * turned into a dot. Invalid keystrokes are ignored.
 */
export function MoneyInput({ value, onChange, currency, decimals = 2, className, ...rest }: MoneyInputProps) {
  const pattern = MONEY_TYPING(decimals);
  return (
    <div className={['money-input', className ?? ''].join(' ')}>
      <span className="money-input__currency" aria-hidden="true">
        {currency}
      </span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => {
          const next = e.target.value.replace(',', '.').replace(/\s/g, '');
          if (pattern.test(next)) onChange(next);
        }}
        {...rest}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Select
// ---------------------------------------------------------------------------

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
}

/** Native select (best on phones), styled to match. */
export function Select({ options, value, onChange, className, ...rest }: SelectProps) {
  return (
    <div className={['select', className ?? ''].join(' ')}>
      <select value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="select__chevron" aria-hidden="true" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// SearchInput
// ---------------------------------------------------------------------------

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> {
  value: string;
  onChange: (value: string) => void;
  /** Visible or screen-reader label, e.g. "Search settings". */
  label: string;
}

export function SearchInput({ value, onChange, label, placeholder, className, ...rest }: SearchInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className={['search', className ?? ''].join(' ')} role="search">
      <Search className="search__icon" aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
        {...rest}
      />
      {value ? (
        <button
          type="button"
          className="search__clear"
          aria-label="Clear search"
          onClick={() => {
            onChange('');
            ref.current?.focus();
          }}
        >
          <X aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SegmentedControl
// ---------------------------------------------------------------------------

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

export interface SegmentedControlProps<T extends string> {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Hide the group label visually (it stays for screen readers). */
  hideLabel?: boolean;
  className?: string;
}

/**
 * A row of mutually exclusive choices. Native radios underneath: arrow keys work. One indicator
 * glides to the chosen option (SlidingIndicator); without it the option's own fill shows.
 */
export function SegmentedControl<T extends string>({ label, options, value, onChange, hideLabel, className }: SegmentedControlProps<T>) {
  const name = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  return (
    <fieldset className={['segmented', className ?? ''].join(' ')}>
      <legend className={hideLabel ? 'visually-hidden' : 'segmented__legend'}>{label}</legend>
      <div className="segmented__track" ref={trackRef}>
        <SlidingIndicator containerRef={trackRef} selector=".segmented__option.is-selected" selectedKey={value} className="segmented__indicator" />
        {options.map((o) => (
          <label key={o.value} className={['segmented__option', o.value === value ? 'is-selected' : ''].join(' ')}>
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
              className="visually-hidden"
            />
            {o.icon ? <span aria-hidden="true">{o.icon}</span> : null}
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
