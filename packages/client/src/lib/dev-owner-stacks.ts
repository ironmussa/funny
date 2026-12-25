import { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as reactInternals } from 'react';

/**
 * React's development build takes an error stack for every element it creates
 * (up to 10,000 a second), only to say in a warning where the element was
 * written. Opening a thread creates thousands: without the stacks its long frames
 * add up to 92 ms, with them to 166 ms.
 *
 * React stops taking them once its counter passes the limit, so the counter is
 * held there. A warning still names the component, without the lines above it.
 */

declare module 'react' {
  /** Where React keeps the counter; its types leave it out, and some versions have no counter. */
  // eslint-disable-next-line no-underscore-dangle -- the name is React's
  const __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: object | undefined;
}

/** React's own limit: from this many in a second it takes no more. */
const OWNER_STACK_LIMIT = 10_000;
const COUNTER = 'recentlyCreatedOwnerStacks';

/** Whether React had the counter, so its stacks are now off. */
export function stopOwnerStacks(internals = reactInternals): boolean {
  if (!internals || !(COUNTER in internals)) return false;
  return Reflect.defineProperty(internals, COUNTER, {
    configurable: true,
    get: () => OWNER_STACK_LIMIT,
    // React sets it back to 0 every second.
    set: () => {},
  });
}
