import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, PanelLeftClose, PanelLeftOpen, WifiOff } from 'lucide-react';
import { getMeta, useMetaState } from '../../api/meta';
import type { Settings } from '../../api/types';
import { useAccounts, useFixtures, useSettings } from '../../api/hooks';
import { errorMessage } from '../../api/client';
import { useViewport } from '../../app/useViewport';
import { Button } from '../../components/ui/Button';
import { Breadcrumbs } from '../../components/ui/Navigation';
import { Skeleton } from '../../components/ui/Skeleton';
import { SlowNote } from '../../components/features/common/QueryState';
import { SettingsEditorProvider } from '../../components/settings/editor';
import { Navigator } from '../../components/settings/Navigator';
import { FieldList, OrchardList } from '../../components/settings/PhoneLists';
import { SettingsSearch } from '../../components/settings/SettingsSearch';
import { OrchardBadge, TreePanel } from '../../components/settings/TreePanel';
import {
  findOrchard,
  findTree,
  isLiveUnlocked,
  getSettingsField,
  treeHref,
  type LeafContext,
  type LeafLocation,
  type OrchardId,
} from '../../components/settings/settingsTree';
import '../../components/settings/settings.css';

const HIGHLIGHT_MS = 2600;

/** Leaf to highlight, from a "#leaf-<id>" hash. Cleared after a moment. */
function useHighlight(): string | null {
  const location = useLocation();
  const [leafId, setLeafId] = useState<string | null>(null);
  useEffect(() => {
    const m = /^#leaf-(.+)$/.exec(location.hash);
    if (!m) return;
    const id = decodeURIComponent(m[1] ?? '');
    setLeafId(id);
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(`leaf-${id}`);
      if (!el) return;
      el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      const control = el.querySelector<HTMLElement>(
        '.st-leaf__control input:not([type="hidden"]), .st-leaf__control button, .st-leaf__control select, .st-leaf__head [role="switch"]',
      );
      control?.focus({ preventScroll: true });
    });
    const t = setTimeout(() => setLeafId(null), HIGHLIGHT_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(t);
    };
  }, [location.hash, location.key]);
  return leafId;
}

/** Skeletons, plus the shared live region that says when the server is slow to wake up. */
function SettingsLoading() {
  return (
    <div className="st-page" aria-busy="true">
      <SlowNote pending label="Loading your settings" />
      <Skeleton height="3rem" radius="var(--radius-pill)" />
      <Skeleton height="22rem" radius="var(--radius-xl)" />
    </div>
  );
}

/**
 * Waits for the app constants (safe defaults, strategy list, risky-setting rules) before it shows
 * anything, with the same loading and retry states as the rest of the page.
 */
export default function SettingsPage() {
  const metaState = useMetaState();
  if (metaState.isPending) {
    return (
      <SettingsLoading />
    );
  }
  if (!metaState.meta) {
    return (
      <div className="st-page">
        <div className="st-offline" role="alert">
          <WifiOff aria-hidden="true" />
          <div>
            <p className="st-offline__title">Settings could not be loaded.</p>
            <p className="st-offline__text">{errorMessage(metaState.error)}</p>
          </div>
          <Button variant="secondary" size="sm" loading={metaState.isFetching} onClick={metaState.refetch}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  return <SettingsPageReady />;
}

function SettingsPageReady() {
  const viewport = useViewport();
  const params = useParams();
  const navigate = useNavigate();
  const [orchardParam, treeParam] = (params['*'] ?? '').split('/').filter(Boolean);
  const highlight = useHighlight();

  const settingsQ = useSettings();
  const accountsQ = useAccounts();
  const fixturesQ = useFixtures();

  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data]);
  const settings: Settings = settingsQ.data ?? getMeta().defaultSettings;
  const ctx = useMemo<LeafContext>(() => {
    const comps = new Set<string>(fixturesQ.data?.fixtures.map((f) => f.fixture.competition) ?? []);
    return { accounts, accountsLoaded: accountsQ.isSuccess, competitions: [...comps], liveUnlocked: isLiveUnlocked(accounts) };
  }, [accounts, accountsQ.isSuccess, fixturesQ.data]);

  const orchard = findOrchard(orchardParam);
  const tree = findTree(orchardParam, treeParam);

  // Unknown ids in the address: go to the nearest real place.
  if (orchardParam && !orchard) return <Navigate to="/settings" replace />;
  if (orchard && treeParam && !tree) return <Navigate to={treeHref(orchard.id)} replace />;

  if (settingsQ.isPending) {
    return (
      <SettingsLoading />
    );
  }

  const readOnly = !settingsQ.data;

  const goToLeaf = (hit: LeafLocation) => {
    navigate(`${treeHref(hit.orchard.id, hit.tree.id)}#leaf-${encodeURIComponent(hit.leaf.id)}`);
  };

  return (
    <SettingsEditorProvider settings={settings} ctx={ctx} readOnly={readOnly}>
      <div className={['st-page', `st-page--${viewport}`].join(' ')}>
        {readOnly ? (
          <div className="st-offline" role="alert">
            <WifiOff aria-hidden="true" />
            <div>
              <p className="st-offline__title">Your settings could not be loaded, so nothing can be changed right now.</p>
              <p className="st-offline__text">
                {errorMessage(settingsQ.error)} You are looking at the safe starting values, not your own.
              </p>
            </div>
            <Button variant="secondary" size="sm" loading={settingsQ.isFetching} onClick={() => void settingsQ.refetch()}>
              Try again
            </Button>
          </div>
        ) : null}

        <SettingsSearch onPick={goToLeaf} />

        {viewport === 'phone' ? (
          <PhoneSettings orchardId={orchard?.id} treeId={tree?.id} highlight={highlight} />
        ) : (
          <TwoPane
            viewport={viewport}
            orchardId={orchard?.id ?? 'money'}
            treeId={tree?.id ?? (orchard ?? getSettingsField()[0]!).trees[0]!.id}
            highlight={highlight}
            onSelect={(o, t) => navigate(treeHref(o, t))}
          />
        )}
      </div>
    </SettingsEditorProvider>
  );
}

