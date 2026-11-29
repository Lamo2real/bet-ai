/** Adapter registry. PAPER uses the paper adapter; LIVE has no adapter until Stage 7. */
import type { ExecutionMode } from '@bet-ai/core';
import { PaperAdapter } from './paper.js';
import type { BookmakerAdapter } from './types.js';

export interface AdapterRegistry {
  forMode(mode: ExecutionMode, bookmaker: string): BookmakerAdapter | null;
}

export function defaultAdapters(paper: BookmakerAdapter = new PaperAdapter()): AdapterRegistry {
  return {
    forMode: (mode) => (mode === 'PAPER' ? paper : null),
  };
}

export type { BookmakerAdapter } from './types.js';
export { PaperAdapter } from './paper.js';
