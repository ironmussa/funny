/**
 * The calls the factory's clean-merge check makes on the code host
 * (`factory-clean-merge.ts`): every merge it makes again has the tree `clean`,
 * and a commit under check has it too unless `trees` says another.
 */
import { okAsync } from 'neverthrow';

import type { FactoryQueuePortDeps } from '../../services/factory/engine/factory-queue-port.js';
import type { FactoryLandingHost } from '../../services/factory/host/index.js';
import { createFakeHost } from './fake-integration.js';

export function cleanMergeHost(trees: Record<string, string> = {}) {
  const branches = new Set<string>();
  const calls: string[] = [];
  const host = {
    sameTreeCommit: (_repo: string, sha: string) => okAsync(`start-${sha}`),
    setBranch: (_repo: string, name: string, sha: string) => {
      branches.add(name);
      calls.push(`set ${sha}`);
      return okAsync(undefined);
    },
    mergeRefInto: (_repo: string, _branch: string, ref: string) => {
      calls.push(`merge ${ref}`);
      return okAsync({ kind: 'merged' as const, sha: 'remade' });
    },
    treeOf: (_repo: string, sha: string) => okAsync(trees[sha] ?? 'clean'),
    deleteBranch: (_repo: string, name: string) => {
      branches.delete(name);
      return okAsync(undefined);
    },
  };
  return {
    integrationFor: (owner: { userId: string }): FactoryLandingHost => ({
      ...createFakeHost().as(owner.userId),
      ...host,
    }),
    calls,
    branches,
  };
}

/** What the queue port asks of a batch member besides its records: no comment waits, no history lost. */
export const nothingHolds = {
  unhandledComments: async () => false,
  contains: async () => true,
} satisfies Pick<FactoryQueuePortDeps, 'unhandledComments' | 'contains'>;