function TwoPane({
  viewport,
  orchardId,
  treeId,
  highlight,
  onSelect,
}: {
  viewport: 'tablet' | 'desktop';
  orchardId: OrchardId;
  treeId: string;
  highlight: string | null;
  onSelect: (o: OrchardId, t: string) => void;
}) {
  const [navOpen, setNavOpen] = useState(true);
  const orchard = findOrchard(orchardId)!;
  const tree = findTree(orchardId, treeId)!;
  const showNav = viewport === 'desktop' || navOpen;
  return (
    <>
    <Breadcrumbs
      className="st-two__crumbs"
      items={[{ label: 'Settings', to: '/settings' }, { label: orchard.title, to: treeHref(orchard.id) }, { label: tree.title }]}
    />
    <div className={['st-two', showNav ? '' : 'st-two--collapsed'].join(' ')}>
      {viewport === 'tablet' ? (
        <div className="st-two__toggle">
          <Button
            variant="ghost"
            size="sm"
            icon={navOpen ? <PanelLeftClose aria-hidden="true" /> : <PanelLeftOpen aria-hidden="true" />}
            aria-expanded={navOpen}
            aria-controls="settings-navigator"
            onClick={() => setNavOpen((v) => !v)}
          >
            {navOpen ? 'Hide topics' : 'Show topics'}
          </Button>
        </div>
      ) : null}
      {showNav ? (
        <div id="settings-navigator" className="st-two__nav">
          <Navigator orchardId={orchardId} treeId={treeId} onSelect={onSelect} />
        </div>
      ) : null}
      <div className="st-two__panel">
        <TreePanel orchard={orchard} tree={tree} highlightLeaf={highlight} />
      </div>
    </div>
    </>
  );
}

function PhoneSettings({ orchardId, treeId, highlight }: { orchardId?: OrchardId; treeId?: string; highlight: string | null }) {
  const orchard = findOrchard(orchardId);
  const tree = findTree(orchardId, treeId);

  if (!orchard) return <FieldList />;

  if (!tree) {
    return (
      <div className="st-drill">
        <div className="st-drill__bar">
          <Link to="/settings" className="st-back">
            <ArrowLeft aria-hidden="true" />
            <span>Back to Settings</span>
          </Link>
          <Breadcrumbs items={[{ label: 'Settings', to: '/settings' }, { label: orchard.title }]} />
        </div>
        <header className="st-drill__head plate-band">
          <OrchardBadge orchard={orchard} size="lg" />
          <div>
            <h2 className="st-drill__title">
              <span className="visually-hidden">{orchard.number}. </span>
              {orchard.title}
            </h2>
            <p className="st-drill__desc">{orchard.description}</p>
          </div>
        </header>
        <OrchardList orchard={orchard} />
      </div>
    );
  }

  return (
    <div className="st-drill">
      <div className="st-drill__bar">
        <Link to={treeHref(orchard.id)} className="st-back">
          <ArrowLeft aria-hidden="true" />
          <span>Back to {orchard.title}</span>
        </Link>
        <Breadcrumbs
          items={[{ label: 'Settings', to: '/settings' }, { label: orchard.title, to: treeHref(orchard.id) }, { label: tree.title }]}
        />
      </div>
      <TreePanel orchard={orchard} tree={tree} highlightLeaf={highlight} />
    </div>
  );
}
