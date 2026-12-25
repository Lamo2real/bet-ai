import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { queryKeys } from '../../api/hooks';
import { aiKeys, type Analysis } from '../../api/ai';
import { ToastProvider } from '../../components/ui/Toast';
import { mockApi } from '../../components/features/testing/render';
import { demoRecommendation } from '../../components/features/testing/fixtures';
import RecommendationDetailPage from './RecommendationDetailPage';

afterEach(() => vi.unstubAllGlobals());

describe('RecommendationDetailPage', () => {
  it('leaves nothing of pick A behind when the person goes to pick B that is already loaded', async () => {
    mockApi({});
    const a = demoRecommendation({ id: 'rec-a' });
    const b = demoRecommendation({ id: 'rec-b', quote: { ...a.quote, odds: '9.90' } });
    const read: Analysis = {
      id: 'an-a', recommendationId: 'rec-a', kind: 'READ', provider: 'ANTHROPIC', modelId: 'm', modelName: 'Model',
      status: 'DONE', facts: [], inferences: [], answer: 'Words about pick A only.', hidden: 0, message: null,
      servedBy: null, reused: false, disclaimer: 'x', createdAtUtc: new Date().toISOString(), finishedAtUtc: null,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(queryKeys.recommendation('rec-a'), a);
    qc.setQueryData(queryKeys.recommendation('rec-b'), b);
    qc.setQueryData(aiKeys.list('rec-a'), [read]);
    qc.setQueryData(aiKeys.list('rec-b'), []);
    const router = createMemoryRouter([{ path: '/picks/:id', element: <RecommendationDetailPage /> }], {
      initialEntries: ['/picks/rec-a'],
    });
    render(
      <QueryClientProvider client={qc}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Words about pick A only.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A question typed about pick A' } });

    await act(() => router.navigate('/picks/rec-b'));

    expect(screen.queryByText('Words about pick A only.')).toBeNull();
    expect(screen.queryByText(/Price went (up|down) from/)).toBeNull();
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
