import { forwardRef } from 'react';
import { Link, NavLink, type LinkProps, type NavLinkProps } from 'react-router-dom';
import { usePrefetchHandlers } from './usePrefetch';

function target(to: LinkProps['to']): string {
  return typeof to === 'string' ? to : `${to.pathname ?? '/'}${to.search ?? ''}`;
}

/**
 * NavLink for the navigation (sidebar, rail, phone bar, More sheet). Pointing at it, focusing it or
 * touching it prefetches the page and its data (usePrefetchHandlers). Moving between tabs is an
 * instant cut, as in a native tab bar: no view transition, so the new page is painted on the next frame.
 */
export const TabLink = forwardRef<HTMLAnchorElement, NavLinkProps>(function TabLink(props, ref) {
  const handlers = usePrefetchHandlers(target(props.to));
  return (
    <NavLink
      ref={ref}
      {...props}
      onPointerEnter={(e) => { handlers.onPointerEnter(); props.onPointerEnter?.(e); }}
      onFocus={(e) => { handlers.onFocus(); props.onFocus?.(e); }}
      onTouchStart={(e) => { handlers.onTouchStart(); props.onTouchStart?.(e); }}
      onClick={(e) => { handlers.onClick(); props.onClick?.(e); }}
    />
  );
});

/** Plain Link with the same prefetch (the brand mark, Stop betting). It never takes aria-current. */
export const PrefetchLink = forwardRef<HTMLAnchorElement, LinkProps>(function PrefetchLink(props, ref) {
  const handlers = usePrefetchHandlers(target(props.to));
  return (
    <Link
      ref={ref}
      {...props}
      onPointerEnter={(e) => { handlers.onPointerEnter(); props.onPointerEnter?.(e); }}
      onFocus={(e) => { handlers.onFocus(); props.onFocus?.(e); }}
      onTouchStart={(e) => { handlers.onTouchStart(); props.onTouchStart?.(e); }}
      onClick={(e) => { handlers.onClick(); props.onClick?.(e); }}
    />
  );
});
