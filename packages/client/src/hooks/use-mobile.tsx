import * as React from 'react';

const MOBILE_BREAKPOINT = 768;
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

const subscribeToMobileQuery = (onStoreChange: () => void) => {
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener('change', onStoreChange);
  return () => query.removeEventListener('change', onStoreChange);
};

const getMobileSnapshot = () => window.matchMedia(MOBILE_QUERY).matches;

/**
 * Whether focusing a text field opens an on-screen keyboard: a phone-sized window, or a
 * touch-only screen (a phone on its side, a tablet). Nothing may then take focus on its
 * own, only on a tap: the keyboard would cover the thread the user came to read.
 */
export function opensOnScreenKeyboard(): boolean {
  return getMobileSnapshot() || window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}

export function useIsMobile() {
  return React.useSyncExternalStore(subscribeToMobileQuery, getMobileSnapshot, () => false);
}
