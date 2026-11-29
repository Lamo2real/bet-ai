import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { Check, ImagePlus, LoaderCircle, Trash2, Upload } from 'lucide-react';
import { PRESETS, DRAWERS, type PresetKey } from '../background/presets';
import {
  BackgroundImageError,
  CUSTOM_BG_EVENT,
  clearCustomBackground,
  loadCustomBackground,
  saveCustomBackground,
  validateBackgroundFile,
} from '../background/customBackground';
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

function useCustomPictureUrl(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(CUSTOM_BG_EVENT, bump);
    return () => window.removeEventListener(CUSTOM_BG_EVENT, bump);
  }, []);
  useEffect(() => {
    let cancelled = false;
    let made: string | null = null;
    void loadCustomBackground().then((blob) => {
      if (cancelled) return;
      made = blob ? URL.createObjectURL(blob) : null;
      setUrl(made);
    });
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [version]);
  return url;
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
  const customUrl = useCustomPictureUrl();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const choose = (v: string) => {
    preview(leaf, v);
    request(leaf, v);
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

      <ConfirmDialog
        open={confirmRemove}
        title="Remove your picture?"
        description={
          value === 'CUSTOM'
            ? 'Your picture is deleted from this device and the app goes back to Blue light stripes. You can add a picture again any time.'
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
