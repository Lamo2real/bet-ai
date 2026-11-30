import { Sun } from 'lucide-react';
import { useEffectiveDim } from '../background/useCustomPicture';
import { Button } from '../ui/Button';
import { useEditor } from './editor';

/**
 * Under the "Darken the background" slider. A bright custom picture is darkened automatically so text stays
 * readable. This says so, and lets the person keep their own number instead.
 */
export function AutoDimNote() {
  const { settings } = useEditor();
  const { background, backgroundDim } = settings.appearance;
  const dim = useEffectiveDim(backgroundDim, background === 'CUSTOM', background === 'COLOR');
  if ((background !== 'CUSTOM' && background !== 'COLOR') || dim.auto === null) return null;
  const wouldRaise = dim.auto > backgroundDim;
  if (!dim.adjusted && !(dim.override && wouldRaise)) return null;

  return (
    <div className="st-autodim" data-testid="auto-dim-note">
      <Sun className="st-autodim__icon" aria-hidden="true" />
      <p className="st-autodim__text" role="status">
        {dim.adjusted ? (
          <>
            <strong>Auto-adjusted for a bright picture.</strong> The picture is darkened {dim.effective}% so text stays easy to read. Your
            slider says {backgroundDim}%.
          </>
        ) : (
          <>
            <strong>Using your setting.</strong> This picture is bright. Text may be hard to read at {backgroundDim}%.
          </>
        )}
      </p>
      <Button variant="secondary" size="sm" onClick={() => dim.setOverride(!dim.override)}>
        {dim.adjusted ? 'Use my setting instead' : 'Auto-adjust again'}
      </Button>
    </div>
  );
}
