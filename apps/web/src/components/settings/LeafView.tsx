import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Check, CircleCheck, CircleX, LoaderCircle, Lock, OctagonX, ShieldCheck } from 'lucide-react';
import { aiModelGroups } from '../../lib/aiModels';
import { useMeta } from '../../api/meta';
import { useAiUsage } from '../../api/ai';
import { StatusChip } from '../ui/StatusChip';
import type { Settings } from '../../api/types';
import { InfoTip } from '../ui/InfoTip';
import { MoneyInput, Select, SegmentedControl, Slider, Switch } from '../ui/Inputs';
import { MARKET_NAME } from '../features/common/labels';
import { AutoDimNote } from './AutoDimNote';
import { BackgroundPicker } from './BackgroundPicker';
import { useEditor } from './editor';
import { FruitIcon } from './FruitIcon';
import { getAt } from './paths';
import { fractionToSlider, sliderToFraction, type Leaf, type Orchard } from './tree';
import { TimeZonePicker } from './TimeZonePicker';
import { useDraft } from './useDraft';

export interface ControlProps<V> {
  leaf: Leaf;
  value: V;
  settings: Settings;
  labelId: string;
  describedBy: string;
  disabled: boolean;
  onError: (message: string | null) => void;
}

/** One setting: title, help, the control, inline error, save status and its fruit. */
export function LeafView({
  leaf,
  orchard,
  highlighted,
  titleHidden = false,
}: {
  leaf: Leaf;
  orchard: Orchard;
  highlighted?: boolean;
  /** The branch heading above already shows this name: keep the title for screen readers only. */
  titleHidden?: boolean;
}) {
  const editor = useEditor();
  const { settings, ctx } = editor;
  const base = useId();
  const labelId = `${base}-label`;
  const helpId = `${base}-help`;
  const fruitId = `${base}-fruit`;
  const errorId = `${base}-error`;
  const value = getAt(settings, leaf.path);
  const lockReason = leaf.disabledReason?.(settings, ctx) ?? null;
  const disabled = editor.readOnly || lockReason !== null;
  const status = editor.status(leaf.id);
  const inlineSwitch = leaf.control.type === 'switch';

  // Validation is computed from the control's draft, reported up via onError.
  const errorSlot = useErrorSlot();

  const helpText = lockReason ?? leaf.help;
  const showFruit = !leaf.quietFruit;
  const describedBy = [helpText ? helpId : '', errorSlot.message ? errorId : '', showFruit ? fruitId : ''].filter(Boolean).join(' ');
  const props: ControlProps<unknown> = {
    leaf,
    value,
    settings,
    labelId,
    describedBy,
    disabled,
    onError: errorSlot.set,
  };

  return (
    <div
      id={`leaf-${leaf.id}`}
      className={['st-leaf', `st-leaf--${leaf.control.type}`, highlighted ? 'is-highlighted' : '', lockReason ? 'is-locked' : '']
        .filter(Boolean)
        .join(' ')}
      data-leaf={leaf.id}
    >
      <div className="st-leaf__head">
        <div className="st-leaf__title-row">
          <h4 id={labelId} className={leaf.control.type === 'stop' || titleHidden ? 'visually-hidden' : 'st-leaf__title'}>
            {leaf.title}
          </h4>
          {leaf.glossary ? <InfoTip term={leaf.glossary} /> : null}
          <SaveStatus status={status} />
        </div>
        {inlineSwitch ? <SwitchControl {...(props as ControlProps<boolean>)} /> : null}
      </div>
      {helpText ? (
        <p id={helpId} className="st-leaf__help">
          {helpText}
        </p>
      ) : null}
      {!inlineSwitch ? (
        <div className="st-leaf__control">
          <Control {...props} key={editor.revision(leaf.id)} />
          {leaf.id === 'appearance-backgroundDim' ? <AutoDimNote /> : null}
        </div>
      ) : null}
      {errorSlot.message ? (
        <p id={errorId} className="st-leaf__error" role="alert">
          <CircleX aria-hidden="true" />
          <span>{errorSlot.message}</span>
        </p>
      ) : null}
      {status?.state === 'error' ? (
        <p className="st-leaf__error" role="alert">
          <CircleX aria-hidden="true" />
          <span>Not saved: {status.message}</span>
        </p>
      ) : null}
      {showFruit ? (
        <p id={fruitId} className="st-fruit" style={{ ['--orchard' as string]: orchard.accent }} aria-live="polite">
          <FruitIcon fruit={orchard.fruit} className="st-fruit__icon" />
          <span>{value === undefined ? 'Not loaded yet.' : leaf.fruit(value, settings)}</span>
        </p>
      ) : null}
    </div>
  );
}

