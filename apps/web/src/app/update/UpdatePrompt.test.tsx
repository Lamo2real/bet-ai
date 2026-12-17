import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMutation } from '@tanstack/react-query';
import { UpdatePrompt } from './UpdatePrompt';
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
    const done = await screen.findByRole('dialog', { name: 'Paper bet placed' });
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

  it("DON'T BET: steps aside while Undo is open, like for a modal, and comes back after the 10 second window", async () => {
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
      await screen.findByRole('dialog', { name: TITLE });

      await user.click(screen.getByRole('button', { name: /don't bet/i }));
      const row = await screen.findByRole('article', { name: /^Skipped:/ });
      expect(row).toHaveAttribute('data-skip-pending');
      // Nothing covers Undo or the reason buttons, so a reload can never take Undo away.
      await waitFor(() => expect(screen.queryByRole('dialog', { name: TITLE })).not.toBeInTheDocument());

      await act(async () => {
        vi.advanceTimersByTime(10_500);
      });
      const back = await screen.findByRole('dialog', { name: TITLE });
      expect(row).not.toHaveAttribute('data-skip-pending');
      await user.click(within(back).getByRole('button', { name: 'Update now' }));
      expect(onReload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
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
