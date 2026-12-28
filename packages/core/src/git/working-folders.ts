/**
 * The folders where this process has a command at work, so the cleanup of a
 * repository (`maintenance.ts`) can wait for them. `process.ts` notes every
 * command it runs but git's reads and fetches. Work of several commands, or
 * one started without `process.ts`, notes itself.
 */

/** How many pieces of work each folder has. */
const working = new Map<string, number>();

/** Notes that work goes on in `cwd` until the returned function is called. */
export function startWorkingIn(cwd: string): () => void {
  working.set(cwd, (working.get(cwd) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (working.get(cwd) ?? 1) - 1;
    if (left > 0) working.set(cwd, left);
    else working.delete(cwd);
  };
}

/** Runs `work`, noted in `cwd` until it settles. */
export async function workIn<T>(cwd: string | undefined, work: () => Promise<T>): Promise<T> {
  if (!cwd) return work();
  const end = startWorkingIn(cwd);
  try {
    return await work();
  } finally {
    end();
  }
}

/** The folders with work going on now. */
export function workingFolders(): string[] {
  return [...working.keys()];
}
