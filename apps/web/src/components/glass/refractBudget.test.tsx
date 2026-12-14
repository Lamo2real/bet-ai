import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { REFRACT_BUDGET, activeRefractCount, hasRefractSlot, newRefractId, requestRefract, resetRefractBudget } from './refractBudget';
import { LiquidGlass } from './LiquidGlass';
import { GlassModeContext } from './GlassModeContext';

afterEach(() => resetRefractBudget());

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
