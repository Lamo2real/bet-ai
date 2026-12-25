import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { setMeta } from '../../../api/meta';
import { META_FIXTURE } from '../../../test/metaFixture';
import type { Analysis } from '../../../api/ai';
import { AiAnalystPanel, AI_DISCLAIMER } from './AiAnalystPanel';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const base: Analysis = {
  id: 'a1',
  recommendationId: 'rec-1',
  kind: 'READ',
  provider: 'ANTHROPIC',
  modelId: 'claude-fable-5-2',
  modelName: 'Claude Fable 5.2',
  status: 'PENDING',
  facts: [],
  inferences: [],
  answer: null,
  hidden: 0,
  message: null,
  servedBy: null,
  reused: false,
  disclaimer: AI_DISCLAIMER,
  createdAtUtc: new Date().toISOString(),
  finishedAtUtc: null,
};

const done: Analysis = {
  ...base,
  status: 'DONE',
  // The model's words say 2.10, the pick's own value is 2.24: the page shows 2.24 as the fact.
  facts: [{ key: 'odds', label: 'Odds', value: '2.24', text: 'The odds are 2.10.' }],
  inferences: ['The edge is small, so this pick could easily lose.'],
  answer: 'A careful pick with a small edge.',
  servedBy: 'claude-fable-5-2',
  finishedAtUtc: new Date().toISOString(),
};

function fakeApi(opts: { modelId: string | null; post?: () => Response; gets?: Analysis[]; history?: Analysis[] }) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      const url = new URL(input.url);
      const text = await input.text();
      calls.push({ method: input.method, path: url.pathname, body: text ? JSON.parse(text) : undefined });
      if (url.pathname === '/v1/ai/usage') return json({ enabled: true, modelId: opts.modelId, usedToday: 1, dailyLimit: 20 });
      if (url.pathname === '/v1/recommendations/rec-1/analysis' && input.method === 'GET') return json({ analyses: opts.history ?? [] });
      if (url.pathname === '/v1/recommendations/rec-1/analysis' && input.method === 'POST') return opts.post ? opts.post() : json(base, 202);
      if (url.pathname === '/v1/recommendations/rec-1/analysis/a1') {
        const list = opts.gets ?? [done];
        return json(list[Math.min(reads++, list.length - 1)]);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);
    }),
  );
  return calls;
}

function renderPanel(queries: { staleTime?: number } = {}) {
  setMeta(META_FIXTURE);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, ...queries }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AiAnalystPanel recId="rec-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('AiAnalystPanel', () => {
  it('always shows the disclaimer and sends a person without a model to the setting', async () => {
    fakeApi({ modelId: null });
    renderPanel();
    expect(screen.getByText(AI_DISCLAIMER)).toBeInTheDocument();
    const link = await screen.findByRole('link', { name: 'Choose one in Settings' });
    expect(link).toHaveAttribute('href', '/settings/picks/ai#leaf-picks-aiModel');
    expect(screen.queryByRole('button', { name: /Ask the AI/ })).toBeNull();
  });

  it('asks for a read, waits while it is written, then shows Fact apart from the AI guess', async () => {
    const calls = fakeApi({ modelId: 'claude-fable-5-2', gets: [base, done] });
    renderPanel();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ask the AI for a read' }));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ kind: 'READ' });
    const fact = await screen.findByText(/2\.24/, { selector: 'li' }, { timeout: 6000 });
    expect(fact).toHaveTextContent("Odds: 2.24 AI's note: The odds are 2.10.");
    const factBlock = fact.closest('.ai-answer__block') as HTMLElement;
    expect(within(factBlock).getByText('Fact')).toBeInTheDocument();
    const inference = screen.getByText('The edge is small, so this pick could easily lose.').closest('.ai-answer__block') as HTMLElement;
    expect(within(inference).getByText("AI's guess")).toBeInTheDocument();
    expect(screen.getByText('Answered by Claude Fable 5.2.')).toBeInTheDocument();
    // The disclaimer is shown once, at the top.
    expect(screen.getAllByText(new RegExp(AI_DISCLAIMER.replace(/\./g, '\\.')))).toHaveLength(1);
    expect(screen.getByText('The AI answered.')).toBeInTheDocument();
    // Nothing here can touch a bet.
    expect(calls.every((c) => !c.path.includes('/accept') && !c.path.includes('/reject') && !c.path.includes('/bets'))).toBe(true);
  }, 10_000);

  it('sends a question and warns not to type personal details', async () => {
    const calls = fakeApi({
      modelId: 'gpt-6.3-astra',
      post: () => json({ ...base, kind: 'QUESTION' }, 202),
      gets: [{ ...done, kind: 'QUESTION' }],
    });
    renderPanel();
    expect(await screen.findByText(/Do not type personal details/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Or ask a question about this pick'), 'What could make it lose?');
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ kind: 'QUESTION', question: 'What could make it lose?' }),
    );
    // The sent question is shown above its answer.
    expect(await screen.findByText('What could make it lose?', { selector: 'blockquote' })).toBeInTheDocument();
  });

  it('reads an old PENDING row from the list at once, so a finished answer is not missed', async () => {
    const old = { ...base, createdAtUtc: new Date(Date.now() - 10 * 60_000).toISOString() };
    fakeApi({ modelId: 'claude-fable-5-2', history: [old], gets: [done] });
    // As in the app: an answer stays fresh for 30 seconds.
    renderPanel({ staleTime: 30_000 });
    expect(await screen.findByText('A careful pick with a small edge.')).toBeInTheDocument();
  });

  it('ties an empty question error to the input', async () => {
    fakeApi({ modelId: 'gpt-6.3-astra' });
    renderPanel();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ask' }));
    const input = screen.getByLabelText('Or ask a question about this pick');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(/Type a question first\./);
  });

  it('shows the plain message when the daily limit is reached', async () => {
    fakeApi({
      modelId: 'claude-opus-5-5',
      post: () => json({ error: { code: 'AI_DAILY_LIMIT', message: 'You have used all your AI questions for today.' } }, 429),
    });
    renderPanel();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ask the AI for a read' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have used all your AI questions for today.');
  });
});
