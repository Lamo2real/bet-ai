import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { ResponsibleGamblingNote } from './ResponsibleGamblingNote';
import { renderWithProviders } from '../testing/render';
import { LOSS_LIMIT_ADVICE, SUPPORT_CONTACTS } from '../../../lib/responsibleGambling';

describe('ResponsibleGamblingNote', () => {
  it('says 18+, to set a loss limit first, and lists the support contacts as phone links', () => {
    renderWithProviders(<ResponsibleGamblingNote />);
    const note = screen.getByRole('complementary', { name: 'Safer gambling' });
    expect(note).toHaveTextContent('18+ only.');
    expect(note).toHaveTextContent('Set a loss limit before you start and stop when you hit it.');
    expect(LOSS_LIMIT_ADVICE).toBe('Set a loss limit before you start and stop when you hit it.');
    const uk = within(note).getByRole('link', { name: 'GamCare, 0808 8020 133' });
    expect(uk).toHaveAttribute('href', 'tel:+448088020133');
    const us = within(note).getByRole('link', { name: '1-800-GAMBLER' });
    expect(us).toHaveAttribute('href', 'tel:+18004262537');
    expect(within(note).queryByRole('link', { name: /How betting edge works/ })).toBeNull();
  });

  it('footer variant adds the no-advice line and a link to the Help section', () => {
    renderWithProviders(<ResponsibleGamblingNote variant="footer" />);
    const note = screen.getByRole('contentinfo', { name: 'Safer gambling' });
    expect(note).toHaveTextContent('Nothing in this app is financial advice');
    expect(within(note).getByRole('link', { name: 'How betting edge works' })).toHaveAttribute('href', '/help#edge');
  });

  it('support numbers are tel: safe (a leading + and digits only)', () => {
    expect(SUPPORT_CONTACTS.length).toBeGreaterThan(0);
    for (const c of SUPPORT_CONTACTS) expect(c.tel).toMatch(/^\+\d{6,15}$/);
  });
});
