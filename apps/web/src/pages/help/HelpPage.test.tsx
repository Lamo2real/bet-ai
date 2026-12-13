import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HelpPage from './HelpPage';
import { renderWithProviders } from '../../components/features/testing/render';
import { EDGE_TOPICS } from '../../lib/edgeTopics';

// jsdom has no scrollIntoView.
const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;
afterEach(() => scrollIntoView.mockClear());

describe('HelpPage', () => {
  it('has a "How betting edge works" section with every topic as an expander', async () => {
    const user = userEvent.setup();
    renderWithProviders(<HelpPage />, { route: '/help#edge' });
    const section = screen.getByRole('region', { name: 'How betting edge works' });
    expect(section).toHaveAttribute('id', 'edge');
    expect(scrollIntoView).toHaveBeenCalledTimes(1); // /help#edge opens at the section
    for (const t of EDGE_TOPICS) expect(within(section).getByRole('button', { name: t.q })).toBeInTheDocument();
    expect(within(section).getByRole('button', { name: EDGE_TOPICS[0]!.q })).toHaveAttribute('aria-expanded', 'true');
    const singles = within(section).getByRole('button', { name: 'Why the app only suggests single bets' });
    await user.click(singles);
    expect(section).toHaveTextContent('the margins multiply');
  });

  it('lists the new words in the glossary and the support contacts under Staying safe', () => {
    renderWithProviders(<HelpPage />, { route: '/help' });
    for (const term of ['Fair chance', 'Luck (variance)', 'Kelly (bet sizing)', 'Single bet']) {
      expect(screen.getByText(term, { selector: 'dt' })).toBeInTheDocument();
    }
    const safe = screen.getByRole('link', { name: 'GamCare, 0808 8020 133' });
    expect(safe).toHaveAttribute('href', 'tel:+448088020133');
  });
});
