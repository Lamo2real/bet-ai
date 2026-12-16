import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { MetaProvider } from '../../api/meta';
import { META_FIXTURE } from '../../test/metaFixture';
import { ToastProvider } from '../../components/ui/Toast';
import AdminAiPage, { keyStatusText } from './AdminAiPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const FAKE_KEY = 'test-key-not-real-000000000000wxyz';

function fakeApi(role: 'ADMIN' | 'USER' = 'ADMIN') {
  const calls: { method: string; path: string; body: unknown }[] = [];
  let anthropic = { provider: 'ANTHROPIC', set: false, last4: null as string | null, updatedAtUtc: null as string | null };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      const url = new URL(input.url);
      const text = await input.text();
      calls.push({ method: input.method, path: url.pathname, body: text ? JSON.parse(text) : undefined });
      if (url.pathname === '/v1/meta') return json(META_FIXTURE);
      if (url.pathname === '/v1/me') return json({ id: 'me', displayName: 'me', email: null, authMode: 'cognito', role });
      if (url.pathname === '/v1/admin/ai-keys') {
        return json({ keys: [anthropic, { provider: 'OPENAI', set: true, last4: '9k2Q', updatedAtUtc: '2026-12-15T10:00:00Z' }] });
      }
      if (url.pathname === '/v1/admin/ai-keys/anthropic' && input.method === 'POST') {
        anthropic = { ...anthropic, set: true, last4: 'wxyz', updatedAtUtc: new Date().toISOString() };
        return json(anthropic);
      }
      if (url.pathname === '/v1/admin/ai/limits') {
        return json({ dailyPerPerson: 20, monthlyTotal: 300, usedToday: 2, usedThisMonth: 14, byModelThisMonth: [], updatedAtUtc: '2026-12-01T00:00:00Z' });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
  return calls;
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MetaProvider>
        <MemoryRouter>
          <ToastProvider>
            <AdminAiPage />
          </ToastProvider>
        </MemoryRouter>
      </MetaProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('AdminAiPage', () => {
  it('only ever says set (ending 1234) or not set', () => {
    expect(keyStatusText(undefined)).toBe('Not set');
    expect(keyStatusText({ set: false, last4: null })).toBe('Not set');
    expect(keyStatusText({ set: true, last4: '1234' })).toBe('Set (ending 1234)');
  });

  it('is for the administrator only', async () => {
    fakeApi('USER');
    renderPage();
    expect(await screen.findByText('Only the administrator can see this page')).toBeInTheDocument();
  });

  it('saves a key through the keys function, clears the box and never shows the key', async () => {
    const calls = fakeApi();
    renderPage();
    expect(await screen.findByText('Set (ending 9k2Q)')).toBeInTheDocument();
    expect(screen.getByText('Not set')).toBeInTheDocument();
    const box = screen.getByLabelText('Anthropic (Claude) key') as HTMLInputElement;
    expect(box.type).toBe('password');
    const user = userEvent.setup();
    await user.type(box, FAKE_KEY);
    await user.click(screen.getAllByRole('button', { name: 'Save key' })[0]!);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/v1/admin/ai-keys/anthropic')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ key: FAKE_KEY });
    await waitFor(() => expect(box.value).toBe(''));
    expect(await screen.findAllByText('Set (ending wxyz)')).not.toHaveLength(0);
    expect(document.body.textContent).not.toContain(FAKE_KEY);
  });

  it('shows the limits and how much was used', async () => {
    fakeApi();
    renderPage();
    expect(await screen.findByText('Used today: 2. Used this month: 14 of 300.')).toBeInTheDocument();
    expect(screen.getByLabelText('Questions per person per day')).toHaveValue(20);
  });

  it('marks the field that is wrong, not the other one', async () => {
    const calls = fakeApi();
    renderPage();
    const daily = await screen.findByLabelText('Questions per person per day');
    const user = userEvent.setup();
    await user.clear(daily);
    await user.type(daily, '900');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(daily).toHaveAttribute('aria-invalid', 'true');
    expect(daily).toHaveAccessibleDescription(/Use a whole number from 0 to 500\./);
    expect(screen.getByLabelText('Questions per month, everyone together')).not.toHaveAttribute('aria-invalid');
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
});
