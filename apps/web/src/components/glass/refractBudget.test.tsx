import { afterEach, describe, expect, it } from 'vitest';
import { act, render } from '@testing-library/react';
import { holdModalOverlay, isModalOverlayOpen, resetModalOverlay } from '../../lib/motion/useModalOverlayFlag';
import { REFRACT_BUDGET, activeRefractCount, hasRefractSlot, newRefractId, requestRefract, resetRefractBudget } from './refractBudget';
import { LiquidGlass } from './LiquidGlass';
import { GlassModeContext } from './GlassModeContext';

afterEach(() => {
  act(() => resetModalOverlay());
  resetRefractBudget();
});

describe('refraction budget', () => {
  it('grants at most four slots at once', () => {
    const ids = Array.from({ length: 6 }, () => newRefractId());
    const releases = ids.map((id) => requestRefract(id, 1));
    expect(activeRefractCount()).toBe(REFRACT_BUDGET);
    expect(ids.filter(hasRefractSlot)).toEqual(ids.slice(0, 4));
    // A slot frees and the next in line takes it.
    releases[0]!();
    expect(hasRefractSlot(ids[4]!)).toBe(true);
    expect(activeRefractCount()).toBe(REFRACT_BUDGET);
  });

  it('settled overlays outrank chrome, and chrome outranks in-view content', () => {
    const content = [newRefractId(), newRefractId()];
    content.forEach((id) => requestRefract(id, 2));
    const chrome = [newRefractId(), newRefractId(), newRefractId()];
    chrome.forEach((id) => requestRefract(id, 1));
    const sheet = newRefractId();
    requestRefract(sheet, 0);
    expect(hasRefractSlot(sheet)).toBe(true);
    expect(chrome.every(hasRefractSlot)).toBe(true);
    expect(content.some(hasRefractSlot)).toBe(false);
  });
});

describe('LiquidGlass refract prop', () => {
  const inFull = (node: React.ReactNode) => render(<GlassModeContext.Provider value="full">{node}</GlassModeContext.Provider>);

  it('cards default to never: one LITE body, no refraction layers', () => {
    const { container } = inFull(<LiquidGlass variant="card">x</LiquidGlass>);
    const el = container.querySelector('.lg')!;
    expect(el).toHaveAttribute('data-refract', 'never');
    expect(el).not.toHaveAttribute('data-glass-layers');
    expect(el.querySelector('.lg__lite')).toBeNull();
  });

  it('panels and navbars default to always and carry the LITE layer that fades when they refract', () => {
    const { container } = inFull(
      <>
        <LiquidGlass variant="panel">a</LiquidGlass>
        <LiquidGlass variant="navbar">b</LiquidGlass>
      </>,
    );
    const [panel, navbar] = [...container.querySelectorAll('.lg')];
    expect(panel).toHaveAttribute('data-refract', 'always');
    expect(navbar).toHaveAttribute('data-refract', 'always');
    expect(panel!.querySelector('.lg__lite')).not.toBeNull();
  });

  it('does not ask for a slot while settling', () => {
    inFull(
      <LiquidGlass variant="panel" settling>
        sheet
      </LiquidGlass>,
    );
    expect(activeRefractCount()).toBe(0);
  });

  it('keeps the LITE blur on the moving surface itself while settling, then hands it to the layer', () => {
    const { rerender } = inFull(
      <LiquidGlass variant="panel" settling>
        sheet
      </LiquidGlass>,
    );
    const el = document.querySelector('.lg');
    // The surface owns its blur while its own opacity animates (a child layer would see nothing).
    expect(el).toHaveAttribute('data-glass-settling');
    rerender(
      <GlassModeContext.Provider value="full">
        <LiquidGlass variant="panel" settling={false}>
          sheet
        </LiquidGlass>
      </GlassModeContext.Provider>,
    );
    expect(document.querySelector('.lg')).not.toHaveAttribute('data-glass-settling');
  });

  it('asks for a slot when always and settled', () => {
    inFull(<LiquidGlass variant="panel">sheet</LiquidGlass>);
    expect(activeRefractCount()).toBe(1);
  });

  it('money surfaces keep the money tint floor', () => {
    const { container } = inFull(
      <LiquidGlass variant="panel" tintFloor="money">
        stake
      </LiquidGlass>,
    );
    expect(container.querySelector('.lg')).toHaveClass('lg--floor-money');
  });

  it('LITE mode never builds layers, whatever the prop', () => {
    const { container } = render(<LiquidGlass variant="panel" refract="always">x</LiquidGlass>);
    expect(container.querySelector('.lg')).not.toHaveAttribute('data-glass-layers');
  });
});

describe('in-view refraction', () => {
  it('counts a surface taller than the screen as in view once it fills most of the screen', async () => {
    const { isMostlyVisible } = await import('./LiquidGlass');
    expect(isMostlyVisible(0.7, 300, 844)).toBe(true); // a short card, mostly on screen
    expect(isMostlyVisible(0.3, 300, 844)).toBe(false);
    // A 1,600 px pick card on an 844 px phone can never be 60 percent visible, but fills the screen.
    expect(isMostlyVisible(0.52, 844, 844)).toBe(true);
    expect(isMostlyVisible(0.2, 320, 844)).toBe(false);
    expect(isMostlyVisible(0.2, 320, undefined)).toBe(false);
  });
});

describe('in-view refraction under a sheet or dialog', () => {
  const inFull = (node: React.ReactNode) => render(<GlassModeContext.Provider value="full">{node}</GlassModeContext.Provider>);

  it('stops while a modal overlay is open and asks again once it is gone', () => {
    // jsdom has no IntersectionObserver, so an in-view surface counts as visible.
    inFull(
      <LiquidGlass variant="card" refract="in-view">
        hero
      </LiquidGlass>,
    );
    expect(activeRefractCount()).toBe(1);
    let release: () => void = () => undefined;
    act(() => {
      release = holdModalOverlay();
    });
    expect(activeRefractCount()).toBe(0);
    act(() => release());
    expect(activeRefractCount()).toBe(1);
  });

  it('leaves chrome refraction alone', () => {
    inFull(<LiquidGlass variant="navbar">bar</LiquidGlass>);
    let release: () => void = () => undefined;
    act(() => {
      release = holdModalOverlay();
    });
    expect(activeRefractCount()).toBe(1);
    act(() => release());
  });

  it('a reset drops every hold and a release from before it does nothing', () => {
    const stale = holdModalOverlay();
    resetModalOverlay();
    expect(isModalOverlayOpen()).toBe(false);
    const fresh = holdModalOverlay();
    stale();
    expect(isModalOverlayOpen()).toBe(true);
    fresh();
    expect(isModalOverlayOpen()).toBe(false);
  });
});
