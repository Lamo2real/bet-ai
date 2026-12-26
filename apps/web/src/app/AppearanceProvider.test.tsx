/** A shared browser: a person's own picture and look belong to that person only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createQueryClient } from './App';
import { AppearanceProvider, DEFAULT_APPEARANCE } from './AppearanceProvider';
import { SessionCleanup } from './SessionCleanup';
import { setAuthTokenProvider, setUnauthorizedHandler } from '../api/client';
import { AuthProvider, useAuth, type AuthContextValue } from '../auth/AuthProvider';
import type { CognitoConfig } from '../auth/config';
import { AuthSession } from '../auth/session';
import { loadCustomBackground, saveCustomBackground, setPictureOwner } from '../components/background/customBackground';
import { BackgroundPicker } from '../components/settings/BackgroundPicker';
import {
  clearColorBackground,
  DEFAULT_COLOR_BACKGROUND,
  saveColorBackground,
  useColorBackground,
} from '../components/background/colorBackground';
import { useDimOverride } from '../components/background/useCustomPicture';
import { COLOR_BG_KEY, DIM_OVERRIDE_KEY, NOTICE_DISMISSED_KEY, useChoice, writeChoice } from '../components/background/personChoices';
import { ToastProvider } from '../components/ui/Toast';
import { mockApi } from '../components/features/testing/render';

const store = vi.hoisted(() => new Map<string, unknown>());
/** Keys that cannot be written, as on a full disk. */
const full = vi.hoisted(() => new Set<string>());
vi.mock('idb-keyval', () => ({
  get: async (k: string) => store.get(k),
  set: async (k: string, v: unknown) => {
    if (full.has(k)) throw new Error('storage is full');
    store.set(k, v);
  },
  update: async (k: string, change: (old: unknown) => unknown) => void store.set(k, change(store.get(k))),
  del: async (k: string) => void store.delete(k),
}));
vi.mock('../components/settings/editor', () => ({ useEditor: () => ({ request: vi.fn(), preview: vi.fn() }) }));

const config: CognitoConfig = {
  mode: 'cognito',
  region: 'eu-north-1',
  userPoolId: 'p',
  clientId: 'client123',
  hostedDomain: '',
  redirectUri: 'https://app.example.test/auth/callback',
  logoutUri: 'https://app.example.test/',
};

