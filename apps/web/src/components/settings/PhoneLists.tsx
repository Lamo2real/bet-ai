import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { LiquidGlass } from '../glass/LiquidGlass';
import { useEditor } from './editor';
import { FruitIcon } from './FruitIcon';
import { getSettingsField, treeHref, type Orchard } from './settingsTree';

/** Phone screen 1, the Field: the four orchards as big rows. */
export function FieldList() {
  const { settings, ctx } = useEditor();
  return (
    <LiquidGlass as="nav" variant="panel" className="st-rows" aria-label="Settings groups">
      <ul>
        {getSettingsField().map((o) => (
          <li key={o.id}>
            <Link to={treeHref(o.id)} className="st-row" style={{ ['--orchard' as string]: o.accent }}>
              <span className="st-row__tile st-row__tile--fruit" aria-hidden="true">
                <FruitIcon fruit={o.fruit} />
                <span className="st-row__num tabular">{o.number}</span>
              </span>
              <span className="st-row__text">
                <span className="st-row__name">
                  <span className="visually-hidden">{o.number}. </span>
                  {o.title}
                </span>
                <span className="st-row__desc">{o.description}</span>
                <span className="st-row__value">{o.summary(settings, ctx)}</span>
              </span>
              <ChevronRight className="st-row__chev" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </LiquidGlass>
  );
}

/** Phone screen 2, one Orchard: its trees (topics) as big rows. */
export function OrchardList({ orchard }: { orchard: Orchard }) {
  const { settings, ctx } = useEditor();
  return (
    <LiquidGlass as="nav" variant="panel" className="st-rows" aria-label={`${orchard.title} topics`} style={{ ['--orchard' as string]: orchard.accent }}>
      <ul>
        {orchard.trees.map((t) => {
          const Icon = t.icon;
          return (
            <li key={t.id}>
              <Link to={treeHref(orchard.id, t.id)} className="st-row">
                <span className="st-row__tile" aria-hidden="true">
                  <Icon />
                </span>
                <span className="st-row__text">
                  <span className="st-row__name">{t.title}</span>
                  <span className="st-row__desc">{t.description}</span>
                  <span className="st-row__value">{t.summary(settings, ctx)}</span>
                </span>
                <ChevronRight className="st-row__chev" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </LiquidGlass>
  );
}