// Tiny per-leaf error store so the control can report its draft's problem.
function useErrorSlot() {
  const [message, setMessage] = useState<string | null>(null);
  const set = useCallback((m: string | null) => setMessage((cur) => (cur === m ? cur : m)), []);
  return { message, set };
}

/** Saving and Saved next to the title. A failure is said once, in the alert under the control. */
function SaveStatus({ status }: { status: ReturnType<ReturnType<typeof useEditor>['status']> }) {
  if (!status || status.state === 'error') return null;
  if (status.state === 'saving')
    return (
      <span className="st-status st-status--saving" role="status">
        <LoaderCircle aria-hidden="true" />
        Saving
      </span>
    );
  return (
    <span className="st-status st-status--saved" role="status">
      <CircleCheck aria-hidden="true" />
      Saved
    </span>
  );
}

function Control(props: ControlProps<unknown>) {
  switch (props.leaf.control.type) {
    case 'segmented':
      return <SegmentedLeaf {...props} />;
    case 'mode':
      return <ModeControl {...(props as ControlProps<string>)} />;
    case 'slider':
      return <SliderLeaf {...props} />;
    case 'money':
      return <MoneyLeaf {...(props as ControlProps<string>)} />;
    case 'number':
      return <NumberLeaf {...(props as ControlProps<number>)} />;
    case 'decimal':
      return <DecimalLeaf {...(props as ControlProps<string | null>)} />;
    case 'select':
      return <SelectLeaf {...(props as ControlProps<string>)} />;
    case 'chips':
      return <ChipsLeaf {...(props as ControlProps<string[]>)} />;
    case 'timezone':
      return <TimeZoneLeaf {...(props as ControlProps<string>)} />;
    case 'image':
      return <BackgroundPicker {...(props as ControlProps<string>)} />;
    case 'stop':
      return <StopControl {...(props as ControlProps<boolean>)} />;
    case 'ai-model':
      return <AiModelControl {...(props as ControlProps<string | null>)} />;
    case 'text':
      return <TextLeaf {...(props as ControlProps<string | null>)} />;
    case 'switch':
      return <SwitchControl {...(props as ControlProps<boolean>)} />;
    default:
      return null;
  }
}

function SwitchControl({ leaf, value, disabled, describedBy }: ControlProps<boolean>) {
  const { request } = useEditor();
  const c = leaf.control.type === 'switch' ? leaf.control : undefined;
  return (
    <Switch
      className="st-switch"
      checked={Boolean(value)}
      onChange={(v) => request(leaf, v)}
      label={<span className="visually-hidden">{leaf.title}</span>}
      onText={c?.onText}
      offText={c?.offText}
      disabled={disabled}
      describedBy={describedBy}
    />
  );
}

function SegmentedLeaf({ leaf, value, disabled }: ControlProps<unknown>) {
  const { request, preview } = useEditor();
  if (leaf.control.type !== 'segmented') return null;
  const options = leaf.control.options;
  return (
    <fieldset disabled={disabled} className="st-fieldset">
      <SegmentedControl
        label={leaf.title}
        hideLabel
        value={String(value)}
        options={options.map((o) => ({ value: String(o.value), label: o.label }))}
        onChange={(v) => {
          const opt = options.find((o) => String(o.value) === v);
          if (!opt) return;
          if (leaf.preview) preview(leaf, opt.value);
          request(leaf, opt.value);
        }}
      />
    </fieldset>
  );
}

