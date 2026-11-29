/**
 * The fictional DEMO world. Every club, player, competition and bookmaker
 * here is MADE UP. None of it is a real team, person or price.
 */
import type { MarketType, Position, Selection } from '@bet-ai/core';

export const DEMO_TAG = 'DEMO';

export interface DemoTeam {
  key: string;
  name: string;
  shortName: string;
  /** 1.0 = league average. */
  attackIndex: string;
  /** 1.0 = league average, above 1 concedes more. */
  defenceWeaknessIndex: string;
  players: { name: string; position: Position }[];
}

/** Six fictional clubs, 11 fictional players each (66 players). */
export const DEMO_TEAMS: DemoTeam[] = [
  {
    key: 'NBR',
    name: 'Northbridge FC',
    shortName: 'Northbridge',
    attackIndex: '1.1500',
    defenceWeaknessIndex: '0.9500',
    players: [
      { name: 'Sam Kettering', position: 'GK' },
      { name: 'Leo Brannigan', position: 'RB' },
      { name: 'Callum Reade', position: 'CB' },
      { name: 'Ade Fashola', position: 'CB' },
      { name: 'Mikey Thorne', position: 'LB' },
      { name: 'Ruben Asante', position: 'DM' },
      { name: 'Joel Marsden', position: 'CM' },
      { name: 'Theo Varga', position: 'AM' },
      { name: 'Kieran Doyle', position: 'RW' },
      { name: 'Marco Bellini', position: 'ST' },
      { name: 'Isaac Penrose', position: 'LW' },
    ],
  },
  {
    key: 'EVR',
    name: 'Eastvale Rovers',
    shortName: 'Eastvale',
    attackIndex: '1.0500',
    defenceWeaknessIndex: '1.0500',
    players: [
      { name: 'Piotr Lasek', position: 'GK' },
      { name: 'Nathan Ebo', position: 'RB' },
      { name: 'Harvey Quill', position: 'CB' },
      { name: 'Tomas Ruiz', position: 'CB' },
      { name: 'Jonah Whitlock', position: 'LB' },
      { name: 'Dev Mistry', position: 'DM' },
      { name: 'Aaron Collis', position: 'CM' },
      { name: 'Finn Oakley', position: 'CM' },
      { name: 'Yusuf Demir', position: 'RW' },
      { name: 'Lewis Garnet', position: 'ST' },
      { name: 'Ciaran Holt', position: 'LW' },
    ],
  },
  {
    key: 'HCA',
    name: 'Harbour City Athletic',
    shortName: 'Harbour City',
    attackIndex: '0.9500',
    defenceWeaknessIndex: '1.1500',
    players: [
      { name: 'Erik Solberg', position: 'GK' },
      { name: 'Marcus Lyle', position: 'RB' },
      { name: 'Bram de Wit', position: 'CB' },
      { name: 'Kofi Mensah', position: 'CB' },
      { name: 'Gary Pell', position: 'LB' },
      { name: 'Hugo Ferrant', position: 'DM' },
      { name: 'Ollie Strand', position: 'CM' },
      { name: 'Pavel Novak', position: 'AM' },
      { name: 'Ricky Shaw', position: 'RW' },
      { name: 'Dario Conti', position: 'ST' },
      { name: 'Ben Ashcroft', position: 'LW' },
    ],
  },
  {
    key: 'MBU',
    name: 'Millbrook United',
    shortName: 'Millbrook',
    attackIndex: '1.0000',
    defenceWeaknessIndex: '1.0000',
    players: [
      { name: 'Jack Ferris', position: 'GK' },
      { name: 'Andre Lucas', position: 'RB' },
      { name: 'Owen Hartley', position: 'CB' },
      { name: 'Seb Kowal', position: 'CB' },
      { name: 'Rory Dunne', position: 'LB' },
      { name: 'Matt Greaves', position: 'DM' },
      { name: 'Luis Prado', position: 'CM' },
      { name: 'Zak Hollis', position: 'AM' },
      { name: 'Eli Brook', position: 'RW' },
      { name: 'Nico Strauss', position: 'ST' },
      { name: 'Tyrone Wells', position: 'LW' },
    ],
  },
  {
    key: 'RCT',
    name: 'Redcliff Town',
    shortName: 'Redcliff',
    attackIndex: '0.9000',
    defenceWeaknessIndex: '1.1000',
    players: [
      { name: 'Connor Blake', position: 'GK' },
      { name: 'Ivo Petrov', position: 'RB' },
      { name: 'Dan Mercer', position: 'CB' },
      { name: 'Yannick Roux', position: 'CB' },
      { name: 'Felix Marsh', position: 'LB' },
      { name: 'Gavin Toms', position: 'DM' },
      { name: 'Sami Haddad', position: 'CM' },
      { name: 'Will Archer', position: 'CM' },
      { name: 'Jamal Reid', position: 'RW' },
      { name: 'Ash Kerr', position: 'ST' },
      { name: 'Noah Fenwick', position: 'LW' },
    ],
  },
  {
    key: 'SGW',
    name: 'Stonegate Wanderers',
    shortName: 'Stonegate',
    attackIndex: '0.9500',
    defenceWeaknessIndex: '1.0500',
    players: [
      { name: 'Alfie Dunmore', position: 'GK' },
      { name: 'Danny Pryce', position: 'RB' },
      { name: 'Hal Jansen', position: 'CB' },
      { name: 'Omar Sheikh', position: 'CB' },
      { name: 'Reece Tully', position: 'LB' },
      { name: 'Craig Lomas', position: 'DM' },
      { name: 'Stefan Ilic', position: 'CM' },
      { name: 'Joe Barnaby', position: 'AM' },
      { name: 'Kai Fletcher', position: 'RW' },
      { name: 'Ross McAvoy', position: 'ST' },
      { name: 'Dean Calloway', position: 'LW' },
    ],
  },
];

