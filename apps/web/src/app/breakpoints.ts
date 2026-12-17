/**
 * Navigation layout per screen width (no React, so the Playwright suite can import it too):
 * - phone   (< 768 px): bottom navbar, no sidebar
 * - tablet  (768 to 1179 px): compact rail
 * - desktop (>= 1180 px): full sidebar
 */
export const PHONE_MAX_WIDTH = 767;
export const DESKTOP_MIN_WIDTH = 1180;

export const PHONE_QUERY = `(max-width: ${PHONE_MAX_WIDTH}.98px)`;
export const DESKTOP_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
