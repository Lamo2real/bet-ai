import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { RELEASES, showable, unseenReleases, type Release } from './releases';
import { MARKS_KEY, SEEN_KEY, readMarks } from './store';
import { WhatsNewProvider } from './WhatsNewProvider';
import { parseRelease } from '../app/update/version';

const OLD: Release = { id: '2026-01-01', date: '2026-01-01', title: 'Old', changes: [{ id: 'o', kind: 'new', title: 'Old thing', plain: 'old' }] };
const NEW: Release = {
  id: '2026-02-01',
  date: '2026-02-01',
  title: 'Newer release',
  changes: [
    { id: 'a', kind: 'new', title: 'A shiny button', plain: 'It is shiny.', path: '/here', anchor: 'shiny' },
    { id: 'b', kind: 'removed', title: 'The old menu is gone', plain: 'Use the new one.' },
  ],
};

describe('release notes data', () => {
  it('has unique ids and plain wording without dashes used as punctuation', () => {
    const ids = RELEASES.flatMap((r) => [r.id, ...r.changes.map((c) => `${r.id}/${c.id}`)]);
    expect(new Set(ids).size).toBe(ids.length);
    const text = RELEASES.flatMap((r) => [r.title, ...r.changes.flatMap((c) => [c.title, c.plain])]).join('\n');
    expect(text).not.toMatch(/[–—]|--/);
    for (const r of RELEASES) {
      expect(r.changes.length).toBeGreaterThan(0);
      for (const c of r.changes) expect(Boolean(c.path)).toBe(Boolean(c.anchor));
    }
  });

  it('newest first', () => {
    const dates = RELEASES.map((r) => r.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});

describe('unseenReleases', () => {
  it('shows nothing on a first visit', () => expect(unseenReleases([NEW, OLD], null)).toEqual([]));
  it('shows nothing when up to date', () => expect(unseenReleases([NEW, OLD], NEW.id)).toEqual([]));
  it('shows what is newer than the last seen', () => expect(unseenReleases([NEW, OLD], OLD.id)).toEqual([NEW]));
  it('shows only the newest when the seen id is unknown', () => expect(unseenReleases([NEW, OLD], 'gone')).toEqual([NEW]));
  it('showable keeps only changes with a place on screen', () => expect(showable(NEW.changes).map((c) => c.id)).toEqual(['a']));
});

describe('parseRelease', () => {
  it('reads a headline and rejects anything else', () => {
    expect(parseRelease({ buildId: 'x', release: { id: 'r', title: 'T', count: 3 } })).toEqual({ id: 'r', title: 'T', count: 3 });
    expect(parseRelease({ buildId: 'x' })).toBeNull();
    expect(parseRelease({ release: { id: 1 } })).toBeNull();
    expect(parseRelease(null)).toBeNull();
  });
});

function renderProvider(releases: readonly Release[]) {
  return render(
    <MemoryRouter>
      <WhatsNewProvider releases={releases}>
        <button type="button" data-whatsnew="shiny">
          Shiny
        </button>
      </WhatsNewProvider>
    </MemoryRouter>,
  );
}

describe('WhatsNewProvider', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  it('says nothing on a first visit and remembers the newest release', () => {
    renderProvider([NEW, OLD]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.localStorage.getItem(SEEN_KEY)).toBe(NEW.id);
  });

  it('opens by itself after an update and lists what is new and what was removed', async () => {
    window.localStorage.setItem(SEEN_KEY, OLD.id);
    renderProvider([NEW, OLD]);
    const dialog = await screen.findByRole('dialog', { name: "What's new" });
    expect(dialog).toHaveTextContent('A shiny button');
    expect(dialog).toHaveTextContent('The old menu is gone');
    expect(dialog).toHaveTextContent('New');
    expect(dialog).toHaveTextContent('Removed');
    expect(dialog).not.toHaveTextContent('Old thing');
  });

  it('"Close" saves it as seen and leaves a New mark on the new thing', async () => {
    window.localStorage.setItem(SEEN_KEY, OLD.id);
    renderProvider([NEW, OLD]);
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(window.localStorage.getItem(SEEN_KEY)).toBe(NEW.id);
    expect(readMarks()).toEqual(['shiny']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Shiny' })).toHaveAttribute('data-whatsnew-new'));
  });

  it('using the new thing clears its mark', async () => {
    window.localStorage.setItem(SEEN_KEY, OLD.id);
    window.localStorage.setItem(MARKS_KEY, JSON.stringify(['shiny']));
    renderProvider([NEW, OLD]);
    const button = screen.getByRole('button', { name: 'Shiny' });
    await waitFor(() => expect(button).toHaveAttribute('data-whatsnew-new'));
    await userEvent.click(button);
    await waitFor(() => expect(button).not.toHaveAttribute('data-whatsnew-new'));
    expect(readMarks()).toEqual([]);
  });

  it('the named button walks to the thing and lights it up', async () => {
    window.localStorage.setItem(SEEN_KEY, OLD.id);
    renderProvider([NEW, OLD]);
    Element.prototype.scrollIntoView = () => undefined;
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the page' }));
    const region = await screen.findByRole('region', { name: "What's new, walk through" });
    expect(region).toHaveTextContent('1 of 1');
    expect(region).toHaveTextContent('It is shiny.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Shiny' })).toHaveAttribute('data-whatsnew-focus'));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Shiny' })).not.toHaveAttribute('data-whatsnew-focus'));
  });
});