beforeEach(() => {
  store.clear();
  full.clear();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close: () => {} }));
  let n = 0;
  URL.createObjectURL = vi.fn((b: Blob) => `blob:${(b as File).name}-${++n}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
  setPictureOwner(null);
  window.sessionStorage.clear();
  window.localStorage.clear();
  setAuthTokenProvider(null);
  setUnauthorizedHandler(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function start() {
  const who = { id: 'person-a' };
  mockApi({
    'GET /v1/me': () => ({ body: { id: who.id } }),
    'GET /v1/settings': () => ({ body: { appearance: { ...DEFAULT_APPEARANCE, background: 'CUSTOM', textScale: 130 } } }),
  });
  const storage = new Map<string, string>();
  const session = new AuthSession(config, {
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => void storage.set(k, v),
      removeItem: (k) => void storage.delete(k),
    },
    redirect: vi.fn(),
  });
  let auth!: AuthContextValue;
  function Page() {
    auth = useAuth();
    return auth.status === 'signedIn' ? <BackgroundPicker {...({ value: 'CUSTOM' } as Parameters<typeof BackgroundPicker>[0])} /> : <p>Signed out screen</p>;
  }
  const view = render(
    <AuthProvider config={config} session={session}>
      <QueryClientProvider client={createQueryClient()}>
        <ToastProvider>
          <AppearanceProvider>
            <SessionCleanup />
            <Page />
          </AppearanceProvider>
        </ToastProvider>
      </QueryClientProvider>
    </AuthProvider>,
  );
  return {
    signIn: (id: string) => {
      who.id = id;
      act(() => auth.adoptTokens({ accessToken: id, expiresIn: 3600, refreshToken: id }));
    },
    signOut: () => act(() => auth.signOut()),
    shown: () => view.container.querySelector('.bg__image')?.getAttribute('src') ?? null,
  };
}

const textScale = () => document.documentElement.dataset.textScale;
const photo = (name: string) => new File(['x'], name, { type: 'image/png' });

describe('a shared browser', () => {
  it('shows a picture and a look to their owner only, and keeps them for the next visit', async () => {
    const app = start();
    app.signIn('person-a');
    await waitFor(() => expect(textScale()).toBe('130'));
    await waitFor(() => expect(window.sessionStorage.getItem('bet-ai:appearance-owner')).toBe('person-a'));
    await act(() => saveCustomBackground(photo('a.png')));
    await waitFor(() => expect(app.shown()).toContain('a.png'));
    expect(screen.getByText('Your own picture')).toBeInTheDocument();

    app.signOut();
    expect(app.shown()).toBeNull();
    expect(textScale()).toBe('100');
    expect(document.documentElement.dataset.background).toBe('stripes');

    app.signIn('person-b');
    await waitFor(() => expect(window.sessionStorage.getItem('bet-ai:appearance-owner')).toBe('person-b'));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(app.shown()).toBeNull();
    expect(screen.queryByText('Your own picture')).toBeNull();

    app.signOut();
    app.signIn('person-a');
    await waitFor(() => expect(app.shown()).toContain('a.png'));
    expect(screen.getByText('Your own picture')).toBeInTheDocument();
  });

  it('gives a picture from before the update to the first person who signs in, and to nobody else', async () => {
    store.set('bg-custom', photo('old.png'));
    const app = start();
    expect(app.shown()).toBeNull();
    app.signIn('person-a');
    await waitFor(() => expect(app.shown()).toContain('old.png'));
    expect(store.has('bg-custom')).toBe(false);
    expect(store.has('bg-custom:person-a')).toBe(true);

    app.signOut();
    app.signIn('person-b');
    await waitFor(() => expect(window.sessionStorage.getItem('bet-ai:appearance-owner')).toBe('person-b'));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(app.shown()).toBeNull();
    expect(store.has('bg-custom:person-b')).toBe(false);
  });

  it('a reload that is still signing back in shows that person their own look', () => {
    window.localStorage.setItem('bet-ai:appearance:person-a', JSON.stringify({ ...DEFAULT_APPEARANCE, textScale: 130 }));
    window.sessionStorage.setItem('bet-ai:appearance-owner', 'person-a');
    window.sessionStorage.setItem('betai.auth.refresh', 'r');
    mockApi({});
    const session = new AuthSession(config, { fetch: () => new Promise<Response>(() => {}), redirect: vi.fn() });
    render(
      <AuthProvider config={config} session={session}>
        <QueryClientProvider client={createQueryClient()}>
          <AppearanceProvider>page</AppearanceProvider>
        </QueryClientProvider>
      </AuthProvider>,
    );
    expect(textScale()).toBe('130');
  });
});

describe('the picture from before the update', () => {
  it('is claimed at sign-in, even by a person who never looks at it', async () => {
    store.set('bg-custom', photo('old.png'));
    setPictureOwner('person-a');
    await waitFor(() => expect(store.has('bg-custom:person-a')).toBe(true));
    expect(store.has('bg-custom')).toBe(false);
  });

  it('waits for the first person when it cannot be moved, and never goes to the next one', async () => {
    store.set('bg-custom', photo('old.png'));
    full.add('bg-custom:person-a');
    setPictureOwner('person-a');
    expect(await loadCustomBackground()).toBeNull();

    setPictureOwner('person-b');
    expect(await loadCustomBackground()).toBeNull();
    expect(store.has('bg-custom:person-b')).toBe(false);
    expect(store.has('bg-custom')).toBe(true);

    full.clear();
    setPictureOwner('person-a');
    expect(((await loadCustomBackground()) as File).name).toBe('old.png');
  });
});

describe('background choices on a shared browser', () => {
  const ocean = { colors: ['#0f2a5c', '#0e7490'], angle: 160 };

  function Choices() {
    const colors = useColorBackground();
    const [override] = useDimOverride();
    const dismissed = useChoice(NOTICE_DISMISSED_KEY) === '1';
    return <p data-testid="choices">{`${colors.colors.join(',')} ${override} ${dismissed}`}</p>;
  }
  const shown = () => screen.getByTestId('choices').textContent;
  const defaults = `${DEFAULT_COLOR_BACKGROUND.colors.join(',')} false false`;
  const chosen = `${ocean.colors.join(',')} true true`;
  const as = (id: string | null) => act(() => setPictureOwner(id));

  it('keeps colours, the darkening choice and the closed notice with their owner', () => {
    render(<Choices />);
    as('person-a');
    act(() => {
      saveColorBackground(ocean);
      writeChoice(DIM_OVERRIDE_KEY, '1');
      writeChoice(NOTICE_DISMISSED_KEY, '1');
    });
    expect(shown()).toBe(chosen);
    as(null);
    expect(shown()).toBe(defaults);
    as('person-b');
    expect(shown()).toBe(defaults);
    act(() => clearColorBackground());
    as('person-a');
    expect(shown()).toBe(chosen);
  });

  it('gives choices from before the update to the first person who signs in, and to nobody else', () => {
    window.localStorage.setItem(COLOR_BG_KEY, JSON.stringify(ocean));
    window.localStorage.setItem(DIM_OVERRIDE_KEY, '1');
    window.localStorage.setItem(NOTICE_DISMISSED_KEY, '1');
    render(<Choices />);
    expect(shown()).toBe(defaults);
    as('person-a');
    expect(shown()).toBe(chosen);
    expect(window.localStorage.getItem(COLOR_BG_KEY)).toBeNull();
    as(null);
    as('person-b');
    expect(shown()).toBe(defaults);
  });

  it('says so when colours are picked before we know who the person is', () => {
    const onError = vi.fn();
    render(<BackgroundPicker {...({ value: 'STRIPES', onError } as unknown as Parameters<typeof BackgroundPicker>[0])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use the Ocean colours' }));
    expect(onError).toHaveBeenCalledWith("We can't save your colours yet. Try again in a moment.");
  });

  it('keeps an old choice for the first person when it cannot be copied', () => {
    window.localStorage.setItem(DIM_OVERRIDE_KEY, '1');
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (k === `${DIM_OVERRIDE_KEY}:person-a`) throw new Error('storage is full');
      real.call(this, k, v);
    });
    render(<Choices />);
    as('person-a');
    spy.mockRestore();
    as('person-b');
    expect(shown()).toBe(defaults);
    expect(window.localStorage.getItem(DIM_OVERRIDE_KEY)).toBe('1');
    as('person-a');
    expect(shown()).toContain(' true ');
  });
});
