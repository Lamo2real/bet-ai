import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../components/ui/Toast';
import AdminPage from './AdminPage';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const user = (id: string, signInId: string, displayName: string, email: string, extra: Record<string, unknown> = {}) => ({
  id,
  signInId,
  displayName,
  email,
  role: 'USER',
  status: 'ACTIVE',
  createdAtUtc: '2026-12-02T00:00:00Z',
  lastSeenAtUtc: null,
  picksWaiting: 0,
  bets: 0,
  accounts: 1,
  ...extra,
});

interface Seen {
  calls: string[];
}

function mockApi(role: 'ADMIN' | 'USER', opts: { appUsers?: unknown[]; failSync?: boolean } = {}): Seen {
  const seen: Seen = { calls: [] };
  const appUsers = opts.appUsers ?? [
    user('u-admin', 'admin-sub', 'Boss', 'boss@example.test', { role: 'ADMIN' }),
    user('u-alice', 'alice-sub', 'Alice Example', 'alice@example.test', { lastSeenAtUtc: '2026-12-05T00:00:00Z' }),
    user('u-nina', 'nina-sub', 'Nina Example', 'nina@example.test'),
    user('u-off', 'off-sub', 'Olga Off', 'olga@example.test', { status: 'DISABLED' }),
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const req = typeof input === 'string' ? undefined : input;
      const url = new URL(typeof input === 'string' ? input : input.url);
      const method = req?.method ?? init?.method ?? 'GET';
      seen.calls.push(`${method} ${url.pathname}`);
      if (url.pathname === '/v1/me') return json({ id: 'me', displayName: 'me', email: null, authMode: 'cognito', role });
      if (url.pathname === '/v1/admin/identity/users') {
        return json({
          users: [
            { sub: 'admin-sub', email: 'boss@example.test', name: 'Boss', enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-01T00:00:00Z', isAdmin: true },
            { sub: 'alice-sub', email: 'alice@example.test', name: 'Alice Example', enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-02T00:00:00Z', isAdmin: false },
            { sub: 'nina-sub', email: 'nina@example.test', name: 'Nina Example', enabled: true, status: 'FORCE_CHANGE_PASSWORD', createdAtUtc: '2026-12-03T00:00:00Z', isAdmin: false },
            { sub: 'off-sub', email: 'olga@example.test', name: 'Olga Off', enabled: false, status: 'CONFIRMED', createdAtUtc: '2026-12-04T00:00:00Z', isAdmin: false },
          ],
        });
      }
      if (url.pathname === '/v1/admin/users/sync') {
        if (opts.failSync) return json({ error: { code: 'INTERNAL', message: 'x' } }, 500);
        return json({ users: appUsers });
      }
      if (url.pathname === '/v1/admin/users') return json({ users: appUsers });
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
  return seen;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <AdminPage />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AdminPage (People)', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('tells everyone but the administrator that this page is not for them, and asks for nothing', async () => {
    const seen = mockApi('USER');
    renderPage();
    expect(await screen.findByText('Only the administrator can see this page')).toBeInTheDocument();
    expect(screen.queryByText('boss@example.test')).toBeNull();
    expect(seen.calls.some((c) => c.includes('/admin/'))).toBe(false);
  });

  it('lists everyone with a name, an email and a status word', async () => {
    mockApi('ADMIN');
    renderPage();
    const list = await screen.findByRole('list', { name: 'People' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(within(list).getByText('Nina Example').closest('li')).toHaveTextContent('Invited');
    expect(within(list).getByText('Nina Example').closest('li')).toHaveTextContent('nina@example.test');
    expect(within(list).getByText('Alice Example').closest('li')).toHaveTextContent('Active');
    expect(within(list).getByText('Olga Off').closest('li')).toHaveTextContent('Turned off');
    expect(within(list).getByText('Boss').closest('li')).toHaveTextContent('Administrator');
  });

  it('searches by name or email and filters by status', async () => {
    mockApi('ADMIN');
    renderPage();
    const u = userEvent.setup();
    await screen.findByText('Nina Example');
    await u.type(screen.getByRole('searchbox', { name: 'Search people' }), 'olga');
    expect(screen.queryByText('Nina Example')).toBeNull();
    expect(screen.getByText('Olga Off')).toBeInTheDocument();
    await u.clear(screen.getByRole('searchbox', { name: 'Search people' }));
    await u.click(screen.getByRole('radio', { name: 'Invited' }));
    expect(screen.getByText('Nina Example')).toBeInTheDocument();
    expect(screen.queryByText('Alice Example')).toBeNull();
    await u.type(screen.getByRole('searchbox', { name: 'Search people' }), 'zzz');
    expect(screen.getByText('No one matches')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Show everyone' }));
    expect(screen.getByText('Alice Example')).toBeInTheDocument();
  });

  it('asks the server to catch up when a person has no row yet, and still lists them if that fails', async () => {
    const seen = mockApi('ADMIN', { appUsers: [user('u-admin', 'admin-sub', 'Boss', 'boss@example.test', { role: 'ADMIN' })], failSync: true });
    renderPage();
    expect(await screen.findByText('Nina Example')).toBeInTheDocument();
    expect(seen.calls).toContain('POST /v1/admin/users/sync');
  });

  it('opens the add sheet and explains mistakes before anything is sent', async () => {
    const seen = mockApi('ADMIN');
    renderPage();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Add person' }));
    const form = await screen.findByRole('form', { name: 'Add a person' });
    await u.click(within(form).getByRole('button', { name: 'Send welcome email' }));
    expect(await within(form).findByText('Enter their name.')).toBeInTheDocument();
    expect(within(form).getByText('Enter their email address.')).toBeInTheDocument();
    await u.type(within(form).getByLabelText('Name'), 'Kim Example');
    await u.type(within(form).getByLabelText('Email address'), 'kim@');
    await u.tab();
    expect(await within(form).findByText(/does not look like an email address/)).toBeInTheDocument();
    expect(seen.calls.some((c) => c.startsWith('POST /v1/admin/identity'))).toBe(false);
  });

  it('sends the name and the lower-cased email, then says what happened', async () => {
    const seen = mockApi('ADMIN');
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = fetchMock.getMockImplementation()! as (i: unknown, init?: unknown) => Promise<Response>;
    let posted: unknown = null;
    fetchMock.mockImplementation(async (input: Request | string, init?: RequestInit) => {
      const req = typeof input === 'string' ? undefined : input;
      const url = new URL(typeof input === 'string' ? input : input.url);
      if ((req?.method ?? init?.method) === 'POST' && url.pathname === '/v1/admin/identity/users') {
        posted = JSON.parse(req ? await req.clone().text() : String(init?.body));
        return json({ sub: 'kim-sub', email: 'kim@example.test', name: 'Kim Example', enabled: true, status: 'FORCE_CHANGE_PASSWORD', createdAtUtc: null, isAdmin: false }, 201);
      }
      return inner(input, init);
    });
    renderPage();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Add person' }));
    const form = await screen.findByRole('form', { name: 'Add a person' });
    await u.type(within(form).getByLabelText('Name'), '  Kim   Example ');
    await u.type(within(form).getByLabelText('Email address'), 'Kim@Example.test');
    await u.click(within(form).getByRole('button', { name: 'Send welcome email' }));
    await waitFor(() => expect(posted).toEqual({ name: 'Kim Example', email: 'kim@example.test' }));
    expect(await screen.findByText('Welcome email sent to Kim Example')).toBeInTheDocument();
    expect(seen.calls).toContain('GET /v1/admin/identity/users');
  });

  it('shows the server reason when the email is already taken', async () => {
    mockApi('ADMIN');
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const inner = fetchMock.getMockImplementation()! as (i: unknown, init?: unknown) => Promise<Response>;
    fetchMock.mockImplementation(async (input: Request | string, init?: RequestInit) => {
      const req = typeof input === 'string' ? undefined : input;
      const url = new URL(typeof input === 'string' ? input : input.url);
      if ((req?.method ?? init?.method) === 'POST' && url.pathname === '/v1/admin/identity/users') {
        return json({ error: { code: 'ALREADY_EXISTS', message: 'Someone with this email already has a sign-in.' } }, 409);
      }
      return inner(input, init);
    });
    renderPage();
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Add person' }));
    const form = await screen.findByRole('form', { name: 'Add a person' });
    await u.type(within(form).getByLabelText('Name'), 'Nina Again');
    await u.type(within(form).getByLabelText('Email address'), 'nina@example.test');
    await u.click(within(form).getByRole('button', { name: 'Send welcome email' }));
    expect(await within(form).findByText('Someone with this email already has a sign-in.')).toBeInTheDocument();
  });
});
