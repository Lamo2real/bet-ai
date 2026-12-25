import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type FocusEvent, type FormEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, Circle, CircleAlert, CircleCheck, Copy, Ellipsis, LoaderCircle, RotateCcw, Smartphone } from 'lucide-react';
import { BrandLockup } from '../components/ui/Brand';
import { Button } from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { useOptionalToast } from '../components/ui/Toast';
import { reportFailure } from '../lib/soundFeedback';
import { APP_NAME } from '../brand';
import { getMotionPreference } from '../lib/motion/preference';
import { useAuth } from './AuthProvider';
import {
  forgetInviteEmail,
  forgetNewPasswordSaved,
  inviteEmailFromSearch,
  recallInviteEmail,
  recallNewPasswordSaved,
  rememberInviteEmail,
  rememberNewPasswordSaved,
  stripInviteEmail,
} from './inviteLink';
import { flowReducer, initialFlow, type FlowAction, type FlowState } from './authFlow';
import { AUTH_ERRORS, mapError, type AuthStepName, type MappedError } from './cognito/errors';
import { CognitoError } from './cognito/idp';
import { PASSWORD_RULES, PASSWORD_RULES_ATTR, passwordOk, rulesMet } from './cognito/policy';
import type { AuthStep, CognitoClient } from './cognito/types';
import { SIGN_IN_ERROR } from './session';
import './auth.css';

/** Plain-words copy for every screen in this file (design:ux-copy pass, no dashes as punctuation). */
export const COPY = {
  /** The h1's accessible name. It shows as two lines, with a hand-drawn stroke under "decide". */
  signInTitle: 'The AI does the reading. You decide.',
  signInLine1: 'The AI does the reading.',
  signInBody: 'It looks at every match and shows you its reasons.',
  /** The form side's first line on the sign-in step (the headline is on the brand side). */
  signInLead: 'Sign in to Edgeline',
  email: 'Email',
  password: 'Password',
  signInButton: 'Sign in',
  signInLoading: 'Signing in',
  forgotLink: 'Forgot your password?',
  signedOut: "You're signed out",
  /** Opened from the welcome email. */
  welcome: 'Welcome! Paste the temporary password from your email, then press Sign in.',
  expired: 'Your session ended. Sign in again to carry on.',
  note: 'Practice bets only (paper mode). No real money moves.',
  back: 'Back to sign in',
  show: 'Show',
  hide: 'Hide',
  /** Constant accessible names for the show toggles; aria-pressed says whether it is on. */
  showPassword: 'Show password',
  showNewPassword: 'Show new password',
  showAgain: 'Show the password typed again',

  newPasswordTitle: 'Choose your own password',
  newPasswordBody: 'Nearly there. Choose a password that only you know. You will use it every time you sign in.',
  newPassword: 'New password',
  again: 'Type it again',
  savePassword: 'Save password',
  saving: 'Saving',
  savedToast: 'Your new password is saved',
  /** Shown on the sign-in screen when the password was saved but the sign-in did not finish. */
  savedSignIn: 'Your new password is saved. Sign in with your new password.',
  rulesHeading: 'Your password needs',

  totpTitle: 'Enter your sign-in code',
  totpBody: 'Open your authenticator app and type the 6-digit code for Edgeline.',
  lostPhone: 'Lost your phone? Ask the person who added you.',
  code6: '6-digit code',
  continue: 'Continue',
  checking: 'Checking',

  setupTitle: 'Add a sign-in code app',
  setupBody:
    'Edgeline asks for a code from an app on your phone each time you sign in. On iPhone, use the Passwords app. On other phones, use Google Authenticator.',
  setupPhone: 'Add to my phone',
  setupKeyLabel: 'Type this key into your authenticator app',
  /** Under the phone button, where there is a first way for this to be the "or" of. */
  setupKeyLabelOr: 'Or type this key into your authenticator app',
  copyKey: 'Copy key',
  copied: 'Copied',
  setupLoading: 'Getting your key',
  setupButton: 'Turn on codes',
  setupRetry: 'Try again',

  resetTitle: 'Reset your password',
  resetBody: "Enter your email. If it belongs to an account, we'll send you a 6-digit code.",
  resetRequired: "You need a new password. We'll email you a code.",
  sendCode: 'Send code',
  sending: 'Sending',

  checkTitle: 'Check your email',
  checkBody: (email: string) => `If ${email} has an account, a code is on its way. It can take a minute.`,
  code: 'Code',
  saveNewPassword: 'Save new password',
  resend: 'Send a new code',
  resendIn: (s: number) => `Send a new code in ${s} s`,
  resendInSpoken: (s: number) => `Send a new code in ${s} ${s === 1 ? 'second' : 'seconds'}`,
  changedToast: 'Password changed',

  changedTitle: 'Password changed',
  changedBody: 'Sign in with your new password.',

  enterEmail: 'Enter your email',
  emailFormat: 'Enter your email, like name@example.com',
  enterPassword: 'Enter your password',
  enterNewPassword: 'Enter a new password',
  enterCode: 'Enter the 6-digit code',
  noMatch: "The two passwords don't match",

  loadingTitle: 'Signing you in',
  loadingBody: 'This only takes a moment.',
  errorTitle: 'Sign in did not work',
  retry: 'Try again',
  brokenTitle: 'Sign in is not set up yet',
  brokenBody: 'The sign in settings for this app are missing. Ask the person who set it up to check them.',
  unreachableTitle: "We couldn't reach the sign-in service",
  unreachableBody: 'You are still signed in on this tab, but we could not check it just now. Check your internet connection, then try again.',
} as const;

