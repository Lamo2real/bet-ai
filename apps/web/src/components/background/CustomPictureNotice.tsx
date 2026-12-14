import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ImageOff, X } from 'lucide-react';
import { useAppearance } from '../../app/AppearanceProvider';
import { useCustomPicture } from './useCustomPicture';
import './background.css';

const DISMISSED_KEY = 'bet-ai:custom-picture-notice-dismissed';

function wasDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * FR-151: a custom picture lives on one device only. When the saved setting says "my own picture" but this
 * device has none (another browser, cleared data), the app shows the default (Night lines). Say so, once.
 */
export function CustomPictureNotice() {
  const { appearance, loaded } = useAppearance();
  const isCustom = appearance.background === 'CUSTOM';
  const picture = useCustomPicture(isCustom && loaded);
  const [hidden, setHidden] = useState(wasDismissed);

  if (!loaded || !isCustom || !picture.loaded || picture.url || hidden) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      /* storage blocked: it comes back next visit, which is fine */
    }
    setHidden(true);
  };

  return (
    <div className="picture-notice" role="status" data-testid="custom-picture-notice">
      <ImageOff className="picture-notice__icon" aria-hidden="true" />
      <p className="picture-notice__text">
        <strong>Your own picture is not on this device.</strong> Pictures are saved on one device only, so you see the default Night lines backdrop here.
      </p>
      <Link to="/settings/appearance/background" className="btn btn--secondary btn--sm picture-notice__choose" onClick={dismiss}>
        <span className="btn__label">Choose a picture</span>
      </Link>
      <button type="button" className="picture-notice__close" aria-label="Close this message" onClick={dismiss}>
        <X aria-hidden="true" />
      </button>
    </div>
  );
}
