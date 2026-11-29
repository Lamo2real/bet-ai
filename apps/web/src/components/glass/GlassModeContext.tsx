import { createContext, useContext } from 'react';
import type { GlassMode } from './support';

/** Effective glass mode for the whole app. Provided by AppearanceProvider. */
export const GlassModeContext = createContext<GlassMode>('lite');

export function useGlassMode(): GlassMode {
  return useContext(GlassModeContext);
}