const RESEND_WAIT_S = 30;
/** How long "Copied" shows before the button says "Copy key" again. */
const COPIED_MS = 2_000;

/**
 * The one hand-drawn stroke in the app: an accent swash under "decide", ending in a small flick that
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

/**
 * The brand side's picture: the mark rebuilt at room size. A white baseline across the whole side, the
 * amber reading standing on it past the middle (5/9, as in the mark), with a quiet dot grid and ruler
 * ticks behind (the scale it reads on). Decorative only. It builds once per page load (under
 * 1 s), then the reading drifts slowly (a 9 s loop, paused while the tab is hidden). Reduced motion
 * shows it still.
 */
function BrandScene() {
  // The slow drift loop pauses while the tab is hidden (auth.css, html[data-page-hidden]).
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.toggleAttribute('data-page-hidden', document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      root.removeAttribute('data-page-hidden');
    };
  }, []);
  return (
    <div className="auth-scene" aria-hidden="true">
      <span className="auth-scene__grid" />
      <span className="auth-scene__ruler" />
      <span className="auth-scene__line" />
      <span className="auth-scene__tick" />
    </div>
  );
}

/** True until the first sign-in screen of this page load has mounted: the brand side builds in once. */
let introPending = true;

function AuthCard({
  title,
  heading,
  hero = false,
  note = COPY.note,
  onBack,
  children,
  busy = false,
}: {
  /** The screen's name. Focus moves to the h1 whenever it changes. */
  title: string;
  /** Visible h1 content when it differs from the plain title (the sign-in headline). */
  heading?: ReactNode;
  /** The first step: its h1 is the big headline on the brand side. */
  hero?: boolean;
  /** Small print at the foot of the form side. */
  note?: ReactNode;
  /** Shows "Back to sign in" above the title. */
  onBack?: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [intro] = useState(() => introPending);
  // Set once a field on this step has had focus. On a touch phone the CSS then folds the brand band so
  // the form stays above the keyboard, and it stays folded until the step changes: if it unfolded when
  // the field lost focus, a tap on a button (which takes the focus first) would move the button down
  // before the click landed.
  const [typingOn, setTypingOn] = useState<string | null>(null);
  const typing = typingOn === title;
  useEffect(() => {
    introPending = false;
  }, []);
  // Move focus to the heading so a screen reader says what the screen is, and keyboard users start here.
  useEffect(() => headingRef.current?.focus(), [title]);
  const onFocus = (event: FocusEvent<HTMLElement>) => {
    if (!typing && event.target instanceof HTMLInputElement) setTypingOn(title);
  };
  return (
    <main
      className="auth-stage"
      data-hero={hero || undefined}
      data-intro={intro || undefined}
      data-typing={typing || undefined}
      aria-busy={busy || undefined}
      onFocus={onFocus}
    >
      {/* The brand side: the same picture on every step. On the first step its headline is the h1;
          on the others it is a still copy, hidden from screen readers (the step's own h1 says where you are). */}
      <div className="auth-brand">
        <p className="auth-brand__lockup">
          <BrandLockup size={24} />
        </p>
        {hero ? (
          <h1 className="auth-brand__title" ref={headingRef} tabIndex={-1}>
            {heading ?? title}
          </h1>
        ) : (
          <p className="auth-brand__title" aria-hidden="true">
            <SignInHeading />
          </p>
        )}
        <p className="auth-brand__lede" aria-hidden={hero ? undefined : true}>
          {COPY.signInBody}
        </p>
        <BrandScene />
      </div>
      <div className="auth-card">
        <div className="auth-card__content">
          {onBack ? (
            <button type="button" className="auth-back" onClick={onBack}>
              <ChevronLeft aria-hidden="true" />
              {COPY.back}
            </button>
          ) : null}
          {hero ? (
            <p className="auth-card__lead">{COPY.signInLead}</p>
          ) : (
            <h1 className="auth-card__title" ref={headingRef} tabIndex={-1}>
              {heading ?? title}
            </h1>
          )}
          {children}
        </div>
        {note ? <p className="auth-card__note">{note}</p> : null}
      </div>
    </main>
  );
}

// ---------- small pieces ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function emailError(email: string): string | undefined {
  if (!email.trim()) return COPY.enterEmail;
  if (!EMAIL_RE.test(email.trim())) return COPY.emailFormat;
  return undefined;
}

