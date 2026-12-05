import { createContext } from 'react';

/**
 * Whether the message rows of a thread let the browser skip them while
 * offscreen (`content-visibility: auto`). The browser decides that against the
 * window, horizontally too, so in the grid a column scrolled out sideways had
 * every row skipped and repainted when it came back: the thread blinked and
 * could shift its scroll position. The grid turns it off; the frozen viewer's
 * vertical freezing (`FrozenMessage`) still bounds what a long thread keeps live.
 */
export const OffscreenRowSkippingContext = createContext(true);
