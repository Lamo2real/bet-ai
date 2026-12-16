import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { SLOW_TEXT, SlowNote, StaleNotice, formatHourMinute, isStale } from './QueryState';
import { LoadingCards } from './Page';

function renderQ(ui: ReactElement) {
  // useTimeZone reads the settings query; keep it pending so the default zone is used.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SlowNote', () => {
  it('says the server may be waking up after about 4 s, inside a status region', () => {
    vi.useFakeTimers();
    renderQ(<SlowNote pending label="Loading things" />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading things');
    act(() => {
      vi.advanceTimersByTime(4_100);
    });
    expect(screen.getByRole('status')).toHaveTextContent(SLOW_TEXT);
    expect(SLOW_TEXT).toBe('Still loading. The server can take up to 20 seconds to wake up.');
  });

  it('LoadingCards carries it, so every page that loads with cards says it', () => {
    vi.useFakeTimers();
    renderQ(<LoadingCards label="Loading picks" />);
    act(() => {
      vi.advanceTimersByTime(4_100);
    });
    expect(screen.getByRole('status')).toHaveTextContent(SLOW_TEXT);
  });

  it('renders nothing once loading is over', () => {
    const { container } = renderQ(<SlowNote pending={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('StaleNotice', () => {
  const at = Date.parse('2026-12-16T13:05:00Z');

  it('shows nothing while the data is fresh, or when there is no data at all (the full error shows then)', () => {
    const refetch = vi.fn();
    const { container } = renderQ(
      <StaleNotice
        queries={[
          { isError: false, isFetching: false, data: [1], dataUpdatedAt: at, refetch },
          { isError: true, isFetching: false, data: undefined, dataUpdatedAt: 0, refetch },
        ]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('keeps the data and says when it is from, with Try again', async () => {
    const refetch = vi.fn();
    renderQ(<StaleNotice queries={[{ isError: true, isFetching: false, data: [1], dataUpdatedAt: at, refetch }]} />);
    const status = screen.getByRole('status');
    // 13:05 UTC is 14:05 in Stockholm (the default zone).
    expect(status).toHaveTextContent("Couldn't refresh. Showing what we had at 14:05.");
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('isStale and formatHourMinute', () => {
    expect(isStale({ isError: true, data: [] })).toBe(true);
    expect(isStale({ isError: true, data: undefined })).toBe(false);
    expect(isStale({ isError: false, data: [] })).toBe(false);
    expect(formatHourMinute(at, 'UTC')).toBe('13:05');
  });
});