export const DEMO_COMPETITIONS = {
  league: { key: 'league', name: 'Demo Premier Division', country: 'Demo Land' },
  cup: { key: 'cup', name: 'Demo Cup', country: 'Demo Land' },
} as const;

export const DEMO_BOOKMAKERS = [
  { key: 'demobook-alpha', name: 'DemoBook Alpha' },
  { key: 'demobook-beta', name: 'DemoBook Beta' },
] as const;

/** Per-90 rates used to generate the made-up match statistics. */
export const POSITION_RATES: Record<Position, { shots: number; sotShare: number; assists: number; passes: number; tackles: number }> = {
  GK: { shots: 0, sotShare: 0, assists: 0.01, passes: 30, tackles: 0.1 },
  CB: { shots: 0.6, sotShare: 0.3, assists: 0.03, passes: 55, tackles: 1.5 },
  LB: { shots: 0.5, sotShare: 0.3, assists: 0.1, passes: 45, tackles: 2 },
  RB: { shots: 0.5, sotShare: 0.3, assists: 0.1, passes: 45, tackles: 2 },
  LWB: { shots: 0.6, sotShare: 0.3, assists: 0.12, passes: 42, tackles: 1.8 },
  RWB: { shots: 0.6, sotShare: 0.3, assists: 0.12, passes: 42, tackles: 1.8 },
  DM: { shots: 0.6, sotShare: 0.3, assists: 0.06, passes: 60, tackles: 2.5 },
  CM: { shots: 1, sotShare: 0.35, assists: 0.12, passes: 50, tackles: 1.8 },
  LM: { shots: 1.2, sotShare: 0.35, assists: 0.15, passes: 38, tackles: 1.5 },
  RM: { shots: 1.2, sotShare: 0.35, assists: 0.15, passes: 38, tackles: 1.5 },
  AM: { shots: 1.7, sotShare: 0.36, assists: 0.2, passes: 40, tackles: 1 },
  LW: { shots: 1.9, sotShare: 0.34, assists: 0.17, passes: 30, tackles: 0.8 },
  RW: { shots: 1.9, sotShare: 0.34, assists: 0.17, passes: 30, tackles: 0.8 },
  SS: { shots: 2.1, sotShare: 0.36, assists: 0.15, passes: 28, tackles: 0.6 },
  CF: { shots: 2.5, sotShare: 0.36, assists: 0.11, passes: 22, tackles: 0.5 },
  ST: { shots: 2.6, sotShare: 0.37, assists: 0.1, passes: 20, tackles: 0.5 },
};

