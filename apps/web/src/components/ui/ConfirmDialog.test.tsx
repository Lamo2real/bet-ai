import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { ConfirmDialog } from './ConfirmDialog';

function Harness({ onConfirm = () => {} }: { onConfirm?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Turn on stop betting
      </button>
      <ConfirmDialog
        open={open}
        title="Stop all betting?"
        description="No new bet can be placed until you turn this off. Picks will still arrive."
        confirmLabel="Yes, stop betting"
        tone="danger"
        onConfirm={() => {
          onConfirm();
          setOpen(false);
        }}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}

describe('ConfirmDialog', () => {
  it('renders nothing when closed', () => {
    render(<Harness />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('is a labelled modal that says exactly what will happen', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on stop betting' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Stop all betting?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleDescription(/No new bet can be placed/);
    expect(screen.getByRole('button', { name: 'Yes, stop betting' })).toBeInTheDocument();
  });

  it('puts focus on Cancel first (the safe choice)', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on stop betting' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('traps Tab inside the dialog', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on stop betting' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Yes, stop betting' });
    await userEvent.tab();
    expect(confirm).toHaveFocus();
    await userEvent.tab();
    expect(cancel).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });

  it('Escape cancels and focus returns to the opener', async () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Turn on stop betting' });
    await userEvent.click(opener);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('confirm runs the action once', async () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Turn on stop betting' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, stop betting' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
