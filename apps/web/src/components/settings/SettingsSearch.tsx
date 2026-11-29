import { useMemo, useRef, useState } from 'react';
import { CornerDownRight } from 'lucide-react';
import { SearchInput } from '../ui/Inputs';
import { FruitIcon } from './FruitIcon';
import { searchLeaves, type LeafLocation } from './settingsTree';

/** Search box that finds any setting by name, description or everyday words, and jumps to it. */
export function SettingsSearch({ onPick }: { onPick: (hit: LeafLocation) => void }) {
  const [query, setQuery] = useState('');
  const hits = useMemo(() => searchLeaves(query), [query]);
  const listRef = useRef<HTMLUListElement>(null);
  const showing = query.trim().length >= 2;

  const pick = (hit: LeafLocation) => {
    setQuery('');
    onPick(hit);
  };

  return (
    <div className="st-search">
      <SearchInput
        label="Search settings"
        placeholder="Search settings, for example “bet size”"
        value={query}
        onChange={setQuery}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && hits.length) {
            e.preventDefault();
            listRef.current?.querySelector('button')?.focus();
          }
          if (e.key === 'Enter' && hits[0]) {
            e.preventDefault();
            pick(hits[0]);
          }
        }}
      />
      {showing ? (
        <div className="st-search__results">
          <p className="visually-hidden" role="status">
            {hits.length === 0 ? 'No settings found' : `${hits.length} ${hits.length === 1 ? 'setting' : 'settings'} found`}
          </p>
          {hits.length === 0 ? (
            <p className="st-search__empty">
              Nothing matches “{query.trim()}”. Try a simpler word, like “limit”, “stop” or “background”.
            </p>
          ) : (
            <ul
              ref={listRef}
              className="st-search__list"
              aria-label="Matching settings"
              onKeyDown={(e) => {
                const buttons = Array.from(listRef.current?.querySelectorAll('button') ?? []);
                const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  buttons[Math.min(buttons.length - 1, i + 1)]?.focus();
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (i <= 0) (document.querySelector('.st-search input') as HTMLInputElement | null)?.focus();
                  else buttons[i - 1]?.focus();
                } else if (e.key === 'Escape') {
                  setQuery('');
                }
              }}
            >
              {hits.map((h) => (
                <li key={h.leaf.id}>
                  <button
                    type="button"
                    className="st-search__hit"
                    style={{ ['--orchard' as string]: h.orchard.accent }}
                    onClick={() => pick(h)}
                  >
                    <span className="st-search__tile" aria-hidden="true">
                      <FruitIcon fruit={h.orchard.fruit} />
                    </span>
                    <span className="st-search__text">
                      <span className="st-search__name">{h.leaf.title}</span>
                      <span className="st-search__desc">{h.leaf.description}</span>
                      <span className="st-search__path">
                        <CornerDownRight aria-hidden="true" />
                        {h.orchard.title} › {h.tree.title}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