/** Form-level problem, directly above the main button. */
function FormAlert({ error }: { error: MappedError | null }) {
  if (!error?.message || error.field) return null;
  return (
    <p className="auth-alert" role="alert">
      <CircleAlert aria-hidden="true" />
      <span>{error.message}</span>
    </p>
  );
}

function PasswordInput({
  label,
  inputRef,
  autoComplete,
  error,
  rules = false,
  onInput,
  onBlur,
  name,
  toggleName,
}: {
  label: string;
  /** The show toggle's accessible name. It stays the same; aria-pressed carries on or off. */
  toggleName: string;
  inputRef: RefObject<HTMLInputElement | null>;
  autoComplete: 'current-password' | 'new-password';
  error?: string;
  rules?: boolean;
  onInput?: () => void;
  onBlur?: () => void;
  name: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} error={error} className="auth-field" liveError>
      {(p) => (
        <div className="auth-input-wrap">
          <input
            {...p}
            ref={inputRef}
            name={name}
            className="auth-input auth-input--with-toggle"
            type={shown ? 'text' : 'password'}
            autoComplete={autoComplete}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            // iOS and Safari: the suggested strong password must pass the pool's rules.
            {...(rules ? { passwordrules: PASSWORD_RULES_ATTR } : {})}
            onInput={onInput}
            onBlur={onBlur}
          />
          <button
            type="button"
            className="auth-toggle"
            aria-pressed={shown}
            aria-controls={p.id}
            aria-label={toggleName}
            onClick={() => {
              const el = inputRef.current;
              const start = el?.selectionStart ?? null;
              const end = el?.selectionEnd ?? null;
              flushSync(() => setShown((v) => !v));
              if (el) {
                el.focus();
                if (start !== null && end !== null) el.setSelectionRange(start, end);
              }
            }}
          >
            {shown ? COPY.hide : COPY.show}
          </button>
        </div>
      )}
    </Field>
  );
}

function CodeInput({ label, inputRef, error }: { label: string; inputRef: RefObject<HTMLInputElement | null>; error?: string }) {
  return (
    <Field label={label} error={error} className="auth-field" liveError>
      {(p) => (
        <input
          {...p}
          ref={inputRef}
          name="code"
          className="auth-input auth-input--code"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={6}
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          onInput={(e) => {
            const el = e.currentTarget;
            const digits = el.value.replace(/\D/g, '').slice(0, 6);
            if (digits !== el.value) el.value = digits;
          }}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            const digits = text.replace(/\D/g, '').slice(0, 6);
            if (digits !== text) {
              e.preventDefault();
              e.currentTarget.value = digits;
            }
          }}
        />
      )}
    </Field>
  );
}

