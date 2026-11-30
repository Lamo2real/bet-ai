import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { FruitIcon } from './FruitIcon';
import { getSettingsField, type OrchardId } from './settingsTree';

interface Item {
  key: string;
  kind: 'orchard' | 'tree';
  orchardId: OrchardId;
  treeId?: string;
}

/**
 * The left tree navigator (desktop and tablet). WAI-ARIA tree pattern:
 * Up/Down move, Right opens or goes in, Left closes or goes up, Home/End,
 * Enter or Space chooses. One item is in the Tab order at a time.
 */
export function Navigator({
  orchardId,
  treeId,
  onSelect,
}: {
  orchardId: OrchardId;
  treeId: string;
  onSelect: (orchardId: OrchardId, treeId: string) => void;
}) {
  const [open, setOpen] = useState<Set<OrchardId>>(() => new Set([orchardId]));
  const [focusKey, setFocusKey] = useState(`t:${orchardId}/${treeId}`);
  const refs = useRef(new Map<string, HTMLElement>());

  // Keep the selected orchard open when the route changes (deep links, search).
  useEffect(() => {
    setOpen((s) => (s.has(orchardId) ? s : new Set(s).add(orchardId)));
    setFocusKey(`t:${orchardId}/${treeId}`);
  }, [orchardId, treeId]);

  const items: Item[] = [];
  for (const o of getSettingsField()) {
    items.push({ key: `o:${o.id}`, kind: 'orchard', orchardId: o.id });
    if (open.has(o.id)) for (const t of o.trees) items.push({ key: `t:${o.id}/${t.id}`, kind: 'tree', orchardId: o.id, treeId: t.id });
  }
  const activeKey = items.some((i) => i.key === focusKey) ? focusKey : (items[0]?.key ?? '');

  const focus = (key: string) => {
    setFocusKey(key);
    requestAnimationFrame(() => refs.current.get(key)?.focus());
  };
  const toggle = (id: OrchardId, force?: boolean) =>
    setOpen((s) => {
      const n = new Set(s);
      const want = force ?? !n.has(id);
      if (want) n.add(id);
      else n.delete(id);
      return n;
    });

  const onKeyDown = (e: KeyboardEvent, item: Item) => {
    const idx = items.findIndex((i) => i.key === item.key);
    const go = (i: number) => {
      const target = items[Math.max(0, Math.min(items.length - 1, i))];
      if (target) focus(target.key);
    };
    switch (e.key) {
      case 'ArrowDown':
        go(idx + 1);
        break;
      case 'ArrowUp':
        go(idx - 1);
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(items.length - 1);
        break;
      case 'ArrowRight':
        if (item.kind === 'orchard') {
          if (!open.has(item.orchardId)) toggle(item.orchardId, true);
          else go(idx + 1);
        }
        break;
      case 'ArrowLeft':
        if (item.kind === 'orchard') toggle(item.orchardId, false);
        else focus(`o:${item.orchardId}`);
        break;
      case 'Enter':
      case ' ':
        if (item.kind === 'orchard') toggle(item.orchardId);
        else if (item.treeId) onSelect(item.orchardId, item.treeId);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const setRef = (key: string) => (el: HTMLElement | null) => {
    if (el) refs.current.set(key, el);
    else refs.current.delete(key);
  };

  return (
    <LiquidGlass as="nav" variant="panel" className="st-nav" aria-label="Settings topics">
      <ul role="tree" aria-label="Settings" className="st-nav__tree">
        {getSettingsField().map((o) => {
          const expanded = open.has(o.id);
          const oKey = `o:${o.id}`;
          return (
            <li
              key={o.id}
              ref={setRef(oKey)}
              role="treeitem"
              aria-expanded={expanded}
              aria-selected={false}
              aria-label={`${o.number}. ${o.title}`}
              tabIndex={activeKey === oKey ? 0 : -1}
              className="st-nav__orchard"
              style={{ ['--orchard' as string]: o.accent }}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget) onKeyDown(e, { key: oKey, kind: 'orchard', orchardId: o.id });
              }}
              onFocus={(e) => {
                if (e.target === e.currentTarget) setFocusKey(oKey);
              }}
            >
              <div
                className={['st-nav__orchard-row', o.id === orchardId ? 'is-current' : ''].join(' ')}
                onClick={() => {
                  toggle(o.id);
                  setFocusKey(oKey);
                }}
              >
                <span className="st-nav__tile" aria-hidden="true">
                  <FruitIcon fruit={o.fruit} />
                </span>
                <span className="st-nav__num tabular" aria-hidden="true">
                  {o.number}
                </span>
                <span className="st-nav__name">{o.title}</span>
                <ChevronRight className={['st-nav__chev', expanded ? 'is-open' : ''].join(' ')} aria-hidden="true" />
              </div>
              {expanded ? (
                <ul role="group" className="st-nav__trees">
                  {o.trees.map((t) => {
                    const key = `t:${o.id}/${t.id}`;
                    const selected = o.id === orchardId && t.id === treeId;
                    const Icon = t.icon;
                    return (
                      <li
                        key={t.id}
                        ref={setRef(key)}
                        role="treeitem"
                        aria-selected={selected}
                        aria-current={selected ? 'page' : undefined}
                        tabIndex={activeKey === key ? 0 : -1}
                        className={['st-nav__tree-item', selected ? 'is-selected' : ''].join(' ')}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          onKeyDown(e, { key, kind: 'tree', orchardId: o.id, treeId: t.id });
                        }}
                        onFocus={(e) => {
                          e.stopPropagation();
                          setFocusKey(key);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusKey(key);
                          onSelect(o.id, t.id);
                        }}
                      >
                        <Icon aria-hidden="true" />
                        <span>{t.title}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </LiquidGlass>
  );
}
