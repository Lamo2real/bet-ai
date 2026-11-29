import { useMemo, useState } from 'react';
import { Check, Globe } from 'lucide-react';
import { SearchInput } from '../ui/Inputs';
import { timeZoneCity } from './settingsTree';

/** Used when the browser cannot list its time zones. */
const FALLBACK_ZONES = [
  'Europe/Stockholm', 'Europe/Oslo', 'Europe/Copenhagen', 'Europe/Helsinki', 'Europe/London', 'Europe/Dublin',
  'Europe/Lisbon', 'Europe/Madrid', 'Europe/Paris', 'Europe/Amsterdam', 'Europe/Brussels', 'Europe/Berlin',
  'Europe/Rome', 'Europe/Vienna', 'Europe/Warsaw', 'Europe/Prague', 'Europe/Athens', 'Europe/Istanbul',
  'Africa/Lagos', 'Africa/Johannesburg', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo',
  'Australia/Sydney', 'America/Sao_Paulo', 'America/Buenos_Aires', 'America/New_York', 'America/Chicago',
  'America/Denver', 'America/Los_Angeles', 'America/Mexico_City', 'UTC',
];

export function listTimeZones(): string[] {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    const zones = fn?.('timeZone');
    if (zones && zones.length > 0) return zones.includes('UTC') ? zones : [...zones, 'UTC'];
  } catch {
    /* use the fallback list */
  }
  return FALLBACK_ZONES;
}

function nowIn(tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date());
  } catch {
    return '';
  }
}

const region = (tz: string) => (tz.includes('/') ? tz.split('/')[0]!.replace(/_/g, ' ') : 'World');

const MAX_RESULTS = 40;

export function TimeZonePicker({
  value,
  onChange,
  disabled,
  labelledBy,
}: {
  value: string;
  onChange: (tz: string) => void;
  disabled?: boolean;
  labelledBy?: string;
}) {
  const [query, setQuery] = useState('');
  const zones = useMemo(listTimeZones, []);
  const q = query.trim().toLowerCase().replace(/\s+/g, '_');
  const results = useMemo(() => {
    if (!q) return [];
    return zones.filter((z) => z.toLowerCase().includes(q)).slice(0, MAX_RESULTS);
  }, [q, zones]);

  return (
    <div className="st-tz">
      <div className="st-tz__current">
        <Globe aria-hidden="true" />
        <span>
          <strong>{timeZoneCity(value)}</strong>
          <span className="st-tz__meta">
            {nowIn(value) ? `${value}, now ${nowIn(value)}` : value}
          </span>
        </span>
      </div>
      <SearchInput
        label="Search for a city or time zone"
        placeholder="Type a city, for example London"
        value={query}
        onChange={setQuery}
        disabled={disabled}
      />
      {q ? (
        results.length === 0 ? (
          <p className="st-tz__empty" role="status">
            No time zone matches "{query}". Try a big city near you, like Berlin or New York.
          </p>
        ) : (
          <ul className="st-tz__list" aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : 'Time zones'}>
            {results.map((tz) => {
              const selected = tz === value;
              return (
                <li key={tz}>
                  <button
                    type="button"
                    className={['st-tz__option', selected ? 'is-selected' : ''].join(' ')}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => {
                      onChange(tz);
                      setQuery('');
                    }}
                  >
                    <span className="st-tz__city">{timeZoneCity(tz)}</span>
                    <span className="st-tz__meta">{region(tz)}</span>
                    <span className="st-tz__time tabular">{nowIn(tz)}</span>
                    {selected ? <Check aria-hidden="true" /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : null}
    </div>
  );
}