function ModeControl({ leaf, value, disabled, labelId, describedBy }: ControlProps<string>) {
  const { request, ctx } = useEditor();
  const name = useId();
  const liveLocked = !ctx.liveUnlocked && value !== 'LIVE';
  return (
    <div role="radiogroup" aria-labelledby={labelId} aria-describedby={describedBy} className="st-mode">
      <label className={['st-mode__card', value === 'PAPER' ? 'is-selected' : ''].join(' ')}>
        <input
          type="radio"
          className="visually-hidden"
          name={name}
          checked={value === 'PAPER'}
          disabled={disabled}
          onChange={() => request(leaf, 'PAPER')}
        />
        <span className="st-mode__top">
          <ShieldCheck aria-hidden="true" />
          <span className="st-mode__name">Paper</span>
          {value === 'PAPER' ? (
            <span className="st-mode__chosen">
              <Check aria-hidden="true" /> Chosen
            </span>
          ) : null}
        </span>
        <span className="st-mode__text">Practice, no real money. Nothing is sent to a bookmaker.</span>
      </label>
      <label
        className={['st-mode__card', value === 'LIVE' ? 'is-selected' : '', liveLocked ? 'is-locked' : ''].join(' ')}
        aria-describedby={liveLocked ? `${name}-lock` : undefined}
      >
        <input
          type="radio"
          className="visually-hidden"
          name={name}
          checked={value === 'LIVE'}
          disabled={disabled || liveLocked}
          onChange={() => request(leaf, 'LIVE')}
        />
        <span className="st-mode__top">
          {liveLocked ? <Lock aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}
          <span className="st-mode__name">Real money</span>
          {liveLocked ? <span className="st-mode__lock">Locked</span> : null}
          {value === 'LIVE' ? (
            <span className="st-mode__chosen">
              <Check aria-hidden="true" /> Chosen
            </span>
          ) : null}
        </span>
        <span id={`${name}-lock`} className="st-mode__text">
          {liveLocked
            ? 'Real-money betting unlocks after a real bookmaker is connected and tested.'
            : 'Accepted bets are sent to your bookmaker with real money.'}
        </span>
      </label>
    </div>
  );
}

