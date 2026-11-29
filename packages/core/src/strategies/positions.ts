/**
 * Position helpers: map fine positions to groups.
 */
import type { Position, PositionGroup } from '../schemas.js';
import type { RoleGroup } from './types.js';

const GROUP: Readonly<Record<Position, PositionGroup>> = Object.freeze({
  GK: 'GK',
  CB: 'DEF', LB: 'DEF', RB: 'DEF', LWB: 'DEF', RWB: 'DEF',
  DM: 'MID', CM: 'MID', AM: 'MID', LM: 'MID', RM: 'MID',
  LW: 'FWD', RW: 'FWD', SS: 'FWD', CF: 'FWD', ST: 'FWD',
});

/** Broad group of a position. Note: AM counts as MID here. */
export function positionGroupOf(position: Position): PositionGroup {
  return GROUP[position];
}

/** Positions treated as attacking roles by the defender-to-attacker skill. */
export const ATTACKING_POSITIONS: readonly Position[] = ['AM', 'SS', 'CF', 'ST', 'LW', 'RW'];

/** History role group of a position. AM counts as ATTACKING here (it is an attacking role). */
export function roleGroupOf(position: Position): RoleGroup {
  if (position === 'GK') return 'GOALKEEPER';
  if (ATTACKING_POSITIONS.includes(position)) return 'ATTACKING';
  return GROUP[position] === 'DEF' ? 'DEFENSIVE' : 'MIDFIELD';
}

/** Plain names for the UI. */
export const POSITION_NAMES: Readonly<Record<Position, string>> = Object.freeze({
  GK: 'goalkeeper',
  CB: 'centre-back', LB: 'left-back', RB: 'right-back', LWB: 'left wing-back', RWB: 'right wing-back',
  DM: 'defensive midfielder', CM: 'central midfielder', AM: 'attacking midfielder', LM: 'left midfielder', RM: 'right midfielder',
  LW: 'left winger', RW: 'right winger', SS: 'second striker', CF: 'centre-forward', ST: 'striker',
});
