/**
 * Picks filters. One row of compact selects on tablets and desktops (36 px tall with a fine pointer,
 * 44 px on touch; it wraps to a second row only when the window is too narrow for every choice to show
 * whole). On phones a "Filters" button opens them in a bottom sheet that can be dragged down by its
 * handle.
 */
import { useState } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { MarketType, RecommendationFilter, RecommendationStatus } from '../../../api/types';
import { LiquidGlass } from '../../glass/LiquidGlass';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Select, type SelectOption } from '../../ui/Inputs';
import { MARKET_NAME, RECOMMENDATION_STATUS_INFO, strategyName } from '../common/labels';

export interface FilterOptions {
  competitions: string[];
  bookmakers: string[];
  strategies: string[];
}

/** Picks shows the picks waiting for you unless the person chooses another status. */
export const DEFAULT_STATUS: RecommendationStatus = 'AWAITING_USER';

const ALL = '';

const STATUS_OPTIONS: SelectOption[] = [
  ...(['AWAITING_USER', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'INVALIDATED'] as RecommendationStatus[]).map((s) => ({
    value: s,
    label: RECOMMENDATION_STATUS_INFO[s].label,
  })),
  { value: 'ALL', label: 'All picks' },
];

const CONFIDENCE_OPTIONS: SelectOption[] = [
  { value: ALL, label: 'Any confidence' },
  ...[50, 60, 70, 80, 90].map((n) => ({ value: String(n), label: `${n} or more` })),
];

function opts(list: string[], allLabel: string, label: (v: string) => string = (v) => v): SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...list.map((v) => ({ value: v, label: label(v) }))];
}

export interface FilterValues {
  /** 'ALL' or a RecommendationStatus. */
  status: string;
  competition: string;
  bookmaker: string;
  strategy: string;
  market: string;
  minConfidence: string;
}

export const EMPTY_FILTERS: FilterValues = {
  status: DEFAULT_STATUS,
  competition: '',
  bookmaker: '',
  strategy: '',
  market: '',
  minConfidence: '',
};

export function toApiFilter(v: FilterValues): RecommendationFilter {
  const f: RecommendationFilter = {};
  if (v.status && v.status !== 'ALL') f.status = v.status as RecommendationStatus;
  if (v.competition) f.competition = v.competition;
  if (v.bookmaker) f.bookmaker = v.bookmaker;
  if (v.strategy) f.strategy = v.strategy;
  if (v.market) f.market = v.market as MarketType;
  if (v.minConfidence) f.minConfidence = Number(v.minConfidence);
  return f;
}

function countActive(v: FilterValues): number {
  return (Object.keys(EMPTY_FILTERS) as (keyof FilterValues)[]).filter((k) => v[k] !== EMPTY_FILTERS[k]).length;
}

function FilterFields({ value, onChange, options }: { value: FilterValues; onChange: (v: FilterValues) => void; options: FilterOptions }) {
  const set = (k: keyof FilterValues) => (v: string) => onChange({ ...value, [k]: v });
  const fields: { key: keyof FilterValues; label: string; options: SelectOption[] }[] = [
    { key: 'status', label: 'Show', options: STATUS_OPTIONS },
    { key: 'competition', label: 'Competition', options: opts(options.competitions, 'All competitions') },
    { key: 'bookmaker', label: 'Bookmaker', options: opts(options.bookmakers, 'All bookmakers') },
    { key: 'market', label: 'Type of bet', options: opts(Object.keys(MARKET_NAME), 'All types', (m) => MARKET_NAME[m as MarketType]) },
    { key: 'strategy', label: 'Strategy', options: opts(options.strategies, 'All strategies', strategyName) },
    { key: 'minConfidence', label: 'Minimum confidence', options: CONFIDENCE_OPTIONS },
  ];
  return (
    <>
      {fields.map((f) => (
        <Field key={f.key} label={f.label} className="rec-filters__field">
          {(p) => <Select {...p} options={f.options} value={value[f.key]} onChange={set(f.key)} />}
        </Field>
      ))}
    </>
  );
}

export interface RecommendationFiltersProps {
  value: FilterValues;
  onChange: (v: FilterValues) => void;
  options: FilterOptions;
  phone: boolean;
  /** How many picks the current filters show (for the sheet button). */
  resultCount?: number;
}

export function RecommendationFilters({ value, onChange, options, phone, resultCount }: RecommendationFiltersProps) {
  const [open, setOpen] = useState(false);
  const active = countActive(value);

  if (phone) {
    return (
      <div className="rec-filters-phone">
        <Button
          variant="secondary"
          icon={<SlidersHorizontal aria-hidden="true" />}
          onClick={() => setOpen(true)}
          aria-label={active > 0 ? `Filters, ${active} on` : 'Filters'}
        >
          Filters{active > 0 ? ` (${active})` : ''}
        </Button>
        {active > 0 ? (
          <Button variant="ghost" icon={<RotateCcw aria-hidden="true" />} onClick={() => onChange(EMPTY_FILTERS)}>
            Clear
          </Button>
        ) : null}
        <BottomSheet
          open={open}
          onClose={() => setOpen(false)}
          title="Filter picks"
          description="Only show the picks you want to see."
          draggable
          tintFloor="default"
          className="rec-filters__bottom-sheet"
          stickyFooter={
            <div className="rec-filters__sheet-actions">
              <Button variant="secondary" onClick={() => onChange(EMPTY_FILTERS)} disabled={active === 0}>
                Clear all
              </Button>
              <Button variant="primary" onClick={() => setOpen(false)}>
                {resultCount === undefined ? 'Show picks' : `Show ${resultCount} ${resultCount === 1 ? 'pick' : 'picks'}`}
              </Button>
            </div>
          }
        >
          <div className="rec-filters__sheet">
            <FilterFields value={value} onChange={onChange} options={options} />
          </div>
        </BottomSheet>
      </div>
    );
  }

  return (
    <LiquidGlass variant="card" tint="regular" className="rec-filters" role="group" aria-label="Filter picks">
      <div className="rec-filters__grid">
        <FilterFields value={value} onChange={onChange} options={options} />
      </div>
      {active > 0 ? (
        <Button variant="ghost" size="sm" icon={<RotateCcw aria-hidden="true" />} onClick={() => onChange(EMPTY_FILTERS)} className="rec-filters__clear">
          Clear filters ({active})
        </Button>
      ) : null}
    </LiquidGlass>
  );
}
