import { observeSlowSyncCalls } from '@funny/shared/lib/slow-sync-call';

/** The names reported while `work` runs, with a clock that makes every call look slow. */
export function slowOperationsOf(work: () => void): string[] {
  const operations: string[] = [];
  let now = 0;
  const stop = observeSlowSyncCalls(
    (_name, _value, { attributes }) => operations.push(attributes.operation),
    () => (now += 100),
  );
  try {
    work();
  } finally {
    stop();
  }
  return operations;
}