/** Five rows, each with an icon whose shape changes (circle, circle with a tick) and hidden words. */
function PasswordChecklist({ met, summary }: { met: boolean[]; summary: string }) {
  const id = useId();
  return (
    <div className="auth-rules">
      <p className="auth-rules__heading" id={id}>
        {COPY.rulesHeading}
      </p>
      <ul className="auth-rules__list" aria-labelledby={id}>
        {PASSWORD_RULES.map((rule, i) => {
          const ok = met[i] ?? false;
          return (
            <li key={rule.key} className="auth-rules__row" data-met={ok || undefined}>
              {ok ? <CircleCheck aria-hidden="true" /> : <Circle aria-hidden="true" />}
              <span>
                {rule.label}
                <span className="visually-hidden">{ok ? ', done' : ', not yet'}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="visually-hidden" aria-live="polite">
        {summary}
      </p>
    </div>
  );
}

function usePasswordRules(ref: RefObject<HTMLInputElement | null>) {
  const [met, setMet] = useState<boolean[]>(() => PASSWORD_RULES.map(() => false));
  const [summary, setSummary] = useState('');
  const update = useCallback(() => {
    const pw = ref.current?.value ?? '';
    setMet(PASSWORD_RULES.map((r) => r.met(pw)));
  }, [ref]);
  const announce = useCallback(() => {
    const pw = ref.current?.value ?? '';
    const n = PASSWORD_RULES.filter((r) => r.met(pw)).length;
    setSummary(pw ? `${n} of ${PASSWORD_RULES.length} rules met` : '');
  }, [ref]);
  return { met, summary, update, announce };
}

/** Step changes morph the card through a same-document View Transition; no animation without one. */
function useFlow(initial: FlowState) {
  const [state, rawDispatch] = useReducer(flowReducer, initial);
  // The state as it will be once every dispatched action has landed (React's state can lag behind a
  // pending transition). Synced to the real state after each commit.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  // Actions dispatched while a view transition waits for its callback run inside it, in order.
  const queue = useRef<FlowAction[] | null>(null);
  const dispatch = useCallback((action: FlowAction) => {
    const prev = stateRef.current;
    const next = flowReducer(prev, action);
    stateRef.current = next;
    if (queue.current) {
      queue.current.push(action);
      return;
    }
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (next.step !== prev.step && typeof doc.startViewTransition === 'function' && getMotionPreference() === 'full') {
      document.documentElement.dataset.authDir = next.back ? 'back' : 'forward';
      queue.current = [action];
      doc.startViewTransition(() => {
        const actions = queue.current ?? [];
        queue.current = null;
        flushSync(() => actions.forEach(rawDispatch));
      });
      return;
    }
    rawDispatch(action);
  }, []);
  return [state, dispatch] as const;
}

// ---------- the flow ----------

/** bet-ai's own sign-in: email and password (SRP), first-time password, codes, and reset. */
export function SignInFlow() {
  const auth = useAuth();
  const client = auth.client as CognitoClient;
  const toasts = useOptionalToast();
  // The button in the welcome email carries the email only (never the password).
  const [invited] = useState(() => inviteEmailFromSearch(window.location.search) ?? recallInviteEmail());
  useEffect(() => {
    if (invited) {
      rememberInviteEmail(invited);
      stripInviteEmail();
    }
  }, [invited]);
  const [state, dispatch] = useFlow(initialFlow(auth.notice, invited ?? ''));
  /** The email whose own password is saved although the sign-in is not finished, or null. */
  const [savedFor, setSavedFor] = useState(recallNewPasswordSaved);
  const email = state.email.trim().toLowerCase();
  const passwordSaved = savedFor !== null && (email === '' || email === savedFor);

  /** Tokens go to the session, anything else to the next step. */
  const handleStep = useCallback(
    (step: AuthStep, toast?: string) => {
      if (step.kind === 'tokens') {
        forgetInviteEmail();
        forgetNewPasswordSaved();
        if (toast) toasts?.toast({ title: toast, tone: 'positive' });
        auth.adoptTokens(step.tokens);
        return;
      }
      dispatch({ type: 'challenge', challenge: step.challenge });
    },
    [auth, dispatch, toasts],
  );

  const fail = useCallback((err: unknown, step: AuthStepName) => {
    const mapped = mapError(err, step);
    dispatch({ type: 'fail', error: mapped });
    reportFailure();
    return mapped;
  }, [dispatch]);

  const back = () => dispatch({ type: 'backToSignIn' });

  switch (state.step) {
    case 'signIn':
      return (
        <SignInStep
          state={state}
          dispatch={dispatch}
          client={client}
          onStep={handleStep}
          fail={fail}
          invited={invited !== null}
          passwordSaved={passwordSaved}
        />
      );
    case 'newPassword':
      return (
        <NewPasswordStep
          state={state}
          onBack={back}
          onSubmit={async (pw) => {
            dispatch({ type: 'busy' });
            try {
              const step = await client.answerNewPassword(state.challenge!, pw);
              // More steps to come: the password is already saved, so say so and keep saying it.
              if (step.kind !== 'tokens') {
                const owner = (state.challenge!.email || state.email).trim().toLowerCase();
                rememberNewPasswordSaved(owner);
                setSavedFor(owner);
              }
              handleStep(step, COPY.savedToast);
            } catch (err) {
              return fail(err, 'newPassword');
            }
            return null;
          }}
        />
      );
    case 'totp':
      return (
        <CodeStep
          state={state}
          passwordSaved={passwordSaved}
          onBack={back}
          onSubmit={async (code) => {
            dispatch({ type: 'busy' });
            try {
              handleStep(await client.answerTotp(state.challenge!, code));
            } catch (err) {
              return fail(err, 'totp');
            }
            return null;
          }}
        />
      );
    case 'mfaSetup':
      return (
        <SetupStep
          state={state}
          dispatch={dispatch}
          client={client}
          onStep={handleStep}
          fail={fail}
          onBack={back}
          passwordSaved={passwordSaved}
        />
      );
    case 'forgotRequest':
      return (
        <ForgotRequestStep
          state={state}
          dispatch={dispatch}
          onBack={back}
          onSubmit={async (email) => {
            dispatch({ type: 'busy' });
            try {
              await client.forgotPassword(email);
              dispatch({ type: 'codeSent', at: Date.now() });
            } catch (err) {
              // Unknown email: carry on exactly as if a code was sent, so nobody can probe for accounts.
              if (isUnknownUser(err)) dispatch({ type: 'codeSent', at: Date.now() });
              else fail(err, 'forgotRequest');
            }
          }}
        />
      );
    case 'forgotConfirm':
      return (
        <ForgotConfirmStep
          state={state}
          onBack={back}
          onResend={async () => {
            dispatch({ type: 'busy' });
            try {
              await client.forgotPassword(state.email);
              dispatch({ type: 'codeSent', at: Date.now() });
            } catch (err) {
              if (isUnknownUser(err)) dispatch({ type: 'codeSent', at: Date.now() });
              else fail(err, 'forgotRequest');
            }
          }}
          onSubmit={async (code, pw) => {
            dispatch({ type: 'busy' });
            try {
              await client.confirmForgotPassword(state.email, code, pw);
            } catch (err) {
              return fail(err, 'forgotConfirm');
            }
            // Sign straight in with the new password. If that needs a code, show that step.
            try {
              handleStep(await client.signIn(state.email, pw), COPY.changedToast);
            } catch {
              dispatch({ type: 'changed' });
            }
            return null;
          }}
        />
      );
    case 'changed':
      return (
        <AuthCard title={COPY.changedTitle}>
          <p className="auth-card__text">{COPY.changedBody}</p>
          <div className="auth-form">
            <Button variant="primary" size="lg" block onClick={back}>
              {COPY.signInButton}
            </Button>
          </div>
        </AuthCard>
      );
  }
}

interface StepProps {
  state: FlowState;
}

function isUnknownUser(err: unknown): boolean {
  return err instanceof CognitoError && err.code === 'UserNotFoundException';
}

function SignInStep({
  state,
  dispatch,
  client,
  onStep,
  fail,
  invited = false,
  passwordSaved = false,
}: StepProps & {
  dispatch: (a: FlowAction) => void;
  client: CognitoClient;
  onStep: (s: AuthStep) => void;
  fail: (err: unknown, step: AuthStepName) => MappedError;
  /** Opened from the welcome email: the email is filled in and the password is in that email. */
  invited?: boolean;
  /** Their own password is already saved, so never ask for the temporary one again. */
  passwordSaved?: boolean;
}) {
  const pwRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const [pwEmpty, setPwEmpty] = useState(false);
  const emailErr = submitted ? emailError(state.email) : undefined;
  const pwErr = submitted && pwEmpty ? COPY.enterPassword : undefined;

  // Coming back from "Password changed" or a reset: the email is there, so start on the password.
  useEffect(() => {
    if (state.back && state.email) pwRef.current?.focus();
  }, [state.back, state.email]);
  // Opened from the welcome email: the email is there, so the cursor starts on the password.
  useEffect(() => {
    if (invited) pwRef.current?.focus();
  }, [invited]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (state.busy) return;
    setSubmitted(true);
    const password = pwRef.current?.value ?? '';
    setPwEmpty(!password);
    const eErr = emailError(state.email);
    if (eErr) {
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      pwRef.current?.focus();
      return;
    }
    dispatch({ type: 'busy' });
    try {
      onStep(await client.signIn(state.email.trim(), password));
    } catch (err) {
      const mapped = fail(err, 'signIn');
      if (mapped.field === 'password' && pwRef.current) {
        pwRef.current.value = '';
        pwRef.current.focus();
      }
    }
  }

  // The saved-password line stays beside an error: it is what says which password to use now.
  const notice = passwordSaved
    ? COPY.savedSignIn
    : state.notice === 'signedOut'
      ? COPY.signedOut
      : state.notice === 'expired'
        ? COPY.expired
        : invited && !state.error
          ? COPY.welcome
          : null;
  // A wrong password shows under the password field (red border, aria-invalid); anything else above the button.
  const error = state.error && state.error.field !== 'password' ? { message: state.error.message } : null;

  return (
    <AuthCard title={COPY.signInTitle} heading={<SignInHeading />} hero busy={state.busy}>
      {notice ? (
        <p className="auth-notice" role="status">
          {notice}
        </p>
      ) : null}
      <form className="auth-form" noValidate onSubmit={submit} aria-label={COPY.signInButton}>
        <Field label={COPY.email} error={emailErr} className="auth-field" liveError>
          {(p) => (
            <input
              {...p}
              ref={emailRef}
              className="auth-input"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={state.email}
              onChange={(e) => dispatch({ type: 'email', email: e.target.value })}
            />
          )}
        </Field>
        <PasswordInput
          label={COPY.password}
          name="password"
          inputRef={pwRef}
          autoComplete="current-password"
          toggleName={COPY.showPassword}
          error={pwErr ?? (state.error?.field === 'password' ? state.error.message : undefined)}
          onInput={() => submitted && setPwEmpty(!(pwRef.current?.value ?? ''))}
        />
        <FormAlert error={error} />
        <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.signInLoading}>
          {COPY.signInButton}
        </Button>
        <button type="button" className="auth-link" onClick={() => dispatch({ type: 'forgot' })}>
          {COPY.forgotLink}
        </button>
      </form>
    </AuthCard>
  );
}

/** New password plus "Type it again" with the live checklist. Used by the first sign-in and the reset. */
function useNewPasswordFields(serverError: MappedError | null) {
  const pwRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const rules = usePasswordRules(pwRef);
  const [submitted, setSubmitted] = useState(false);
  const [errs, setErrs] = useState<{ pw?: string; again?: string }>({});

  const validate = useCallback((touchAgain: boolean) => {
    const pw = pwRef.current?.value ?? '';
    const again = againRef.current?.value ?? '';
    const next = {
      pw: !pw
        ? COPY.enterNewPassword
        : passwordOk(pw)
          ? undefined
          : rulesMet(pw) === PASSWORD_RULES.length
            ? AUTH_ERRORS.edgeSpace
            : AUTH_ERRORS.invalidPassword,
      again: touchAgain && again && again !== pw ? COPY.noMatch : touchAgain && !again && pw ? COPY.noMatch : undefined,
    };
    setErrs(next);
    return next;
  }, []);

  const serverPwErr = serverError?.field === 'newPassword' ? serverError.message : undefined;

  const fields = (
    <>
      <PasswordInput
        label={COPY.newPassword}
        name="new-password"
        inputRef={pwRef}
        autoComplete="new-password"
        toggleName={COPY.showNewPassword}
        rules
        error={(submitted ? errs.pw : undefined) ?? serverPwErr}
        onInput={() => {
          rules.update();
          if (submitted) validate(true);
        }}
        onBlur={rules.announce}
      />
      <PasswordChecklist met={rules.met} summary={rules.summary} />
      <PasswordInput
        label={COPY.again}
        name="new-password-again"
        inputRef={againRef}
        autoComplete="new-password"
        toggleName={COPY.showAgain}
        rules
        error={errs.again}
        onBlur={() => {
          if (againRef.current?.value) validate(true);
        }}
        onInput={() => submitted && validate(true)}
      />
    </>
  );

  /** On submit: the password when it is fine, else null (and focus goes to the first problem). */
  const read = (): string | null => {
    setSubmitted(true);
    const r = validate(true);
    if (r.pw) {
      pwRef.current?.focus();
      return null;
    }
    if (r.again) {
      againRef.current?.focus();
      return null;
    }
    return pwRef.current?.value ?? null;
  };

  return { fields, read, pwRef };
}

function NewPasswordStep({ state, onBack, onSubmit }: StepProps & { onBack: () => void; onSubmit: (pw: string) => Promise<MappedError | null> }) {
  const np = useNewPasswordFields(state.error);
  return (
    <AuthCard title={COPY.newPasswordTitle} onBack={onBack} busy={state.busy}>
      <p className="auth-card__text">{COPY.newPasswordBody}</p>
      <form
        className="auth-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (state.busy) return;
          const pw = np.read();
          if (!pw) return;
          void onSubmit(pw).then((err) => {
            // Cognito turned the password down: the message is under the field, so take focus there.
            if (err?.field === 'newPassword') np.pwRef.current?.focus();
          });
        }}
      >
        {/* So the password manager saves the new password to the right account. */}
        <input className="visually-hidden" type="text" name="username" autoComplete="username" value={state.challenge?.email ?? state.email} readOnly tabIndex={-1} aria-hidden="true" />
        {np.fields}
        <FormAlert error={state.error} />
        <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.saving}>
          {COPY.savePassword}
        </Button>
      </form>
    </AuthCard>
  );
}

