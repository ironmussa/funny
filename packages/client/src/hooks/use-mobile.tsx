import * as React from 'react';

/**
 * The windows that get the phone layout: narrower than Tailwind's `md` (768px),
 * or a phone on its side. The second asks for a touch-only screen no higher than
 * a phone is wide, so a short desktop window and a tablet keep the full app.
 * One query for the shell and for every component, so they never disagree. The
 * `phone:` variant of globals.css repeats it for styles.
 */
export const MOBILE_QUERY =
  '(max-width: 767px), (max-height: 480px) and (hover: none) and (pointer: coarse)';

const subscribeToMobileQuery = (onStoreChange: () => void) => {
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener('change', onStoreChange);
  return () => query.removeEventListener('change', onStoreChange);
};

/** Whether the window gets the phone layout now. In React, `useIsMobile`. */
export const isMobileViewport = () => window.matchMedia(MOBILE_QUERY).matches;

/**
 * Whether focusing a text field opens an on-screen keyboard: a phone, or a
 * touch-only screen (a tablet). Nothing may then take focus on its
 * own, only on a tap: the keyboard would cover the thread the user came to read.
 */
export function opensOnScreenKeyboard(): boolean {
  return isMobileViewport() || window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}

export function useIsMobile() {
  return React.useSyncExternalStore(subscribeToMobileQuery, isMobileViewport, () => false);
}
