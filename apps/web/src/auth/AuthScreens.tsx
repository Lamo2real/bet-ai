import { useEffect, useRef, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Ellipsis, LoaderCircle, LockKeyhole, RotateCcw } from 'lucide-react';
import { LiquidGlass } from '../components/glass/LiquidGlass';
import { BrandLockup } from '../components/ui/Brand';
import { Button } from '../components/ui/Button';
import { useAuth } from './AuthProvider';
import './auth.css';

/** Plain-words copy for every screen in this file. */
export const COPY = {
  signInTitle: 'Sign in to continue',
  signInBody: 'Only you can open this app. Press the button and sign in with your own account.',
  signInButton: 'Sign in',
  loadingTitle: 'Signing you in',
  loadingBody: 'This only takes a moment.',
  errorTitle: 'Sign in did not work',
  retry: 'Try again',
  brokenTitle: 'Sign in is not set up yet',
  brokenBody: 'The sign in settings for this app are missing. Ask the person who set it up to check them.',
  unreachableTitle: "We couldn't reach the sign-in service",
  unreachableBody: 'You are still signed in on this tab, but we could not check it just now. Check your internet connection, then try again.',
} as const;

function AuthCard({ title, children, busy = false }: { title: string; children: ReactNode; busy?: boolean }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Move focus to the heading so a screen reader says what the screen is, and keyboard users start here.
  useEffect(() => headingRef.current?.focus(), [title]);
  return (
    <main className="auth-screen" aria-busy={busy || undefined}>
      <LiquidGlass variant="panel" tint="strong" className="auth-card">
        <p className="auth-card__brand">
          <BrandLockup size={24} />
        </p>
        <h1 className="auth-card__title" ref={headingRef} tabIndex={-1}>
          {title}
        </h1>
        {children}
      </LiquidGlass>
    </main>
  );
}

export function SignInScreen() {
  const { signIn } = useAuth();
  const { pathname, search } = useLocation();
  return (
    <AuthCard title={COPY.signInTitle}>
      <p className="auth-card__text">{COPY.signInBody}</p>
      <Button variant="primary" size="lg" block icon={<LockKeyhole aria-hidden="true" />} onClick={() => signIn(`${pathname}${search}`)}>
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
      <p className="auth-card__text" role="alert">
        {message ?? 'We could not sign you in. Please try again.'}
      </p>
      <Button
        variant="primary"
        size="lg"
        block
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

/** A reload could not reach Cognito, but this tab still holds its refresh token: offer Try again. */
export function SignInUnreachableScreen() {
  const { retryRestore } = useAuth();
  return (
    <AuthCard title={COPY.unreachableTitle}>
      <p className="auth-card__text" role="alert">
        {COPY.unreachableBody}
      </p>
      <Button variant="primary" size="lg" block icon={<RotateCcw aria-hidden="true" />} onClick={retryRestore}>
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
  if (status === 'unreachable') return <SignInUnreachableScreen />;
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