/** Off plus one radio card per model, grouped by provider. The list comes from GET /v1/meta. */
function AiModelControl({ leaf, value, disabled, labelId, describedBy }: ControlProps<string | null>) {
  const { request } = useEditor();
  const meta = useMeta();
  const usage = useAiUsage();
  const name = useId();
  // Whether the administrator has added a key for each provider. Unknown shows nothing.
  const ready = (provider: string) => usage.data?.keys?.find((k) => k.provider === provider)?.ready ?? null;
  const card = (id: string | null, title: string, text: string, extra?: ReactNode) => (
    <label key={id ?? 'off'} className={['st-mode__card', value === id ? 'is-selected' : ''].join(' ')}>
      <input
        type="radio"
        className="visually-hidden"
        name={name}
        value={id ?? ''}
        checked={value === id}
        disabled={disabled}
        onChange={() => request(leaf, id)}
      />
      <span className="st-mode__top">
        <span className="st-mode__name">{title}</span>
        {extra}
        {value === id ? (
          <span className="st-mode__chosen">
            <Check aria-hidden="true" /> Chosen
          </span>
        ) : null}
      </span>
      <span className="st-mode__text">{text}</span>
    </label>
  );
  return (
    <div role="radiogroup" aria-labelledby={labelId} aria-describedby={describedBy} className="st-ai" data-whatsnew="ai-model">
      <div className="st-mode">{card(null, 'Off', 'No AI model is asked. Picks work exactly the same.')}</div>
      {aiModelGroups(meta).map(({ provider, models }) => (
        <div key={provider.key} className="st-ai__group" role="group" aria-label={provider.name}>
          <p className="st-ai__provider">
            {provider.name}
            {ready(provider.key) === true ? <StatusChip tone="positive" label="Ready" size="sm" /> : null}
            {ready(provider.key) === false ? (
              <StatusChip tone="neutral" label="Waiting for a key from your administrator" size="sm" />
            ) : null}
          </p>
          <div className="st-mode">
            {models.map((m) =>
              card(m.id, m.displayName, m.description, m.legacy ? <span className="st-mode__lock">Older</span> : null),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function SliderLeaf({ leaf, value, disabled, labelId, describedBy }: ControlProps<unknown>) {
  const { request, preview } = useEditor();
  const spec = leaf.control.type === 'slider' ? leaf.control : null;
  const toStored = (n: number): unknown => (spec?.store === 'fraction' ? sliderToFraction(n) : n);
  const toSlider = (v: unknown): number => (spec?.store === 'fraction' ? fractionToSlider(String(v)) : Number(v));
  const { draft, change, flush } = useDraft<number>(toSlider(value), (n) => request(leaf, toStored(n)), 450);
  if (!spec) return null;
  return (
    <Slider
      value={draft}
      min={spec.min}
      max={spec.max}
      step={spec.step}
      format={spec.format}
      disabled={disabled}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      onChange={(n) => {
        change(n);
        if (leaf.preview) preview(leaf, toStored(n));
      }}
      onPointerUp={flush}
      onKeyUp={(e) => {
        if (e.key === 'Enter') {
          // Without this, the Enter key also presses the button the confirmation dialog just focused.
          e.preventDefault();
          flush();
        }
      }}
      onBlur={flush}
    />
  );
}

function useValidation(leaf: Leaf, draftValue: unknown, settings: Settings, onError: (m: string | null) => void, extra?: string | null) {
  const message = extra ?? leaf.validate?.(draftValue, settings) ?? null;
  useEffect(() => {
    onError(message);
  }, [message, onError]);
  return message;
}

function MoneyLeaf({ leaf, value, settings, disabled, labelId, describedBy, onError }: ControlProps<string>) {
  const { request } = useEditor();
  const { draft, change, flush } = useDraft<string>(value, (v) => request(leaf, normaliseMoney(v)));
  const error = useValidation(leaf, draft, settings, onError);
  return (
    <MoneyInput
      className={error ? 'is-invalid' : undefined}
      value={draft}
      currency={settings.money.currency}
      onChange={change}
      onBlur={flush}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          // Without this, the Enter key also presses the button the confirmation dialog just focused.
          e.preventDefault();
          flush();
        }
      }}
      disabled={disabled}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      aria-invalid={error ? true : undefined}
    />
  );
}

/** "10" -> "10.00", "10.5" -> "10.50". Leaves junk alone (validation catches it). */
function normaliseMoney(v: string): string {
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(v.trim());
  if (!m) return v.trim();
  return `${m[1]}.${(m[2] ?? '').padEnd(2, '0')}`;
}

function NumberLeaf({ leaf, value, settings, disabled, labelId, describedBy, onError }: ControlProps<number>) {
  const { request } = useEditor();
  const spec = leaf.control.type === 'number' ? leaf.control : null;
  const { draft, change, flush } = useDraft<string>(String(value), (v) => {
    if (v.trim() !== '') request(leaf, Number(v));
  });
  const empty = draft.trim() === '';
  const error = useValidation(leaf, Number(draft), settings, onError, empty ? 'Type a whole number.' : null);
  return (
    <div className={['st-number', error ? 'is-invalid' : ''].join(' ')}>
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={draft}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          const next = e.target.value.replace(/\s/g, '');
          if (/^\d{0,5}$/.test(next)) change(next);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
          // Without this, the Enter key also presses the button the confirmation dialog just focused.
          e.preventDefault();
          flush();
        }
        }}
      />
      {spec?.suffix ? (
        <span className="st-number__suffix" aria-hidden="true">
          {spec.suffix}
        </span>
      ) : null}
    </div>
  );
}

function DecimalLeaf({ leaf, value, settings, disabled, labelId, describedBy, onError }: ControlProps<string | null>) {
  const { request } = useEditor();
  const spec = leaf.control.type === 'decimal' ? leaf.control : null;
  // Optional boxes (for example "no limit") save null when left empty.
  const toValue = (v: string): string | null => (spec?.optional && v.trim() === '' ? null : v.trim());
  const { draft, change, flush } = useDraft<string>(value ?? '', (v) => request(leaf, toValue(v)));
  const error = useValidation(leaf, toValue(draft), settings, onError);
  const pattern = new RegExp(`^\\d{0,4}(\\.\\d{0,${spec?.decimals ?? 2}})?$`);
  return (
    <div className={['st-number', error ? 'is-invalid' : ''].join(' ')}>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={draft}
        placeholder={spec?.placeholder}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          const next = e.target.value.replace(',', '.').replace(/\s/g, '');
          if (pattern.test(next)) change(next);
        }}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
          // Without this, the Enter key also presses the button the confirmation dialog just focused.
          e.preventDefault();
          flush();
        }
        }}
      />
      {spec?.suffix ? (
        <span className="st-number__suffix" aria-hidden="true">
          {spec.suffix}
        </span>
      ) : null}
    </div>
  );
}

function SelectLeaf({ leaf, value, disabled, labelId, describedBy }: ControlProps<string>) {
  const { request } = useEditor();
  if (leaf.control.type !== 'select') return null;
  const options = leaf.control.options.map((o) => ({ value: String(o.value), label: o.label }));
  if (!options.some((o) => o.value === value)) options.unshift({ value, label: value });
  return (
    <Select
      options={options}
      value={value}
      onChange={(v) => request(leaf, v)}
      disabled={disabled}
      aria-labelledby={labelId}
      aria-describedby={describedBy}
    />
  );
}

