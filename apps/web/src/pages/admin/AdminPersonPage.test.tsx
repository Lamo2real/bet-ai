import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../components/ui/Toast';
import AdminPersonPage from './AdminPersonPage';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const nina = {
  id: 'u-nina',
  signInId: 'nina-sub',
  displayName: 'Nina Example',
  email: 'nina@example.test',
  role: 'USER',
  status: 'ACTIVE',
  createdAtUtc: '2026-12-02T00:00:00Z',
  lastSeenAtUtc: null,
  picksWaiting: 0,
  bets: 2,
  accounts: 1,
};

interface Rec {
  calls: { method: string; path: string; body: unknown }[];
  /** When set, the identity delete answers this once, then NOT_FOUND. */
  deleteFails: boolean;
}

function setup(): Rec {
  const rec: Rec = { calls: [], deleteFails: false };
  let removed = false;
  let name = 'Nina Example';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request, init?: RequestInit) => {
      const req = typeof input === 'string' ? undefined : input;
      const url = new URL(typeof input === 'string' ? input : input.url);
      const method = req?.method ?? init?.method ?? 'GET';
      const text = req ? await req.clone().text() : String(init?.body ?? '');
      rec.calls.push({ method, path: url.pathname, body: text ? JSON.parse(text) : null });
      const p = url.pathname;
      if (p === '/v1/me') return json({ id: 'me', displayName: 'Boss', email: null, authMode: 'cognito', role: 'ADMIN' });
      if (p === '/v1/admin/identity/users' && method === 'GET') {
        return json({
          users: removed
            ? [{ sub: 'nina-sub', email: 'nina@example.test', name, enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-02T00:00:00Z', isAdmin: false }]
            : [{ sub: 'nina-sub', email: 'nina@example.test', name, enabled: true, status: 'FORCE_CHANGE_PASSWORD', createdAtUtc: '2026-12-02T00:00:00Z', isAdmin: false }],
        });
      }
      if (p === '/v1/admin/users/sync' || p === '/v1/admin/users') return json({ users: [{ ...nina, displayName: name }] });
      if (p === '/v1/admin/identity/users/nina-sub' && method === 'PATCH') {
        name = (JSON.parse(text) as { name: string }).name;
        return json({ sub: 'nina-sub', name });
      }
      if (p === '/v1/admin/identity/users/nina-sub/resend') return new Response(null, { status: 204 });
      if (p === '/v1/admin/users/u-nina' && method === 'DELETE') {
        removed = true;
        return json({ ...nina, status: 'REMOVED', displayName: 'Removed user', email: null });
      }
      if (p === '/v1/admin/identity/users/nina-sub' && method === 'DELETE') {
        if (rec.deleteFails) {
          rec.deleteFails = false;
          return json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } }, 500);
        }
        return json({ error: { code: 'NOT_FOUND', message: 'We could not find that sign-in. It may already be gone.' } }, 404);
      }
      if (p === '/v1/admin/users/u-nina/settings') return json({ money: { globalStop: false } });
      if (/\/v1\/admin\/users\/u-nina\/(bets|picks|accounts|notifications)/.test(p)) return json({ bets: [], recommendations: [], accounts: [], notifications: [] });
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
  return rec;
}

function renderPerson() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/u-nina']}>
        <ToastProvider>
          <Routes>
            <Route path="/admin" element={<h1>All people</h1>} />
            <Route path="/admin/:id" element={<AdminPersonPage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AdminPersonPage', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('shows the name, the email and the status, and offers the right actions for an invited person', async () => {
    setup();
    renderPerson();
    expect(await screen.findByRole('heading', { name: 'Nina Example' })).toBeInTheDocument();
    expect(screen.getByText('nina@example.test')).toBeInTheDocument();
    expect(screen.getAllByText('Invited').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Send again to Nina Example' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn off Nina Example' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Nina Example' })).toBeInTheDocument();
  });

  it('renames in place: the new name shows at once and the sign-in is told', async () => {
    const rec = setup();
    renderPerson();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Rename Nina Example' }));
    const input = screen.getByLabelText('Name');
    await u.clear(input);
    await u.type(input, '  Nina   Renamed ');
    await u.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByRole('heading', { name: 'Nina Renamed' })).toBeInTheDocument();
    await waitFor(() => expect(rec.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ name: 'Nina Renamed' }));
  });

  it('refuses an empty name without calling anything', async () => {
    const rec = setup();
    renderPerson();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Rename Nina Example' }));
    await u.clear(screen.getByLabelText('Name'));
    await u.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Enter their name.')).toBeInTheDocument();
    expect(rec.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('sends the welcome email again', async () => {
    const rec = setup();
    renderPerson();
    await userEvent.click(await screen.findByRole('button', { name: 'Send again to Nina Example' }));
    expect(await screen.findByText('Welcome email sent again to Nina Example')).toBeInTheDocument();
    expect(rec.calls.some((c) => c.path.endsWith('/resend'))).toBe(true);
  });

  it('delete names the person, says what is kept, and finishes even when the sign-in is already gone', async () => {
    const rec = setup();
    renderPerson();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Delete Nina Example' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete Nina Example?' });
    expect(dialog).toHaveTextContent('nina@example.test');
    expect(dialog).toHaveTextContent('What is kept: their bets and the audit trail');
    expect(dialog).toHaveTextContent('cannot be undone');
    await u.click(within(dialog).getByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByRole('heading', { name: 'All people' })).toBeInTheDocument();
    const order = rec.calls.filter((c) => c.method === 'DELETE').map((c) => c.path);
    expect(order).toEqual(['/v1/admin/users/u-nina', '/v1/admin/identity/users/nina-sub']);
  });

  it('a failed sign-in deletion is explained and can be repeated', async () => {
    const rec = setup();
    rec.deleteFails = true;
    renderPerson();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Delete Nina Example' }));
    await u.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByText('That did not finish. Press Delete again to finish it.')).toBeInTheDocument();
  });
});
