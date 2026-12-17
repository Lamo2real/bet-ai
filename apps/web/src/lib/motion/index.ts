/** Motion system (design system 8). Every helper honours the same reduced-motion rule as the CSS. */
export { DUR, EASE, RISE, STAGGER_STEP, STAGGER_CAP, staggerDelay, exitDuration } from './tokens';
export { getMotionPreference, prefersReducedMotion, useMotionPreference } from './preference';
export type { MotionPreference } from './preference';
export { startViewTransition } from './viewTransition';
export { usePresence, PRESENCE_SAFETY_MS } from './usePresence';
export type { Presence, PresenceState, PresenceOptions } from './usePresence';
export { useFlip, playFlip, flipDelta } from './useFlip';
export { useInViewOnce, hasBeenSeen } from './useInViewOnce';
export { useSeenOnce, useNewKeys, resetSessionSeen } from './sessionSeen';
export { useScrollingFlag, installScrollingFlag } from './useScrollingFlag';
export { usePointerRim, installPointerRim, hasFinePointer } from './usePointerRim';
export { diffDecimalString, decimalDirection } from './decimalDiff';
export type { DiffChar, DecimalDirection } from './decimalDiff';
export { useDeadlineProgress, deadlineProgress } from './useDeadlineProgress';
export type { DeadlineProgress } from './useDeadlineProgress';
export { useModalOverlayFlag, isModalOverlayOpen, subscribeModalOverlay, holdModalOverlay } from './useModalOverlayFlag';