function TextLeaf({ leaf, value, settings, disabled, labelId, describedBy, onError }: ControlProps<string | null>) {
  const { request } = useEditor();
  const spec = leaf.control.type === 'text' ? leaf.control : null;
  const { draft, change, flush } = useDraft<string>(value ?? '', (v) => {
    const t = v.trim();
    request(leaf, t === '' ? null : t);
  }, 900);
  const error = useValidation(leaf, draft.trim() === '' ? null : draft.trim(), settings, onError);
  return (
    <div className={['st-text', error ? 'is-invalid' : ''].join(' ')}>
      <input
        type={spec?.inputMode === 'email' ? 'email' : 'text'}
        inputMode={spec?.inputMode === 'email' ? 'email' : 'text'}
        autoComplete={spec?.inputMode === 'email' ? 'email' : 'off'}
        spellCheck={false}
        placeholder={spec?.placeholder}
        value={draft}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        onChange={(e) => change(e.target.value)}
        onBlur={flush}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
          // Without this, the Enter key also presses the button the confirmation dialog just focused.
          e.preventDefault();
          flush();
        }
        }}
      />
    </div>
  );
}

function ChipsLeaf({ leaf, value, disabled, labelId, describedBy }: ControlProps<string[]>) {
  const { request, ctx } = useEditor();
  const meta = useMeta();
  if (leaf.control.type !== 'chips') return null;
  const { source, emptyMeansAll } = leaf.control;
  const selected = Array.isArray(value) ? value : [];
  let options: { value: string; label: string }[];
  if (source === 'markets') options = meta.markets.map((m) => ({ value: m, label: MARKET_NAME[m] }));
  else if (source === 'competitions') options = unique([...ctx.competitions, ...selected]).map((c) => ({ value: c, label: c }));
  else options = unique([...ctx.accounts.map((a) => a.displayName), ...selected]).map((b) => ({ value: b, label: b }));

  const toggle = (v: string) => {
    const next = selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v];
    request(leaf, next);
  };
  const allLabel = source === 'competitions' ? 'All competitions' : 'All bookmakers';
  const emptyNote =
    source === 'competitions'
      ? 'No competitions known yet. They show up here once matches are being watched. Until then, all are allowed.'
      : 'No bookmakers connected yet. They show up here once you add an account. Until then, all are allowed.';

  return (
    <div className="st-chips" role="group" aria-labelledby={labelId} aria-describedby={describedBy}>
      {emptyMeansAll ? (
        <ChipToggle pressed={selected.length === 0} disabled={disabled} onClick={() => request(leaf, [])} label={allLabel} />
      ) : null}
      {options.map((o) => (
        <ChipToggle
          key={o.value}
          pressed={selected.includes(o.value)}
          disabled={disabled}
          onClick={() => toggle(o.value)}
          label={o.label}
        />
      ))}
      {emptyMeansAll && options.length === 0 ? <p className="st-chips__note">{emptyNote}</p> : null}
    </div>
  );
}

function ChipToggle({ pressed, disabled, onClick, label }: { pressed: boolean; disabled: boolean; onClick: () => void; label: ReactNode }) {
  return (
    <button type="button" className={['st-chip', pressed ? 'is-on' : ''].join(' ')} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      <span className="st-chip__mark" aria-hidden="true">
        {pressed ? <Check /> : null}
      </span>
      {label}
    </button>
  );
}

const unique = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));

function TimeZoneLeaf({ leaf, value, disabled, labelId }: ControlProps<string>) {
  const { request } = useEditor();
  return <TimeZonePicker value={value} onChange={(tz) => request(leaf, tz)} disabled={disabled} labelledBy={labelId} />;
}

function StopControl({ leaf, value, disabled, describedBy }: ControlProps<boolean>) {
  const { request } = useEditor();
  const on = Boolean(value);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Stop betting"
      aria-describedby={describedBy}
      disabled={disabled}
      className={['st-stop', on ? 'is-on' : ''].join(' ')}
      onClick={() => request(leaf, !on)}
    >
      <span className="st-stop__icon" aria-hidden="true">
        <OctagonX />
      </span>
      <span className="st-stop__words">
        <span className="st-stop__name">Stop betting</span>
        <span className="st-stop__state">{on ? 'On: every new bet is blocked' : 'Off: betting is allowed'}</span>
      </span>
      <span className="st-stop__track" aria-hidden="true">
        <span className="st-stop__thumb" />
        <span className="st-stop__word">{on ? 'ON' : 'OFF'}</span>
      </span>
    </button>
  );
}
