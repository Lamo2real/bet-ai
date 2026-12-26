import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Check, ImagePlus, LoaderCircle, Palette, Trash2, Upload } from 'lucide-react';
import { PRESETS, DRAWERS, type PresetKey } from '../background/presets';
import {
  BackgroundImageError,
  clearCustomBackground,
  saveCustomBackground,
  validateBackgroundFile,
} from '../background/customBackground';
import {
  COLOR_PALETTES,
  DEFAULT_COLOR_BACKGROUND,
  clearColorBackground,
  colorCss,
  saveColorBackground,
  useColorBackground,
  type ColorBackground,
} from '../background/colorBackground';
import { useCustomPicture } from '../background/useCustomPicture';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useEditor } from './editor';
import type { ControlProps } from './LeafView';

const PRESET_KEYS = Object.keys(PRESETS) as PresetKey[];
const THUMB_W = 480;
const THUMB_H = 300;

/** A small live drawing of a built-in backdrop (same drawer as the real one). */
function PresetThumb({ preset }: { preset: PresetKey }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    try {
      DRAWERS[preset](ctx, THUMB_W, THUMB_H);
    } catch {
      /* the base colour stays */
    }
  }, [preset]);
  return <canvas ref={ref} className="st-bg__canvas" style={{ background: PRESETS[preset].base }} aria-hidden="true" />;
}

/**
 * Background gallery: five built-in backdrops with live thumbnails, plus
 * "Use my own picture" (file picker and drag and drop). The picture is
 * checked, shrunk and stored on this device only.
 */
