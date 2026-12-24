import { getOriginalConsole } from '@abbacchio/browser-transport';

/** Vite's line for each module it hot-reloads: `[vite] hot updated: …`, `[vite] css hot updated: …`. */
const HOT_UPDATE = /^\[vite\] (css )?hot updated: /;

/**
 * Keep Vite's hot-reload lines out of the telemetry: one per module per save,
 * they were a quarter of every log stored. They still reach the DevTools
 * console, and Vite's other messages (a failed reload) are still captured.
 *
 * Call it once `AbbacchioProvider` captures the console, which replaces its
 * methods. Answers the function that puts the captured method back.
 */
export function keepHotUpdatesLocal(): () => void {
  const captured = console.debug;
  const debug: typeof console.debug = (...args) => {
    // Vite passes its prefix as an argument of its own, or in the message.
    if (HOT_UPDATE.test(args.slice(0, 2).join(' '))) getOriginalConsole().debug(...args);
    else captured(...args);
  };
  console.debug = debug;
  return () => {
    // The provider may have ended its capture first: leave what it restored.
    if (console.debug === debug) console.debug = captured;
  };
}
