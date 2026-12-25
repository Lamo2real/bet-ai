import { RotateCcw } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { Button } from '../ui/Button';
import { useEditor } from './editor';
import { FruitIcon } from './FruitIcon';
import { LeafView } from './LeafView';
import type { Orchard, Tree } from './tree';
import { ConnectedAccounts, GlassSample, SoundsSwitch } from './Widgets';

/** Number + fruit + name. The colour is only a second signal. */
export function OrchardBadge({ orchard, size = 'md' }: { orchard: Orchard; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={`st-badge st-badge--${size}`} style={{ ['--orchard' as string]: orchard.accent }}>
      <span className="st-badge__tile" aria-hidden="true">
        <FruitIcon fruit={orchard.fruit} />
        <span className="st-badge__num tabular">{orchard.number}</span>
      </span>
    </span>
  );
}

/** One topic: its branches as glass sections, each with its leaves. */
export function TreePanel({ orchard, tree, highlightLeaf }: { orchard: Orchard; tree: Tree; highlightLeaf?: string | null }) {
  const editor = useEditor();
  const { settings } = editor;
  const Icon = tree.icon;
  return (
    <section className="st-tree" aria-labelledby={`tree-${orchard.id}-${tree.id}`} style={{ ['--orchard' as string]: orchard.accent }}>
      <header className="st-tree__head plate-band">
        <span className="st-tree__icon" aria-hidden="true">
          <Icon />
        </span>
        <div>
          <p className="st-tree__where">
            <span className="st-tree__num tabular">{orchard.number}</span> {orchard.title}
          </p>
          <h2 id={`tree-${orchard.id}-${tree.id}`} className="st-tree__title">
            {tree.title}
          </h2>
          <p className="st-tree__desc">{tree.description}</p>
        </div>
      </header>

      {tree.branches.map((branch) => {
        const leaves = branch.leaves.filter((l) => l.visibleWhen?.(settings) ?? true);
        const canReset = branch.resettable !== false && branch.leaves.length > 0;
        // A branch with one leaf carries the leaf's name: the branch heading says it once, and the
        // leaf keeps its own heading for screen readers only (it still labels the control).
        const sameName = branch.leaves.length === 1 && branch.leaves[0]!.title === branch.title;
        return (
          <LiquidGlass
            key={branch.id}
            as="section"
            variant="panel"
            className="st-branch"
            aria-labelledby={sameName ? undefined : `branch-${tree.id}-${branch.id}`}
          >
            <div className="st-branch__head">
              <div>
                <h3 id={`branch-${tree.id}-${branch.id}`} className="st-branch__title">
                  {branch.title}
                </h3>
                {branch.description ? <p className="st-branch__desc">{branch.description}</p> : null}
              </div>
            </div>
            {branch.widget === 'connected-accounts' ? <ConnectedAccounts /> : null}
            {branch.widget === 'glass-sample' ? <GlassSample setting={settings.appearance.glass} /> : null}
            {branch.widget === 'sounds' && branch.deviceSetting ? (
              <SoundsSwitch setting={branch.deviceSetting} highlighted={highlightLeaf === branch.deviceSetting.id} />
            ) : null}
            {leaves.length > 0 ? (
              <div className="st-branch__leaves">
                {leaves.map((l) => (
                  <LeafView key={l.id} leaf={l} orchard={orchard} highlighted={highlightLeaf === l.id} titleHidden={sameName} />
                ))}
              </div>
            ) : null}
            {canReset ? (
              <div className="st-branch__foot">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RotateCcw aria-hidden="true" />}
                  disabled={editor.readOnly}
                  onClick={() => editor.requestReset(branch)}
                >
                  {branch.resetLabel ?? `Reset “${branch.title}” to safe values`}
                </Button>
              </div>
            ) : null}
          </LiquidGlass>
        );
      })}
    </section>
  );
}