function SavedPasswordLine() {
  return (
    <p className="auth-notice" role="status">
      {COPY.savedToast}
    </p>
  );
}

function CodeStep({
  state,
  onBack,
  onSubmit,
  passwordSaved,
}: StepProps & { onBack: () => void; onSubmit: (code: string) => Promise<MappedError | null>; passwordSaved: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  const [localErr, setLocalErr] = useState<string | undefined>();
  const fieldErr = localErr ?? (state.error?.field === 'code' ? state.error.message : undefined);
  return (
    <AuthCard title={COPY.totpTitle} onBack={onBack} busy={state.busy}>
      <p className="auth-card__text">{COPY.totpBody}</p>
      {passwordSaved ? <SavedPasswordLine /> : null}
      <form
        className="auth-form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (state.busy) return;
          const code = ref.current?.value ?? '';
          if (code.length !== 6) {
            setLocalErr(COPY.enterCode);
            ref.current?.focus();
            return;
          }
          setLocalErr(undefined);
          const err = await onSubmit(code);
          if (err?.field === 'code' && ref.current) {
            ref.current.value = '';
            ref.current.focus();
          }
        }}
      >
        <CodeInput label={COPY.code6} inputRef={ref} error={fieldErr} />
        <FormAlert error={state.error} />
        <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.checking}>
          {COPY.continue}
        </Button>
        <p className="auth-card__text">{COPY.lostPhone}</p>
      </form>
    </AuthCard>
  );
}