export interface PriceLine {
  market: MarketType;
  line: string | null;
  /** [first selection, second selection] e.g. OVER and UNDER, or YES and NO. */
  selections: [Selection, Selection];
  /** Odds for each selection at each bookmaker; null = this bookmaker does not offer that side. */
  alpha: [string, string | null];
  beta: [string, string | null] | null;
}

/**
 * "Priced like a defender": the made-up bookmakers still price the player as
 * if he were defending. Used for the role-change scenarios.
 */
export const PRICES_DEFENDER_STYLE: PriceLine[] = [
  { market: 'PLAYER_SHOTS', line: '0.5', selections: ['OVER', 'UNDER'], alpha: ['1.55', '2.35'], beta: ['1.50', '2.45'] },
  { market: 'PLAYER_SHOTS', line: '1.5', selections: ['OVER', 'UNDER'], alpha: ['2.90', '1.38'], beta: ['3.00', '1.35'] },
  { market: 'PLAYER_SHOTS', line: '2.5', selections: ['OVER', 'UNDER'], alpha: ['5.50', '1.12'], beta: ['5.00', '1.14'] },
  { market: 'PLAYER_SHOTS_ON_TARGET', line: '0.5', selections: ['OVER', 'UNDER'], alpha: ['2.60', '1.45'], beta: ['2.50', '1.50'] },
  { market: 'PLAYER_SHOTS_ON_TARGET', line: '1.5', selections: ['OVER', 'UNDER'], alpha: ['7.00', '1.08'], beta: ['6.50', '1.10'] },
  { market: 'ANYTIME_GOALSCORER', line: null, selections: ['YES', 'NO'], alpha: ['7.50', '1.08'], beta: ['8.00', '1.07'] },
  // DemoBook Beta only prices the YES side: an incomplete market, so no margin-adjusted probability there.
  { market: 'PLAYER_ASSIST', line: null, selections: ['YES', 'NO'], alpha: ['9.00', '1.05'], beta: ['8.50', null] },
];

/** "Partly adjusted": the made-up market has already reacted to the role change a bit. */
export const PRICES_PARTLY_ADJUSTED: PriceLine[] = [
  { market: 'PLAYER_SHOTS', line: '0.5', selections: ['OVER', 'UNDER'], alpha: ['1.30', '3.40'], beta: ['1.28', '3.50'] },
  { market: 'PLAYER_SHOTS', line: '1.5', selections: ['OVER', 'UNDER'], alpha: ['1.95', '1.80'], beta: ['1.90', '1.85'] },
  { market: 'PLAYER_SHOTS', line: '2.5', selections: ['OVER', 'UNDER'], alpha: ['3.10', '1.33'], beta: ['3.00', '1.36'] },
  { market: 'PLAYER_SHOTS_ON_TARGET', line: '0.5', selections: ['OVER', 'UNDER'], alpha: ['1.95', '1.80'], beta: ['1.90', '1.85'] },
  { market: 'PLAYER_SHOTS_ON_TARGET', line: '1.5', selections: ['OVER', 'UNDER'], alpha: ['5.00', '1.15'], beta: ['4.80', '1.16'] },
  { market: 'ANYTIME_GOALSCORER', line: null, selections: ['YES', 'NO'], alpha: ['4.75', '1.17'], beta: ['4.60', '1.18'] },
  { market: 'PLAYER_ASSIST', line: null, selections: ['YES', 'NO'], alpha: ['11.00', '1.03'], beta: ['10.00', null] },
];
