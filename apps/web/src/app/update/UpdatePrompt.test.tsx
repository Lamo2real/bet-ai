import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMutation } from '@tanstack/react-query';
import { UpdatePrompt, placeAwayFrom } from './UpdatePrompt';
import { RecommendationCard } from '../../components/features/recommendation/RecommendationCard';
import { resetDeclines } from '../../components/features/recommendation/declineStore';
import { demoBet, demoOverview, demoRecommendation } from '../../components/features/testing/fixtures';
import { mockApi, renderWithProviders } from '../../components/features/testing/render';

const TITLE = 'A new version is ready';

/** The tab becomes visible again: the hook checks /version.json at once. */
async function tabShown() {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
  });
}

function deployed(id: string | null) {
  const server = { id };
  return { server, fetchBuildId: vi.fn(async () => server.id) };
}

beforeEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

afterEach(() => {
  resetDeclines();
  vi.unstubAllGlobals();
});

describe('UpdatePrompt', () => {
  it('says a new version is ready, with Update now and Later, without taking focus', async () => {
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(
      <>
        <button type="button">Something I was doing</button>
        <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} />
      </>,
    );
    const mine = screen.getByRole('button', { name: 'Something I was doing' });
    mine.focus();
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();

    await tabShown();
    const prompt = await screen.findByRole('dialog', { name: TITLE });
    expect(prompt).toHaveAttribute('aria-modal', 'false');
    expect(prompt).toHaveAccessibleDescription(/Update now to start using it/);
    expect(within(prompt).getByRole('button', { name: 'Update now' })).toBeInTheDocument();
    expect(within(prompt).getByRole('button', { name: 'Later' })).toBeInTheDocument();
    // Non-modal: whatever the person was doing keeps the focus.
    expect(mine).toHaveFocus();
    // Announced politely: it sits in a live region.
    expect(prompt.closest('[aria-live="polite"]')).not.toBeNull();
  });

  it('Update now reloads', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(<UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />);
    await tabShown();
    await user.click(await screen.findByRole('button', { name: 'Update now' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('Later closes it and gives the focus back; the same version does not come back', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const { server, fetchBuildId } = deployed('build-b');
    renderWithProviders(
      <>
        <button type="button">Something I was doing</button>
        <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
      </>,
    );
    const mine = screen.getByRole('button', { name: 'Something I was doing' });
    await tabShown();
    await screen.findByRole('dialog', { name: TITLE });
    mine.focus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Later' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();
    expect(mine).toHaveFocus();
    expect(onReload).not.toHaveBeenCalled();

    await tabShown();
    expect(fetchBuildId).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();

    server.id = 'build-c';
    await tabShown();
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeInTheDocument();
  });

  it('Escape means Later', async () => {
    const user = userEvent.setup();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(<UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} />);
    await tabShown();
    const prompt = await screen.findByRole('dialog', { name: TITLE });
    within(prompt).getByRole('button', { name: 'Update now' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();
  });

  it('shows nothing and never checks when turned off (development)', async () => {
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(<UpdatePrompt currentId="build-a" enabled={false} fetchBuildId={fetchBuildId} />);
    await tabShown();
    expect(fetchBuildId).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();
  });

  it('waits while the ACCEPT BET sheet is open, also while the accept is on its way, and shows after it closes', async () => {
    const user = userEvent.setup();
    let answer: (value: { body: unknown }) => void = () => {};
    mockApi({
      'GET /v1/overview': () => ({ body: demoOverview() }),
      'POST /v1/recommendations/rec-demo-1/accept': () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const onReload = vi.fn();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(
      <>
        <RecommendationCard rec={demoRecommendation()} />
        <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
      </>,
    );

    await user.click(screen.getByRole('button', { name: /accept bet/i }));
    const sheet = await screen.findByRole('dialog', { name: 'Place this paper bet?' });
    await tabShown();
    expect(fetchBuildId).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();

    await user.click(within(sheet).getByRole('button', { name: 'Yes, place paper bet' }));
    await screen.findByRole('dialog', { name: 'Checking the price again...' });
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();

    await act(async () => {
      answer({ body: { outcome: 'SUBMITTED', betIntent: demoBet() } });
    });
    const done = await screen.findByRole('dialog', { name: 'PAPER BET PLACED' });
    expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument();

    await user.click(within(done).getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('dialog', { name: TITLE })).toBeInTheDocument();
    expect(onReload).not.toHaveBeenCalled();
  });

  it('stays on screen while a change is being saved, but Update now waits until it is done', async () => {
    let finish: () => void = () => {};
    function Saving() {
      const save = useMutation({
        mutationFn: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      });
      return (
        <button type="button" onClick={() => save.mutate()}>
          Save
        </button>
      );
    }
    const user = userEvent.setup();
    const onReload = vi.fn();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(
      <>
        <Saving />
        <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
      </>,
    );
    await tabShown();
    const prompt = await screen.findByRole('dialog', { name: TITLE });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    // The same card: not removed and added again (no flash, no second announcement).
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(prompt);
    const update = within(prompt).getByRole('button', { name: 'Update now' });
    await waitFor(() => expect(update).toHaveAttribute('aria-busy', 'true'));
    await user.click(update);
    expect(onReload).not.toHaveBeenCalled();

    await act(async () => finish());
    await waitFor(() => expect(update).not.toHaveAttribute('aria-busy'));
    expect(screen.getByRole('dialog', { name: TITLE })).toBe(prompt);
    await user.click(update);
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("DON'T BET: Update now waits for the 10 second Undo window, so a reload never takes Undo away", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockApi({
        'GET /v1/overview': () => ({ body: demoOverview() }),
        'POST /v1/recommendations/rec-demo-1/reject': () => ({ body: { ok: true } }),
      });
      const onReload = vi.fn();
      const { fetchBuildId } = deployed('build-b');
      renderWithProviders(
        <>
          <RecommendationCard rec={demoRecommendation()} />
          <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
        </>,
      );
      await tabShown();
      const prompt = await screen.findByRole('dialog', { name: TITLE });
      await user.click(screen.getByRole('button', { name: /don't bet/i }));

      const update = within(prompt).getByRole('button', { name: 'Update now' });
      await waitFor(() => expect(update).toHaveAttribute('aria-busy', 'true'));
      await user.click(update);
      expect(onReload).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(10_500);
      });
      await waitFor(() => expect(update).not.toHaveAttribute('aria-busy'));
      await user.click(update);
      expect(onReload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("DON'T BET: shrinks to one line while Undo is open (same card), and comes back in full after", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      mockApi({
        'GET /v1/overview': () => ({ body: demoOverview() }),
        'POST /v1/recommendations/rec-demo-1/reject': () => ({ body: { ok: true } }),
      });
      const onReload = vi.fn();
      const { fetchBuildId } = deployed('build-b');
      renderWithProviders(
        <>
          <RecommendationCard rec={demoRecommendation()} />
          <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
        </>,
      );
      await tabShown();
      const prompt = await screen.findByRole('dialog', { name: TITLE });
      expect(prompt).not.toHaveAttribute('data-compact');

      await user.click(screen.getByRole('button', { name: /don't bet/i }));
      const row = await screen.findByRole('article', { name: /^Skipped:/ });
      expect(row).toHaveAttribute('data-skip-pending');
      await waitFor(() => expect(prompt).toHaveAttribute('data-compact'));
      // The same card, still named and described, Update now still there and waiting.
      expect(screen.getByRole('dialog', { name: TITLE })).toBe(prompt);
      expect(prompt).toHaveAccessibleDescription(/Update now to start using it/);
      expect(within(prompt).getByRole('button', { name: 'Update now' })).toHaveAttribute('aria-busy', 'true');
      expect(within(prompt).getByRole('button', { name: 'Later' })).toHaveClass('update-prompt__later');
      // Wide window: it stays at the bottom.
      expect(prompt.closest('.update-region')).toHaveAttribute('data-place', 'bottom');

      await act(async () => {
        vi.advanceTimersByTime(10_500);
      });
      await waitFor(() => expect(prompt).not.toHaveAttribute('data-compact'));
      expect(row).not.toHaveAttribute('data-skip-pending');
      expect(onReload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("DON'T BET on a phone: moves to the top while it would cover the skipped row's buttons, back after Undo", async () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      // As on Picks at 390 x 844: the card's lower edge is 184 px up (bottom bar and decide bar), it
      // is 60 px tall, and the skipped row's buttons sit low on the screen, where the card would be.
      const r =
        this.getAttribute('data-edge') === 'bottom'
          ? { top: 660, bottom: 660 }
          : this.getAttribute('data-edge') === 'top'
            ? { top: 16, bottom: 16 }
            : this.classList.contains('update-prompt')
              ? { top: 600, bottom: 660 }
              : this.closest('[data-skip-pending]') && this.tagName === 'BUTTON'
                ? { top: 620, bottom: 656 }
                : { top: 0, bottom: 0 };
      return { ...r, left: 0, right: 0, x: 0, y: r.top, width: 0, height: r.bottom - r.top, toJSON: () => r } as DOMRect;
    });
    try {
      const user = userEvent.setup();
      mockApi({ 'GET /v1/overview': () => ({ body: demoOverview() }) });
      const onReload = vi.fn();
      const { fetchBuildId } = deployed('build-b');
      renderWithProviders(
        <>
          <RecommendationCard rec={demoRecommendation()} />
          <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} onReload={onReload} />
        </>,
      );
      await tabShown();
      const prompt = await screen.findByRole('dialog', { name: TITLE });
      const region = prompt.closest('.update-region');
      expect(region).toHaveAttribute('data-place', 'bottom');

      await user.click(screen.getByRole('button', { name: /don't bet/i }));
      await waitFor(() => expect(region).toHaveAttribute('data-place', 'top'));
      expect(prompt).toHaveAttribute('data-compact');
      // At the top it takes no room at the bottom: toasts keep their usual place.
      expect(document.documentElement.style.getPropertyValue('--update-lift')).toBe('');
      await user.click(within(prompt).getByRole('button', { name: 'Update now' }));
      expect(onReload).not.toHaveBeenCalled();

      await user.click(within(screen.getByRole('article', { name: /^Skipped:/ })).getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(region).toHaveAttribute('data-place', 'bottom'));
      expect(prompt).not.toHaveAttribute('data-compact');
      expect(screen.getByRole('dialog', { name: TITLE })).toBe(prompt);
    } finally {
      rect.mockRestore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    }
  });

  it('Later gives the focus back without scrolling the page', async () => {
    const user = userEvent.setup();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(
      <>
        <button type="button">Far up the page</button>
        <UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} />
      </>,
    );
    const far = screen.getByRole('button', { name: 'Far up the page' });
    const focus = vi.spyOn(far, 'focus');
    await tabShown();
    await screen.findByRole('dialog', { name: TITLE });
    far.focus();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(far).toHaveFocus();
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it('tells the toasts how much room it takes at the bottom, and clears it when gone', async () => {
    const user = userEvent.setup();
    const { fetchBuildId } = deployed('build-b');
    renderWithProviders(<UpdatePrompt currentId="build-a" enabled fetchBuildId={fetchBuildId} />);
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--update-lift')).toBe('');
    await tabShown();
    await screen.findByRole('dialog', { name: TITLE });
    expect(root.style.getPropertyValue('--update-lift')).toMatch(/^\d+px$/);
    await user.click(screen.getByRole('button', { name: 'Later' }));
    expect(root.style.getPropertyValue('--update-lift')).toBe('');
  });
});

describe('placeAwayFrom', () => {
  const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top });
  // Picks at 390 x 844: the one-line card is 60 px tall, 184 px up from the bottom or 16 px from the top.
  const bands = { bottom: { top: 600, bottom: 660 }, top: { top: 16, bottom: 76 } };
  it('stays at the bottom with no button of a skipped row on screen', () => {
    expect(placeAwayFrom([], bands, 844)).toBe('bottom');
    expect(placeAwayFrom([box(-400, -20), box(900, 1200)], bands, 844)).toBe('bottom');
  });
  it('stays at the bottom while it covers nothing there, wherever the row is', () => {
    expect(placeAwayFrom([box(100, 136), box(400, 436), box(540, 576)], bands, 844)).toBe('bottom');
    // Below the card (under the decide bar) is not covered by it either.
    expect(placeAwayFrom([box(700, 736)], bands, 844)).toBe('bottom');
  });
  it('goes to the top when a button is in the card band at the bottom, even with the row middle above half the window', () => {
    // The row spans 215 to 565 (middle 390, above 422): its last chip row runs into the card.
    expect(placeAwayFrom([box(240, 284), box(480, 516), box(530, 566), box(575, 611)], bands, 844)).toBe('top');
    // Send now, just under the chips, would be covered.
    expect(placeAwayFrom([box(300, 336), box(605, 649)], bands, 844)).toBe('top');
  });
  it('keeps a gap: a button 4 px from the card counts as covered', () => {
    expect(placeAwayFrom([box(560, 596)], bands, 844)).toBe('top');
    expect(placeAwayFrom([box(550, 590)], bands, 844)).toBe('bottom');
  });
  it('when both places cover something, takes the one that covers fewer, the bottom on a tie', () => {
    expect(placeAwayFrom([box(30, 66), box(610, 646), box(620, 640)], bands, 844)).toBe('top');
    expect(placeAwayFrom([box(30, 66), box(40, 60), box(610, 646)], bands, 844)).toBe('bottom');
    expect(placeAwayFrom([box(30, 66), box(610, 646)], bands, 844)).toBe('bottom');
  });
});
