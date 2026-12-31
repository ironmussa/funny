import { errAsync, okAsync } from 'neverthrow';

import type { OwnTemplate, TemplateLedger } from '../template-ledger.js';

/** A ledger that lasts as long as its object: keep it across managers to act as one server that restarts. */
export function createMemoryTemplateLedger(
  opts: { failWrites?: boolean } = {},
): TemplateLedger & { refs(accountKey: string): string[] } {
  const accounts = new Map<string, OwnTemplate[]>();
  const of = (accountKey: string) => accounts.get(accountKey) ?? [];
  const without = (accountKey: string, ref: string) => of(accountKey).filter((t) => t.ref !== ref);
  return {
    refs: (accountKey) => of(accountKey).map((t) => t.ref),
    list: (accountKey) => okAsync([...of(accountKey)]),
    record(accountKey, template) {
      if (opts.failWrites) return errAsync('database is locked');
      accounts.set(accountKey, [...without(accountKey, template.ref), template]);
      return okAsync(undefined);
    },
    forget(accountKey, ref) {
      accounts.set(accountKey, without(accountKey, ref));
      return okAsync(undefined);
    },
  };
}
