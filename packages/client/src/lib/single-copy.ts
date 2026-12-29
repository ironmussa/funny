/** The part of `import.meta.hot` this needs. Its `data` outlives the module's copies. */
interface CopyRecord {
  data: { evaluated?: boolean };
}

/**
 * Reloads a development page that evaluates the calling module a second time.
 *
 * For a store whose state is spread over several modules, so that keeping the
 * store alone (`createHotStore`) is not enough. Vite evaluates it again when a
 * module it imports is edited, and the page would go on with two copies: the
 * open socket's handlers write to the old one while the components read the new
 * one. No cleanup can prevent it from inside: Vite runs `hot.dispose` only for
 * the module that accepts an update, never for the ones evaluated on the way.
 *
 * Pass `import.meta.hot`: it is undefined in production, where this does nothing.
 */
export function reloadOnSecondCopy(hot: CopyRecord | undefined, reload: () => void): void {
  if (!hot) return;
  if (hot.data.evaluated) reload();
  hot.data.evaluated = true;
}
