import { afterEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { resetDrawn, useDrawOnChange } from './useDrawOnChange';

afterEach(() => resetDrawn());

describe('useDrawOnChange', () => {
  it('draws when first shown and when the status changes, never on a same-status refetch', () => {
    const view = renderHook(({ s }) => useDrawOnChange('db', s), { initialProps: { s: 'OK' } });
    expect(view.result.current).toBe(true);
    view.unmount();
    // A revisit with the same status does not redraw.
    const again = renderHook(({ s }) => useDrawOnChange('db', s), { initialProps: { s: 'OK' } });
    expect(again.result.current).toBe(false);
    again.rerender({ s: 'OK' });
    expect(again.result.current).toBe(false);
    again.rerender({ s: 'DOWN' });
    expect(again.result.current).toBe(true);
  });
});
