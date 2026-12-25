import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockApi, mockViewport } from '../components/features/testing/render';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TopBar } from './TopBar';

afterEach(() => vi.unstubAllGlobals());

const note = (n: number, read: boolean) => ({
  id: `n${n}`,
  title: `Message ${n}`,
  body: 'Body',
  read,
  link: null,
  createdAtUtc: '2026-12-20T10:00:00Z',
});

describe('notifications in the top bar', () => {
  it('shows every unread one first, even beyond the newest 12', async () => {
    mockViewport(1440);
    // Newest first, as the server sends them: 14 read, then 15 older unread.
    const all = [...Array.from({ length: 14 }, (_, i) => note(i, true)), ...Array.from({ length: 15 }, (_, i) => note(100 + i, false))];
    mockApi({ 'GET /v1/notifications': () => ({ body: { notifications: all } }) });
    const router = createMemoryRouter([{ path: '/', element: <TopBar viewport="desktop" /> }]);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /15 unread/ }));
    expect(screen.getAllByRole('button', { name: 'Mark read' })).toHaveLength(15);
    expect(screen.getByText('Message 114')).toBeInTheDocument();
  });
});
