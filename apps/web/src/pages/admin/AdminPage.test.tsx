import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../components/ui/Toast';
import AdminPage from './AdminPage';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function mockApi(role: 'ADMIN' | 'USER') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request | string) => {
      const url = new URL(typeof input === 'string' ? input : input.url);
      if (url.pathname === '/v1/me') {
        return json({ id: 'me', displayName: 'me', email: null, authMode: 'cognito', role });
      }
      if (url.pathname === '/v1/admin/identity/users') {
        return json({
          users: [
            { sub: 'admin-sub', email: 'boss@example.test', enabled: true, status: 'CONFIRMED', createdAtUtc: '2026-12-01T00:00:00Z', isAdmin: true },
            { sub: 'alice-sub', email: 'alice@example.test', enabled: true, status: 'FORCE_CHANGE_PASSWORD', createdAtUtc: '2026-12-02T00:00:00Z', isAdmin: false },
          ],
        });
      }
      if (url.pathname === '/v1/admin/users') return json({ users: [] });
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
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

describe('AdminPage', () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.unstubAllGlobals());

  it('tells everyone but the administrator that this page is not for them', async () => {
    mockApi('USER');
    renderPage();
    expect(await screen.findByText('Only the administrator can see this page')).toBeInTheDocument();
    expect(screen.queryByText('boss@example.test')).toBeNull();
  });

  it('shows the people to the administrator, never offering to change the administrator', async () => {
    mockApi('ADMIN');
    renderPage();
    expect(await screen.findByText('alice@example.test')).toBeInTheDocument();
    expect(screen.getByText('Invite sent')).toBeInTheDocument();
    expect(screen.getByText('Administrator')).toBeInTheDocument();
    const boss = screen.getByText('boss@example.test').closest('li')!;
    expect(boss.querySelector('button')).toBeNull();
    const alice = screen.getByText('alice@example.test').closest('li')!;
    expect(alice).toHaveTextContent('Send invite again');
    expect(alice).toHaveTextContent('Remove');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send invite' })).toBeInTheDocument());
  });

  it('checks the email before sending an invite', async () => {
    mockApi('ADMIN');
    renderPage();
    const user = (await import('@testing-library/user-event')).default;
    await user.click(await screen.findByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText('Enter an email address, for example name@example.com.')).toBeInTheDocument();
  });
});
