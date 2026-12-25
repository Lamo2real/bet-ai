import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { RecommendationCard } from './RecommendationCard';
import { resetDeclines } from './declineStore';
import { demoBet, demoOverview, demoRecommendation } from '../testing/fixtures';
import { mockApi, renderWithProviders, type RecordedCall } from '../testing/render';
import { isModalOverlayOpen } from '../../../lib/motion/useModalOverlayFlag';
import { SENDING_POLL_FOR_MS } from '../../../api/hooks';
import { setMeta } from '../../../api/meta';
import { META_FIXTURE } from '../../../test/metaFixture';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// The settings links name their page from the settings tree, which needs the app constants.
beforeAll(() => setMeta(META_FIXTURE));
afterAll(() => setMeta(null));

afterEach(() => {
  resetDeclines();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(accept?: (call: RecordedCall) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>) {
  const api = mockApi({
    'GET /v1/overview': () => ({ body: demoOverview() }),
    'POST /v1/recommendations/rec-demo-1/accept': accept ?? (() => ({ body: {} })),
    'POST /v1/recommendations/rec-demo-1/reject': () => ({ body: { ok: true } }),
  });
  renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
  return api;
}

const acceptCalls = (calls: RecordedCall[]) => calls.filter((c) => c.method === 'POST' && c.path.endsWith('/accept'));

async function openAndConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /accept bet/i }));
  const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
  await user.click(within(sheet).getByRole('button', { name: 'Yes, place paper bet' }));
}