/** Groups of four, so the key is easy to read and type. */
function groupKey(key: string): string {
  return key.replace(/(.{4})/g, '$1 ').trim();
}

function SetupStep({
  state,
  dispatch,
  client,
  onStep,
  fail,
  onBack,
  passwordSaved,
}: StepProps & {
  dispatch: (a: FlowAction) => void;
  client: CognitoClient;
  onStep: (s: AuthStep) => void;
  fail: (err: unknown, step: AuthStepName) => MappedError;
  onBack: () => void;
  passwordSaved: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [localErr, setLocalErr] = useState<string | undefined>();
  const asked = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const { challenge, setup } = state;
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  useEffect(() => {
    if (setup || !challenge || asked.current) return;
    asked.current = true;
    dispatch({ type: 'busy' });
    client.startTotpSetup(challenge).then(
      (s) => dispatch({ type: 'setup', setup: s }),
      (err: unknown) => fail(err, 'mfaSetup'),
    );
  }, [setup, challenge, client, dispatch, fail, attempt]);

  const link = setup && challenge ? `otpauth://totp/${APP_NAME}:${encodeURIComponent(challenge.email)}?secret=${encodeURIComponent(setup.secret)}&issuer=${APP_NAME}` : null;
  const fieldErr = localErr ?? (state.error?.field === 'code' ? state.error.message : undefined);

  return (
    <AuthCard title={COPY.setupTitle} onBack={onBack} busy={state.busy}>
      <p className="auth-card__text">{COPY.setupBody}</p>
      {passwordSaved ? <SavedPasswordLine /> : null}
      {!setup ? (
        state.error ? (
          <div className="auth-form">
            {/* Whatever field the message names, there is no field yet: show it here. */}
            <FormAlert error={{ message: state.error.message }} />
            <Button
              variant="primary"
              size="lg"
              block
              onClick={() => {
                asked.current = false;
                setAttempt((n) => n + 1);
              }}
            >
              {COPY.setupRetry}
            </Button>
          </div>
        ) : (
          <p className="auth-card__text auth-card__status auth-setup__loading" role="status">
            <LoaderCircle className="auth-card__spinner" aria-hidden="true" />
            <Ellipsis className="auth-card__dots" aria-hidden="true" />
            {COPY.setupLoading}
          </p>
        )
      ) : (
        <form
          className="auth-form"
          noValidate
          onSubmit={async (e) => {
            e.preventDefault();
            if (state.busy || !challenge) return;
            const code = ref.current?.value ?? '';
            if (code.length !== 6) {
              setLocalErr(COPY.enterCode);
              ref.current?.focus();
              return;
            }
            setLocalErr(undefined);
            dispatch({ type: 'busy' });
            try {
              onStep(await client.finishTotpSetup(challenge, setup, code));
            } catch (err) {
              const m = fail(err, 'mfaSetup');
              if (m.field === 'code' && ref.current) {
                ref.current.value = '';
                ref.current.focus();
              }
            }
          }}
        >
          {coarse && link ? (
            <a className="btn btn--secondary btn--lg btn--block auth-setup__phone" href={link}>
              <span className="btn__icon">
                <Smartphone aria-hidden="true" />
              </span>
              <span className="btn__label">{COPY.setupPhone}</span>
            </a>
          ) : null}
          <div className="auth-setup__key">
            <p className="auth-setup__key-label">{coarse && link ? COPY.setupKeyLabelOr : COPY.setupKeyLabel}</p>
            <p className="auth-setup__key-value" translate="no">
              {groupKey(setup.secret)}
            </p>
            <button
              type="button"
              className="auth-link auth-setup__copy"
              onClick={() => {
                void navigator.clipboard?.writeText(setup.secret).then(() => setCopied(true), () => undefined);
              }}
            >
              <Copy aria-hidden="true" />
              <span aria-live="polite">{copied ? COPY.copied : COPY.copyKey}</span>
            </button>
          </div>
          <CodeInput label={COPY.code6} inputRef={ref} error={fieldErr} />
          <FormAlert error={state.error} />
          <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.checking}>
            {COPY.setupButton}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

function ForgotRequestStep({
  state,
  dispatch,
  onBack,
  onSubmit,
}: StepProps & { dispatch: (a: FlowAction) => void; onBack: () => void; onSubmit: (email: string) => Promise<void> }) {
  const emailRef = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const emailErr = submitted ? emailError(state.email) : undefined;
  return (
    <AuthCard title={COPY.resetTitle} onBack={onBack} busy={state.busy}>
      <p className="auth-card__text">{COPY.resetBody}</p>
      {state.notice === 'resetRequired' ? (
        <p className="auth-notice" role="status">
          {COPY.resetRequired}
        </p>
      ) : null}
      <form
        className="auth-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (state.busy) return;
          setSubmitted(true);
          if (emailError(state.email)) {
            emailRef.current?.focus();
            return;
          }
          void onSubmit(state.email.trim());
        }}
      >
        <Field label={COPY.email} error={emailErr} className="auth-field" liveError>
          {(p) => (
            <input
              {...p}
              ref={emailRef}
              className="auth-input"
              type="email"
              name="email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={state.email}
              onChange={(e) => dispatch({ type: 'email', email: e.target.value })}
            />
          )}
        </Field>
        <FormAlert error={state.error} />
        <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.sending}>
          {COPY.sendCode}
        </Button>
      </form>
    </AuthCard>
  );
}

function useSecondsLeft(sentAt: number | null): number {
  const calc = () => (sentAt ? Math.max(0, RESEND_WAIT_S - Math.floor((Date.now() - sentAt) / 1000)) : 0);
  const [left, setLeft] = useState(calc);
  useEffect(() => {
    setLeft(calc());
    if (!sentAt) return;
    const t = setInterval(() => {
      const v = calc();
      setLeft(v);
      if (v === 0) clearInterval(t);
    }, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentAt]);
  return left;
}

function ForgotConfirmStep({
  state,
  onBack,
  onResend,
  onSubmit,
}: StepProps & { onBack: () => void; onResend: () => Promise<void>; onSubmit: (code: string, pw: string) => Promise<MappedError | null> }) {
  const codeRef = useRef<HTMLInputElement>(null);
  const np = useNewPasswordFields(state.error);
  const [codeErr, setCodeErr] = useState<string | undefined>();
  const left = useSecondsLeft(state.sentAt);
  const fieldCodeErr = codeErr ?? (state.error?.field === 'code' ? state.error.message : undefined);
  return (
    <AuthCard title={COPY.checkTitle} onBack={onBack} busy={state.busy}>
      <p className="auth-card__text">{COPY.checkBody(state.email)}</p>
      <form
        className="auth-form"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (state.busy) return;
          const code = codeRef.current?.value ?? '';
          const pw = np.read();
          if (code.length !== 6) {
            setCodeErr(COPY.enterCode);
            codeRef.current?.focus();
            return;
          }
          setCodeErr(undefined);
          if (!pw) return;
          const err = await onSubmit(code, pw);
          if (err?.field === 'code') codeRef.current?.focus();
          if (err?.field === 'newPassword') np.pwRef.current?.focus();
        }}
      >
        <input className="visually-hidden" type="text" name="username" autoComplete="username" value={state.email} readOnly tabIndex={-1} aria-hidden="true" />
        <CodeInput label={COPY.code} inputRef={codeRef} error={fieldCodeErr} />
        {np.fields}
        <FormAlert error={state.error} />
        <Button type="submit" variant="primary" size="lg" block loading={state.busy} loadingLabel={COPY.saving}>
          {COPY.saveNewPassword}
        </Button>
        <button
          type="button"
          className="auth-link"
          aria-disabled={left > 0 || state.busy || undefined}
          onClick={() => {
            if (left > 0 || state.busy) return;
            void onResend();
          }}
        >
          {left > 0 ? (
            <>
              <span aria-hidden="true">{COPY.resendIn(left)}</span>
              <span className="visually-hidden">{COPY.resendInSpoken(left)}</span>
            </>
          ) : (
            COPY.resend
          )}
        </button>
      </form>
    </AuthCard>
  );
}

