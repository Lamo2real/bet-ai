import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button } from './Button';

describe('Button', () => {
  it('is a real button with an accessible name and type="button" by default', () => {
    render(<Button variant="primary">Save</Button>);
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn).toHaveAttribute('type', 'button');
  });

  it('accept and decline carry an icon AND a word, and differ in style class', () => {
    render(
      <>
        <Button variant="accept">Accept bet</Button>
        <Button variant="decline">Don't bet</Button>
      </>,
    );
    const accept = screen.getByRole('button', { name: 'Accept bet' });
    const decline = screen.getByRole('button', { name: "Don't bet" });
    expect(accept.querySelector('svg')).not.toBeNull();
    expect(decline.querySelector('svg')).not.toBeNull();
    // Icons are decorative; the word is the name.
    expect(accept.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(accept).toHaveClass('btn--accept', 'btn--lg');
    expect(decline).toHaveClass('btn--decline', 'btn--lg');
  });

  it('calls onClick', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Go</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('disabled buttons do not fire', async () => {
    const onClick = vi.fn();
    render(
      <Button onClick={onClick} disabled>
        Go
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Go' });
    expect(btn).toBeDisabled();
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('loading announces busy, shows the loading label and blocks double clicks', async () => {
    const onClick = vi.fn();
    render(
      <Button variant="accept" loading loadingLabel="Placing paper bet" onClick={onClick}>
        Accept bet
      </Button>,
    );
    const btn = screen.getByRole('button', { name: 'Placing paper bet' });
    expect(btn).toHaveAttribute('aria-busy', 'true');
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(btn);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('stays focusable while loading so focus is not lost', () => {
    render(<Button loading>Saving</Button>);
    const btn = screen.getByRole('button', { name: 'Saving' });
    btn.focus();
    expect(btn).toHaveFocus();
  });
});