describe('RecommendationCard', () => {
  it('says in plain words why the stake has its size, and keeps the formula in Model details', () => {
    mockApi({ 'GET /v1/overview': () => ({ body: demoOverview() }) });
    renderWithProviders(
      <RecommendationCard
        rec={{
          ...demoRecommendation(),
          stakeExplanation: 'Quarter Kelly: 3.5% of bankroll, cut to the 1% cap',
          stakeCappedBy: 'BANKROLL_PERCENT',
        }}
      />,
    );
    const card = screen.getByRole('article', { name: /Alex Demoson/ });
    const line = within(card).getByTestId('stake-hint');
    expect(line).toHaveTextContent('Capped at the share of your money one bet may use');
    // It sits in the Stake block, right under the Stake figure.
    expect(line.closest('div')).toHaveTextContent(/Stake.*EUR 5\.00/);
    // The formula is in Model details, not on the card face.
    const details = within(card).getByText('How the stake was sized').closest('div')!;
    expect(details).toHaveTextContent('Quarter Kelly: 3.5% of bankroll, cut to the 1% cap');
  });

  it('shows no sizing line for older picks without one', () => {
    setup();
    expect(screen.queryByTestId('stake-hint')).toBeNull();
  });

  it('shows every field the brief asks for', () => {
    setup();
    const card = screen.getByRole('article', { name: /Alex Demoson/ });
    const c = within(card);
    expect(c.getByText('Demo League')).toBeInTheDocument();
    expect(c.getByText('Northbridge FC vs Eastport United')).toBeInTheDocument();
    expect(c.getByText(/Kick-off/)).toHaveTextContent(/\(in 1 h 1\d min\)/);
    // The role changes, so both are shown: where he usually plays and where he plays in this match.
    expect(c.getByText('Usually').closest('.rec-card__pos')).toHaveTextContent('Centre-back');
    expect(c.getByText('This match').closest('.rec-card__pos')).toHaveTextContent('Striker');
    expect(c.getAllByText('Our guess')[0]!.closest('.rec-card__role')).not.toBeNull(); // INFERRED certainty, word + icon
    expect(c.getByText('Centre-back moved up front because two strikers are injured.')).toBeInTheDocument();
    expect(c.getByText('Over 0.5 shots on target')).toBeInTheDocument();
    expect(c.getByText(/Odds at DemoBook Alpha/)).toBeInTheDocument();
    expect(c.getByText('5.00')).toBeInTheDocument();
    expect(c.getByText('+40%').closest('p')).toHaveTextContent(/^\+40% expected return/);
    expect(c.getByText('EUR 5.00')).toBeInTheDocument();
    expect(c.getByText('EUR 25.00')).toBeInTheDocument();
    // One caption for both figures.
    expect(c.getAllByText('Estimates until you accept')).toHaveLength(1);
    // The bet is named once, with no subtitle that repeats it.
    expect(c.queryByText(/Shots on target · line/)).toBeNull();
    expect(c.getByText(/Odds checked 2 min ago/)).toBeInTheDocument();
    expect(c.getByText(/Expires in 30 min/)).toBeInTheDocument();
    expect(c.getAllByText('Paper')[0]!.closest('.rec-card__chips')).not.toBeNull();
    expect(c.getAllByText('Demo')[0]!.closest('.rec-card__chips')).not.toBeNull();
    expect(c.getByRole('button', { name: /accept bet/i })).toBeEnabled();
    expect(c.getByRole('button', { name: /don't bet/i })).toBeEnabled();
    for (const name of ['Why we picked this', 'What could go wrong', 'The numbers', 'Model details']) {
      expect(c.getByRole('button', { name: new RegExp(name) })).toHaveAttribute('aria-expanded', 'false');
    }
  });

  it('shows chance of winning and confidence as separate, labelled values', () => {
    setup();
    // One price scale: our estimate and the bookmaker's chance on the same ruler, with the gap in words.
    const scale = screen.getByRole('img', { name: /^Chance it wins, from 0 to 100 percent/ });
    expect(scale).toHaveAccessibleName('Chance it wins, from 0 to 100 percent. The price says 20%. Our estimate 28%. Our chance is 8 points higher');
    // The figures are printed too, each next to its label.
    const legend = scale.closest('.price-instrument')!;
    expect(within(legend as HTMLElement).getByText('Chance it wins (our estimate)').closest('div')).toHaveTextContent('28% (about 1 in 4)');
    expect(within(legend as HTMLElement).getByText("Bookmaker's price implies").closest('div')).toHaveTextContent('20% (about 1 in 5)');
    expect(within(legend as HTMLElement).getByText('Our chance is 8 points higher')).toBeInTheDocument();
    const confidence = screen.getByRole('meter', { name: 'Confidence' });
    expect(confidence).toHaveAttribute('aria-valuetext', '91/100');
    expect(screen.getByText('91/100')).toBeInTheDocument();
    // What confidence is not lives behind its "?" (the glossary), not on every card.
    expect(screen.queryByText(/It is not the chance of winning/)).toBeNull();
  });

  it('ACCEPT: a definite answer from Check again unlocks the card after "not sure yet"', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setup(() =>
      (attempt += 1) === 1
        ? { status: 500, body: { error: { code: 'INTERNAL', message: 'Boom.' } } }
        : { body: { outcome: 'BLOCKED', code: 'EXPIRED', reason: 'This pick ran out of time.' } },
    );
    const acceptButton = () => screen.getByRole('button', { name: /accept bet/i, hidden: true });
    await openAndConfirm(user);
    await user.click(await screen.findByRole('button', { name: 'Check again' }));
    await screen.findByText('This pick ran out of time.');
    await waitFor(() => expect(acceptButton()).toBeEnabled());
  });

  it('ACCEPT: the sheet is built on the first click, covers in-view glass while open, and each opening is a new attempt', async () => {
    const user = userEvent.setup();
    const api = setup(() => ({ status: 409, body: { error: { code: 'CONFLICT', message: 'Not this time.' } } }));
    // No card pays for a closed sheet: nothing of it exists before ACCEPT BET.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isModalOverlayOpen()).toBe(false);

    await openAndConfirm(user);
    expect(isModalOverlayOpen()).toBe(true);
    const sheet = await screen.findByRole('dialog', { name: 'This bet was not placed' });
    // The sheet's own Close button (the header X carries the same name).
    await user.click(within(sheet).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(isModalOverlayOpen()).toBe(false);

    // Opening again starts at the confirm step with a fresh key.
    await openAndConfirm(user);
    await screen.findByRole('dialog', { name: 'This bet was not placed' });
    const keys = acceptCalls(api.calls).map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(UUID);
    expect(keys[1]).toMatch(UUID);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('ACCEPT: the open sheet stays when the pick changes status or runs out of time behind it', async () => {
    const user = userEvent.setup();
    mockApi({ 'GET /v1/overview': () => ({ body: demoOverview() }) });
    const rec = demoRecommendation();
    let setRec: (next: typeof rec) => void = () => undefined;
    function Harness() {
      const [current, set] = useState(rec);
      setRec = set;
      return <RecommendationCard rec={current} />;
    }
    renderWithProviders(<Harness />);
    await user.click(screen.getByRole('button', { name: /accept bet/i }));
    await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    // A refetch brings the pick back as no longer waiting, and past its expiry: the card swaps its
    // buttons for a note, but the sheet (and whatever result it shows) stays where it is.
    const later = { ...rec, status: 'EXPIRED' as const, expiresAtUtc: new Date(Date.now() - 60_000).toISOString() };
    act(() => setRec(later));
    expect(screen.queryByRole('button', { name: /accept bet/i })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Place this paper bet?' })).toBeInTheDocument();
  });

  it('ACCEPT: confirms in plain words, shows the check, then Paper bet placed', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const api = setup(async () => {
      await gate;
      return { body: { outcome: 'SUBMITTED', betIntent: demoBet() } };
    });

    await user.click(screen.getByRole('button', { name: /accept bet/i }));
    const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    // One line says whose money it is; the table carries the exact terms.
    expect(sheet).toHaveTextContent('Paper bet. No real money is used.');
    const summary = sheet.querySelector('.accept-summary') as HTMLElement;
    expect(summary).toHaveTextContent('The betAlex Demoson: Over 0.5 shots on target');
    expect(summary).toHaveTextContent('BookmakerDemoBook Alpha');
    expect(summary).toHaveTextContent('Odds5.00');
    expect(summary).toHaveTextContent('StakeEUR 5.00');
    expect(summary).toHaveTextContent('Pays back if it winsEUR 25.00');
    // The price re-check and the safer gambling note stay.
    expect(sheet).toHaveTextContent('Before placing it, we check the price and your limits again.');
    await user.click(within(sheet).getByRole('button', { name: 'Yes, place paper bet' }));

    expect(await screen.findByRole('dialog', { name: 'Checking the price again...' })).toBeInTheDocument();
    release();
    expect(await screen.findByRole('dialog', { name: 'Paper bet placed' })).toBeInTheDocument();

    const [call] = acceptCalls(api.calls);
    const body = call!.body as { idempotencyKey: string; seenOdds: string; seenStake: { amount: string } };
    expect(body.idempotencyKey).toMatch(UUID);
    expect(body.seenOdds).toBe('5.00');
    expect(body.seenStake).toEqual({ amount: '5.00', currency: 'EUR' });
  });

  it('ACCEPT: the card and the sheet show the same pays-back amount (5.45 at 2.24 is EUR 12.21)', async () => {
    const user = userEvent.setup();
    mockApi({ 'GET /v1/overview': () => ({ body: demoOverview() }) });
    const rec = demoRecommendation({
      quote: { ...demoRecommendation().quote, odds: '2.24' },
      proposedStake: { amount: '5.45', currency: 'EUR' },
      // What the server sends: fmt_money(5.45 x 2.24), ROUND_HALF_EVEN.
      potentialReturn: { amount: '12.21', currency: 'EUR' },
    });
    renderWithProviders(<RecommendationCard rec={rec} />);
    const card = screen.getByRole('article', { name: /Alex Demoson/ });
    expect(within(card).getByText('Pays back if it wins').closest('div')).toHaveTextContent('EUR 12.21');
    await user.click(within(card).getByRole('button', { name: /accept bet/i }));
    const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    const summary = sheet.querySelector('.accept-summary') as HTMLElement;
    expect(summary).toHaveTextContent('Pays back if it winsEUR 12.21');
  });

  it('ACCEPT: new terms after a price change are worked out with the same rounding as the server', async () => {
    const user = userEvent.setup();
    setup(() => ({ body: { outcome: 'NEEDS_REAPPROVAL', reason: 'The odds changed.', newOdds: '2.24', newStake: { amount: '5.45', currency: 'EUR' } } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'The price changed. Still want it?' });
    const row = within(within(sheet).getByRole('table')).getByRole('row', { name: /Pays back if it wins/ });
    expect(row).toHaveTextContent('EUR 25.00');
    expect(row).toHaveTextContent('EUR 12.21');
    expect(sheet).toHaveTextContent('Paper bet. No real money is used.');
  });

  it('ACCEPT: NEEDS_REAPPROVAL shows old vs new and asks again with a new key', async () => {
    const user = userEvent.setup();
    let n = 0;
    const api = setup(() => {
      n += 1;
      return n === 1
        ? {
            body: {
              outcome: 'NEEDS_REAPPROVAL',
              // As the API words it: the reason already ends with "Nothing was placed."
              reason: 'The odds dropped from 5.00 to 4.40. Nothing was placed.',
              newOdds: '4.40',
              newStake: null,
            },
          }
        : { body: { outcome: 'SUBMITTED', betIntent: demoBet({ acceptedOdds: '4.40', requestedOdds: '4.40' }) } };
    });

    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'The price changed. Still want it?' });
    expect(sheet).toHaveTextContent('The odds dropped from 5.00 to 4.40. Nothing was placed.');
    // Said once, not twice (the web no longer adds its own copy in front).
    expect(sheet.textContent?.match(/Nothing was placed\./g)).toHaveLength(1);
    const table = within(sheet).getByRole('table');
    expect(within(table).getByRole('row', { name: /Odds 5.00 4.40/ })).toBeInTheDocument();

    // The confirm is in place from the first frame and takes a click once the new figures have landed.
    const confirm = within(sheet).getByRole('button', { name: 'Yes, at the new price' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    expect(await screen.findByRole('dialog', { name: 'Paper bet placed' })).toBeInTheDocument();

    const calls = acceptCalls(api.calls);
    expect(calls).toHaveLength(2);
    const first = calls[0]!.body as { idempotencyKey: string };
    const second = calls[1]!.body as { idempotencyKey: string; seenOdds: string };
    expect(second.seenOdds).toBe('4.40');
    expect(second.idempotencyKey).toMatch(UUID);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('ACCEPT: the confirm step shows the return the API priced, rounded like the backend', async () => {
    const user = userEvent.setup();
    mockApi({ 'GET /v1/overview': () => ({ body: demoOverview() }) });
    // 5.45 x 2.24 = 12.208: the API says 12.21 (half even), never 12.20 (rounded down).
    renderWithProviders(
      <RecommendationCard
        rec={demoRecommendation({
          proposedStake: { amount: '5.45', currency: 'EUR' },
          quote: { ...demoRecommendation().quote, odds: '2.24' },
          potentialReturn: { amount: '12.21', currency: 'EUR' },
        })}
      />,
    );
    await user.click(screen.getByRole('button', { name: /accept bet/i }));
    const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    const row = within(sheet).getByText('Pays back if it wins').closest('div') as HTMLElement;
    expect(row).toHaveTextContent('12.21');
    expect(row).not.toHaveTextContent('12.20');
  });

  it('ACCEPT: BLOCKED explains why and links to the setting that caused it', async () => {
    const user = userEvent.setup();
    setup(() => ({ body: { outcome: 'BLOCKED', code: 'MAX_STAKE', reason: 'This bet is bigger than your limit of EUR 2.00 per bet.' } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'This bet was not placed' });
    expect(sheet).toHaveTextContent('This bet is bigger than your limit of EUR 2.00 per bet.');
    expect(sheet).toHaveTextContent('Nothing was placed and no money was used.');
    const link = within(sheet).getByRole('link', { name: /Settings > Money and safety > Limits/ });
    expect(link).toHaveAttribute('href', '/settings/money/limits#leaf-money-limits-maxStakePerBet');
  });

  it('ACCEPT: the confirm step shows the safer gambling note', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: /accept bet/i }));
    const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    const note = within(sheet).getByRole('complementary', { name: 'Safer gambling' });
    expect(note).toHaveTextContent('18+ only. Set a loss limit before you start and stop when you hit it.');
    expect(within(note).getByRole('link', { name: '1-800-GAMBLER' })).toHaveAttribute('href', 'tel:+18004262537');
  });

  it('ACCEPT: a loss limit block shows the safer gambling note, other blocks do not', async () => {
    const user = userEvent.setup();
    setup(() => ({ body: { outcome: 'BLOCKED', code: 'DAILY_LOSS', reason: 'You reached your loss limit for today.' } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'This bet was not placed' });
    expect(sheet).toHaveTextContent('You reached your loss limit for today.');
    expect(within(sheet).getByRole('complementary', { name: 'Safer gambling' })).toHaveTextContent('GamCare, 0808 8020 133');
    // Only the reason is announced as the alert, not the note.
    const alert = within(sheet).getByRole('alert');
    expect(alert).toHaveTextContent('You reached your loss limit for today.');
    expect(alert).not.toHaveTextContent('GamCare');
  });

  it('ACCEPT: a stake limit block has no safer gambling note', async () => {
    const user = userEvent.setup();
    setup(() => ({ body: { outcome: 'BLOCKED', code: 'MAX_STAKE', reason: 'This bet is bigger than your limit of EUR 2.00 per bet.' } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'This bet was not placed' });
    expect(within(sheet).queryByRole('complementary', { name: 'Safer gambling' })).toBeNull();
  });

  it('ACCEPT: SUBMISSION_UNKNOWN says we are not sure and blocks another try', async () => {
    const user = userEvent.setup();
    setup(() => ({ body: { outcome: 'SUBMITTED', betIntent: demoBet({ state: 'SUBMISSION_UNKNOWN', acceptedOdds: null, platformReference: null }) } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Not sure yet' });
    expect(sheet).toHaveTextContent("We don't know yet if the bet went through. You can't place it again until we know.");
    expect(sheet).not.toHaveTextContent('Paper bet placed');
    await user.click(within(sheet).getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /accept bet/i })).toBeDisabled();
  });

  it('ACCEPT: a bet still being sent says so, reads it again and then shows the real answer', async () => {
    const user = userEvent.setup();
    const pending = demoBet({ state: 'SUBMISSION_PENDING', acceptedOdds: null, platformReference: null });
    let reads = 0;
    const api = mockApi({
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () => ({ body: { outcome: 'SUBMITTED', betIntent: pending } }),
      'GET /v1/bets/bet-demo-1': () => {
        reads += 1;
        return { body: reads < 2 ? pending : demoBet() };
      },
    });
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Sending your paper bet' });
    expect(sheet).toHaveTextContent('Your OK is saved and the paper bet is being placed.');
    expect(sheet).toHaveTextContent('It can never be placed twice.');
    // Never claims it is placed, and never "not sure", while the server says it is being sent.
    expect(sheet).not.toHaveTextContent('Paper bet placed');
    expect(sheet).not.toHaveTextContent('Not sure yet');
    expect(await screen.findByRole('dialog', { name: 'Paper bet placed' }, { timeout: 6000 })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path === '/v1/bets/bet-demo-1').length).toBeGreaterThanOrEqual(2);
    expect(acceptCalls(api.calls)).toHaveLength(1);
  }, 10_000);

  it('ACCEPT: a bet being sent locks the card until it has an answer', async () => {
    const user = userEvent.setup();
    const pending = demoBet({ state: 'SUBMISSION_PENDING', acceptedOdds: null, platformReference: null });
    mockApi({
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () => ({ body: { outcome: 'SUBMITTED', betIntent: pending } }),
      'GET /v1/bets/bet-demo-1': () => ({ body: pending }),
    });
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Sending your paper bet' });
    await user.click(within(sheet).getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /accept bet/i })).toBeDisabled();
    expect(screen.getByText('Your bet is being sent. You will see the answer in My bets in a moment.')).toBeInTheDocument();
  });

  it('ACCEPT: an open sheet says it is taking longer once the sending window ends', async () => {
    const user = userEvent.setup();
    // Changed just under 3 minutes ago: the polling window ends about 1.5 s after the click.
    const since = new Date(Date.now() - (SENDING_POLL_FOR_MS - 1_500)).toISOString();
    const pending = demoBet({ state: 'SUBMISSION_PENDING', acceptedOdds: null, platformReference: null, updatedAtUtc: since });
    mockApi({
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () => ({ body: { outcome: 'SUBMITTED', betIntent: pending } }),
      'GET /v1/bets/bet-demo-1': () => ({ body: pending }),
    });
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Sending your paper bet' });
    expect(sheet).toHaveTextContent('You can close this.');
    await waitFor(() => expect(sheet).toHaveTextContent('This is taking longer than usual.'), { timeout: 5000 });
    expect(sheet).not.toHaveTextContent('You can close this.');
    expect(sheet).not.toHaveTextContent('Paper bet placed');
  }, 10_000);

  it('ACCEPT: a queued bet that was stopped before sending says it was not placed', async () => {
    const user = userEvent.setup();
    const pending = demoBet({ state: 'SUBMISSION_PENDING', acceptedOdds: null, platformReference: null });
    const failed = demoBet({
      state: 'FAILED',
      acceptedOdds: null,
      platformReference: null,
      stateReason: 'Stopped by STOP BETTING. Nothing was placed.',
    });
    mockApi({
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () => ({ body: { outcome: 'SUBMITTED', betIntent: pending } }),
      'GET /v1/bets/bet-demo-1': () => ({ body: failed }),
    });
    renderWithProviders(<RecommendationCard rec={demoRecommendation()} />);
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Bet not placed' }, { timeout: 6000 });
    expect(sheet).toHaveTextContent('Stopped by STOP BETTING. Nothing was placed.');
    expect(sheet).toHaveTextContent('No money was used.');
  }, 10_000);

  it('ACCEPT: a lost connection is treated as unknown and retries with the same key', async () => {
    const user = userEvent.setup();
    let n = 0;
    const api = setup(() => {
      n += 1;
      if (n === 1) return { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'The server had a problem.' } } };
      return { body: { outcome: 'SUBMITTED', betIntent: demoBet() } };
    });
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'Not sure yet' });
    await user.click(within(sheet).getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('dialog', { name: 'Paper bet placed' })).toBeInTheDocument();
    const calls = acceptCalls(api.calls);
    expect((calls[1]!.body as { idempotencyKey: string }).idempotencyKey).toBe((calls[0]!.body as { idempotencyKey: string }).idempotencyKey);
  });

  it('ACCEPT: a rate-limited "Check again" stays "Not sure yet" and never says nothing was placed', async () => {
    const user = userEvent.setup();
    let n = 0;
    const api = setup(() => {
      n += 1;
      if (n === 1) return { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'The server had a problem.' } } };
      if (n === 2) return { status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' } } };
      return { body: { outcome: 'SUBMITTED', betIntent: demoBet() } };
    });
    await openAndConfirm(user);
    let sheet = await screen.findByRole('dialog', { name: 'Not sure yet' });
    await user.click(within(sheet).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(acceptCalls(api.calls)).toHaveLength(2));
    sheet = await screen.findByRole('dialog', { name: 'Not sure yet' });
    expect(sheet).toHaveTextContent('Too many requests');
    expect(sheet).not.toHaveTextContent('Nothing was placed');
    await user.click(within(sheet).getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('dialog', { name: 'Paper bet placed' })).toBeInTheDocument();
    const keys = acceptCalls(api.calls).map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(1);
  });

  it('ACCEPT: a rate-limited first click says nothing was placed', async () => {
    const user = userEvent.setup();
    setup(() => ({ status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute and try again.' } } }));
    await openAndConfirm(user);
    const sheet = await screen.findByRole('dialog', { name: 'This bet was not placed' });
    expect(sheet).toHaveTextContent('Nothing was placed and no money was used.');
  });

  it("DON'T BET: hides the pick at once and Undo brings it back without sending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = setup();
    await user.click(screen.getByRole('button', { name: /don't bet/i }));

    expect(screen.getByRole('article', { name: /Skipped: Alex Demoson/ })).toBeInTheDocument();
    expect(screen.getByText('Skipped. No bet placed.')).toBeInTheDocument();
    // Undo from the toast
    const toast = screen.getByText('Skipped. No bet placed.').closest('.toast') as HTMLElement;
    await user.click(within(toast).getByRole('button', { name: 'Undo' }));

    expect(screen.getByRole('button', { name: /accept bet/i })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(api.calls.some((c) => c.path.endsWith('/reject'))).toBe(false);
  });

  it("DON'T BET: the row's Undo also closes the skip toast", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = setup();
    await user.click(screen.getByRole('button', { name: /don't bet/i }));
    expect(screen.getByText('Skipped. No bet placed.')).toBeInTheDocument();

    const row = screen.getByRole('article', { name: /Skipped: Alex Demoson/ });
    await user.click(within(row).getByRole('button', { name: 'Undo' }));

    expect(await screen.findByRole('button', { name: /accept bet/i })).toBeInTheDocument();
    // The toast goes away with the skip: it never stays offering an Undo that would do nothing.
    await waitFor(() => expect(screen.queryByText('Skipped. No bet placed.')).toBeNull());
    expect(screen.queryByText('Too late to undo')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(11_000);
    });
    expect(api.calls.some((c) => c.path.endsWith('/reject'))).toBe(false);
  });

  it("DON'T BET: sends after 10 seconds with the optional reason", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const api = setup();
    await user.click(screen.getByRole('button', { name: /don't bet/i }));
    await user.click(screen.getByRole('button', { name: 'Too risky' }));
    expect(screen.getByRole('button', { name: /Too risky/ })).toHaveAttribute('aria-pressed', 'true');
    expect(api.calls.some((c) => c.path.endsWith('/reject'))).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(10100);
    });
    await waitFor(() => expect(api.calls.some((c) => c.path.endsWith('/reject'))).toBe(true));
    const call = api.calls.find((c) => c.path.endsWith('/reject'))!;
    expect(call.body).toEqual({ reason: 'TOO_RISKY' });
  });
});