// ---------- loading, errors, the gate, the old callback ----------

export function SigningInScreen() {
  return (
    <AuthCard title={COPY.loadingTitle} busy note={null}>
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

export function SignInErrorScreen({ message, onRetry }: { message: string | null; onRetry?: () => void }) {
  const { reset } = useAuth();
  return (
    <AuthCard title={COPY.errorTitle}>
      <p className="auth-card__text auth-card__problem" role="alert">
        <CircleAlert className="auth-card__alert" aria-hidden="true" />
        <span>{message ?? SIGN_IN_ERROR}</span>
      </p>
      <div className="auth-form">
        <Button variant="primary" size="lg" block onClick={onRetry ?? reset}>
          {COPY.retry}
        </Button>
      </div>
    </AuthCard>
  );
}

/** A reload could not reach Cognito, but this tab still holds its refresh token: offer Try again. */
export function SignInUnreachableScreen() {
  const { retryRestore } = useAuth();
  return (
    <AuthCard title={COPY.unreachableTitle}>
      <p className="auth-card__text auth-card__problem" role="alert">
        <CircleAlert className="auth-card__alert" aria-hidden="true" />
        <span>{COPY.unreachableBody}</span>
      </p>
      <div className="auth-form">
        <Button variant="primary" size="lg" block icon={<RotateCcw aria-hidden="true" />} onClick={retryRestore}>
          {COPY.retry}
        </Button>
      </div>
    </AuthCard>
  );
}

/**
 * Wraps the app. Local development ("dev" mode) renders the children straight away, with no sign-in.
 * In "cognito" mode the children only render once there is an access token.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { mode, status, message } = useAuth();
  // Signing in unmounts the card that held focus. Hand focus to the page (#main has tabIndex -1), once,
  // so keyboard and screen reader users land in the app instead of on <body>.
  const prevStatus = useRef(status);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = status;
    if (status !== 'signedIn' || was === 'signedIn' || was === 'restoring') return;
    const id = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body) document.getElementById('main')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, [status]);
  if (mode === 'dev') return <>{children}</>;
  if (mode === 'broken')
    return (
      <AuthCard title={COPY.brokenTitle} note={null}>
        <p className="auth-card__text" role="alert">
          {COPY.brokenBody}
        </p>
      </AuthCard>
    );
  if (status === 'signedIn') return <>{children}</>;
  if (status === 'restoring' || status === 'exchanging') return <SigningInScreen />;
  if (status === 'error') return <SignInErrorScreen message={message} />;
  if (status === 'unreachable') return <SignInUnreachableScreen />;
  return <SignInFlow />;
}

/** The page the old Cognito Hosted UI sends the browser back to (`/auth/callback?code=...&state=...`). */
export function AuthCallbackPage() {
  const { mode, status, message, completeSignIn, reset } = useAuth();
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
  if (status === 'error')
    return (
      <SignInErrorScreen
        message={message}
        onRetry={() => {
          reset();
          navigate('/', { replace: true });
        }}
      />
    );
  return <SigningInScreen />;
}