export function BackgroundPicker({ leaf, value, disabled, labelId, describedBy, onError }: ControlProps<string>) {
  const { request, preview } = useEditor();
  const name = useId();
  const fileId = useId();
  const customUrl = useCustomPicture().url;
  const colors = useColorBackground();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const choose = (v: string) => {
    preview(leaf, v);
    request(leaf, v);
  };

  /** Any change to the colours is saved and switches the background to "my colours". */
  const setColors = (next: ColorBackground) => {
    if (!saveColorBackground(next)) {
      onError("We can't save your colours yet. Try again in a moment.");
      return;
    }
    onError(null);
    if (value !== 'COLOR') choose('COLOR');
  };
  const setColorAt = (i: number, hex: string) => setColors({ ...colors, colors: colors.colors.map((c, j) => (j === i ? hex : c)) });
  const setCount = (n: number) => {
    const base = colors.colors;
    const next = base.slice(0, n);
    while (next.length < n) next.push(base[base.length - 1] ?? DEFAULT_COLOR_BACKGROUND.colors[0]!);
    setColors({ ...colors, colors: next });
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const problem = validateBackgroundFile(file);
    if (problem) {
      onError(problem);
      return;
    }
    onError(null);
    setBusy(true);
    try {
      await saveCustomBackground(file);
      choose('CUSTOM');
    } catch (err) {
      onError(err instanceof BackgroundImageError ? err.message : "We couldn't use that picture. Try a different file.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (disabled || busy) return;
    void handleFile(e.dataTransfer.files?.[0]);
  };

  return (
    <div className="st-bg">
      <div className="st-bg__grid" role="radiogroup" aria-labelledby={labelId} aria-describedby={describedBy}>
        {PRESET_KEYS.map((k) => {
          const selected = value === k;
          return (
            <label key={k} className={['st-bg__option', selected ? 'is-selected' : ''].join(' ')}>
              <input
                type="radio"
                className="visually-hidden"
                name={name}
                value={k}
                checked={selected}
                disabled={disabled}
                onChange={() => choose(k)}
              />
              <span className="st-bg__thumb">
                <PresetThumb preset={k} />
                {selected ? (
                  <span className="st-bg__check">
                    <Check aria-hidden="true" /> In use
                  </span>
                ) : null}
              </span>
              <span className="st-bg__name">{PRESETS[k].name}</span>
            </label>
          );
        })}
        {customUrl ? (
          <label className={['st-bg__option', value === 'CUSTOM' ? 'is-selected' : ''].join(' ')}>
            <input
              type="radio"
              className="visually-hidden"
              name={name}
              value="CUSTOM"
              checked={value === 'CUSTOM'}
              disabled={disabled}
              onChange={() => choose('CUSTOM')}
            />
            <span className="st-bg__thumb">
              <img src={customUrl} alt="" className="st-bg__canvas" />
              {value === 'CUSTOM' ? (
                <span className="st-bg__check">
                  <Check aria-hidden="true" /> In use
                </span>
              ) : null}
            </span>
            <span className="st-bg__name">Your own picture</span>
          </label>
        ) : null}
        <label className={['st-bg__option', value === 'COLOR' ? 'is-selected' : ''].join(' ')} data-whatsnew="bg-colours">
          <input
            type="radio"
            className="visually-hidden"
            name={name}
            value="COLOR"
            checked={value === 'COLOR'}
            disabled={disabled}
            onChange={() => choose('COLOR')}
          />
          <span className="st-bg__thumb">
            <span className="st-bg__canvas" style={{ display: 'block', background: colorCss(colors) }} aria-hidden="true" />
            {value === 'COLOR' ? (
              <span className="st-bg__check">
                <Check aria-hidden="true" /> In use
              </span>
            ) : null}
          </span>
          <span className="st-bg__name">Your own colours</span>
        </label>
      </div>

      <div className="st-colors" data-testid="background-colors">
        <span className="st-drop__icon" aria-hidden="true">
          <Palette />
        </span>
        <div className="st-colors__body">
          <strong>Use my own colours</strong>
          <span className="st-colors__hint">Pick one colour, or blend two or three. It stays on this device.</span>

          <div className="st-colors__row" role="group" aria-label="Start from a colour combination">
            {COLOR_PALETTES.map((p) => (
              <button
                key={p.name}
                type="button"
                className="st-colors__swatch"
                style={{ background: colorCss(p.value) }}
                disabled={disabled}
                aria-label={`Use the ${p.name} colours`}
                title={p.name}
                onClick={() => setColors(p.value)}
              />
            ))}
          </div>

          <div className="st-colors__row" role="group" aria-label="How many colours">
            {[1, 2, 3].map((n) => (
              <button
                key={n}
                type="button"
                className={['st-chip', colors.colors.length === n ? 'is-selected' : ''].join(' ')}
                aria-pressed={colors.colors.length === n}
                disabled={disabled}
                onClick={() => setCount(n)}
              >
                {n === 1 ? 'One colour' : `${n} colours`}
              </button>
            ))}
          </div>

          <div className="st-colors__row">
            {colors.colors.map((c, i) => (
              <label key={i} className="st-colors__pick">
                <input
                  type="color"
                  value={c}
                  disabled={disabled}
                  aria-label={`Colour ${i + 1} of ${colors.colors.length}`}
                  onChange={(e) => setColorAt(i, e.target.value)}
                />
                <span>{c.toUpperCase()}</span>
              </label>
            ))}
          </div>

          {colors.colors.length > 1 ? (
            <label className="st-colors__angle">
              <span>Direction of the blend</span>
              <input
                type="range"
                min={0}
                max={360}
                step={5}
                value={colors.angle}
                disabled={disabled}
                onChange={(e) => setColors({ ...colors, angle: Number(e.target.value) })}
              />
            </label>
          ) : null}

          <div className="st-colors__row">
            <Button
              variant="ghost"
              size="md"
              icon={<Trash2 aria-hidden="true" />}
              disabled={disabled}
              onClick={() => {
                clearColorBackground();
                if (value === 'COLOR') choose('STRIPES');
              }}
            >
              Remove my colours
            </Button>
          </div>
        </div>
      </div>

      <div
        className={['st-drop', dragging ? 'is-dragging' : ''].join(' ')}
        onDragEnter={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
        data-testid="background-dropzone"
      >
        <span className="st-drop__icon" aria-hidden="true">
          {busy ? <LoaderCircle className="st-spin" /> : <ImagePlus />}
        </span>
        <span className="st-drop__text">
          <strong>{busy ? 'Saving your picture' : 'Use my own picture'}</strong>
          <span>Drop a photo here, or choose one. JPG, PNG or WebP, under 15 MB. It stays on this device.</span>
        </span>
        <span className="st-drop__actions">
          <input
            ref={inputRef}
            id={fileId}
            type="file"
            accept="image/*"
            className="visually-hidden"
            disabled={disabled || busy}
            aria-label="Choose a picture"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <Button variant="secondary" size="md" icon={<Upload aria-hidden="true" />} disabled={disabled || busy} onClick={() => inputRef.current?.click()}>
            Choose a picture
          </Button>
          {customUrl ? (
            <Button variant="ghost" size="md" icon={<Trash2 aria-hidden="true" />} disabled={disabled || busy} onClick={() => setConfirmRemove(true)}>
              Remove my picture
            </Button>
          ) : null}
        </span>
      </div>

      <p className="st-bg__local" data-testid="picture-local-note">
        Your picture and your colours are saved on this device only. On another phone, computer or browser you will see the default
        Night lines backdrop until you choose them there too.
      </p>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove your picture?"
        // The default's name comes from presets.ts (owned by the shell area), so a rename shows here too.
        description={
          value === 'CUSTOM'
            ? `Your picture is deleted from this device and the app goes back to ${PRESETS.STRIPES.name}. You can add a picture again any time.`
            : 'Your picture is deleted from this device. You can add a picture again any time.'
        }
        confirmLabel="Yes, remove it"
        cancelLabel="No, keep it"
        tone="danger"
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          void clearCustomBackground().then(() => {
            if (value === 'CUSTOM') choose('STRIPES');
          });
        }}
      />
    </div>
  );
}
