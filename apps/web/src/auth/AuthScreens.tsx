import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { CircleAlert, Ellipsis, LoaderCircle, LockKeyhole, RotateCcw } from 'lucide-react';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { BrandLockup } from '../components/ui/Brand';
import { Button } from '../components/ui/Button';
import { useAuth } from './AuthProvider';
import './auth.css';

/** Plain-words copy for every screen in this file. */
export const COPY = {
  /** The h1's accessible name. It shows as two lines, with a hand-drawn stroke under "decide". */
  signInTitle: 'The AI does the reading. You decide.',
  signInLine1: 'The AI does the reading.',
  signInBody: 'It looks at every match and shows its reasons. You choose each bet yourself.',
  signInButton: 'Sign in',
  signInLoading: 'Opening sign in',
  signInNote: 'Paper mode. No real money is used. You sign in on a secure page and come straight back.',
  loadingTitle: 'Signing you in',
  loadingBody: 'This only takes a moment.',
  errorTitle: 'Sign in did not work',
  retry: 'Try again',
  brokenTitle: 'Sign in is not set up yet',
  brokenBody: 'The sign in settings for this app are missing. Ask the person who set it up to check them.',
} as const;

/**
 * The one hand-drawn stroke in the app: an amber swash under "decide", ending in a small flick that
 * echoes the tick of the mark. Decorative, so it is hidden from screen readers; the word itself stays
 * plain text. It draws in once per mount (still under reduced motion).
 */
function DecideStroke() {
  return (
    <svg className="auth-mark__stroke" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path className="auth-mark__taper" d="M1 9.1 C20 10.8, 55 10.2, 86 7.2 C92 6.6, 96 5, 99 2.4" pathLength={1} />
      <path className="auth-mark__main" d="M1 8.5 C20 10.2, 55 9.6, 86 6.6 C92 6, 96 4.4, 99 1.8" pathLength={1} />
    </svg>
  );
}

function SignInHeading() {
  return (
    <>
      <span className="auth-card__line">{COPY.signInLine1}</span>{' '}
      <span className="auth-card__line">
        You{' '}
        <span className="auth-card__keep">
          <span className="auth-mark">
            decide
            <DecideStroke />
          </span>
          .
        </span>
      </span>
    </>
  );
}

function AuthCard({
  title,
  heading,
  hero = false,
  note,
  children,
  busy = false,
}: {
  /** The screen's name. Focus moves to the h1 whenever it changes. */
  title: string;
  /** Visible h1 content when it differs from the plain title (the sign-in headline). */
  heading?: ReactNode;
  hero?: boolean;
  /** Small print under the reading line. */
  note?: ReactNode;
  children: ReactNode;
  busy?: boolean;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Move focus to the heading so a screen reader says what the screen is, and keyboard users start here.
  useEffect(() => headingRef.current?.focus(), [title]);
  return (
    <main className="auth-screen" aria-busy={busy || undefined}>
      <LiquidGlass variant="panel" tint="strong" className="auth-card">
        <p className="auth-card__brand">
          <BrandLockup size={24} />
        </p>
        <h1 className={hero ? 'auth-card__title auth-card__title--hero' : 'auth-card__title'} ref={headingRef} tabIndex={-1}>
          {heading ?? title}
        </h1>
        {children}
        {/* The mark, rebuilt at card size: one hairline with the amber tick standing on it at two thirds. */}
        <div className="auth-card__reading" aria-hidden="true" />
        {note ? <p className="auth-card__note">{note}</p> : null}
      </LiquidGlass>
    </main>
  );
}

export function SignInScreen() {
  const { signIn } = useAuth();
  const { pathname, search } = useLocation();
  const [opening, setOpening] = useState(false);
  // Coming back with the browser's Back button can restore this page from the cache: show the button again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setOpening(false);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
  return (
    <AuthCard title={COPY.signInTitle} heading={<SignInHeading />} hero note={COPY.signInNote}>
      <p className="auth-card__text">{COPY.signInBody}</p>
      <Button
        variant="primary"
        size="lg"
        block
        className="btn--glow"
        icon={<LockKeyhole aria-hidden="true" />}
        loading={opening}
        loadingLabel={COPY.signInLoading}
        onClick={() => {
          setOpening(true);
          signIn(`${pathname}${search}`);
        }}
      >
        {COPY.signInButton}
      </Button>
    </AuthCard>
  );
}

export function SigningInScreen() {
  return (
    <AuthCard title={COPY.loadingTitle} busy>
      <p className="auth-card__text auth-card__status" role="status">
        <LoaderCircle className="auth-card__spinner" aria-hidden="true" />
        {/* Reduced motion: no spinning, a still three-dot glyph and the word instead. */}
        <Ellipsis className="auth-card__dots" aria-hidden="true" />
        <span className="auth-card__working">Working.</span>
        {COPY.loadingBody}
      </p>
    </AuthCard>
  );
}

export function SignInErrorScreen({ message }: { message: string | null }) {
  const { reset, signIn } = useAuth();
  return (
    <AuthCard title={COPY.errorTitle}>
      <p className="auth-card__text auth-card__problem" role="alert">
        <CircleAlert className="auth-card__alert" aria-hidden="true" />
        <span>{message ?? 'We could not sign you in. Please try again.'}</span>
      </p>
      <Button
        variant="primary"
        size="lg"
        block
        className="btn--glow"
        icon={<RotateCcw aria-hidden="true" />}
        onClick={() => {
          reset();
          signIn('/');
        }}
      >
        {COPY.retry}
      </Button>
    </AuthCard>
  );
}

/**
 * Wraps the app. Local development ("dev" mode) renders the children straight away, with no sign-in.
 * In "cognito" mode the children only render once there is an access token.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { mode, status, message } = useAuth();
  if (mode === 'dev') return <>{children}</>;
  if (mode === 'broken') return <AuthCard title={COPY.brokenTitle}><p className="auth-card__text" role="alert">{COPY.brokenBody}</p></AuthCard>;
  if (status === 'signedIn') return <>{children}</>;
  if (status === 'restoring' || status === 'exchanging') return <SigningInScreen />;
  if (status === 'error') return <SignInErrorScreen message={message} />;
  return <SignInScreen />;
}

/** The page Cognito sends the browser back to (`/auth/callback?code=...&state=...`). */
export function AuthCallbackPage() {
  const { mode, status, message, completeSignIn } = useAuth();
  const { search } = useLocation();
  const navigate = useNavigate();
  const hasAnswer = /[?&](code|error)=/.test(search);

  useEffect(() => {
    if (mode !== 'cognito' || !hasAnswer) return;
    let alive = true;
    completeSignIn(search).then(
      (returnTo) => {
        if (alive) navigate(returnTo, { replace: true });
      },
      () => {
        /* the error screen below shows it */
      },
    );
    return () => {
      alive = false;
    };
  }, [mode, hasAnswer, search, completeSignIn, navigate]);

  // Nothing to trade (the page was opened by hand, or reloaded after it already worked): go home.
  if (mode !== 'cognito' || !hasAnswer) return <Navigate to="/" replace />;
  if (status === 'error') return <SignInErrorScreen message={message} />;
  return <SigningInScreen />;
}
