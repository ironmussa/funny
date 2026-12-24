/**
 * The repository's factory definition as the settings SHOW it. Reading it takes
 * GitHub 0.4-2 s, and the settings waited for it every time they were opened.
 * They are answered with the last one read instead, which is read again in the
 * background; when it changed, the browser is told to read the settings again.
 *
 * For display only: what the factory acts on (admission, a run's flow) reads
 * the definition itself and never gets a kept one.
 */
import type { LoadedFactoryDefinition } from '../flow/index.js';
import { noticeFactoryChange } from '../notices/index.js';

type Loaded = LoadedFactoryDefinition | null;

export function createDefinitionView(
  load: (factoryId: string | null, projectId: string, userId: string) => Promise<Loaded>,
) {
  /** The last definition read of each factory. One that could not be read is not kept. */
  const kept = new Map<string, LoadedFactoryDefinition>();
  const reading = new Map<string, Promise<Loaded>>();

  /** Read it now, once for the callers that ask together. */
  function refresh(factoryId: string, projectId: string, userId: string): Promise<Loaded> {
    const running = reading.get(factoryId);
    if (running) return running;
    const read = load(factoryId, projectId, userId)
      .then((loaded) => {
        const before = kept.get(factoryId);
        if (loaded) kept.set(factoryId, loaded);
        else kept.delete(factoryId);
        // Whoever was answered with the kept one shows something else now.
        if (before && JSON.stringify(before) !== JSON.stringify(loaded)) {
          noticeFactoryChange({ factoryId, kind: 'settings' });
        }
        return loaded;
      })
      .finally(() => reading.delete(factoryId));
    reading.set(factoryId, read);
    return read;
  }

  return async (factoryId: string | null, projectId: string, userId: string): Promise<Loaded> => {
    // A factory never saved has no id to keep it by, nor to tell a change of.
    if (!factoryId) return load(null, projectId, userId);
    const known = kept.get(factoryId);
    const read = refresh(factoryId, projectId, userId);
    if (!known) return read;
    // Nobody waits for this one: a failure leaves the kept answer in place.
    read.catch(() => {});
    return known;
  };
}
