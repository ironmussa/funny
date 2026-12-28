import type { GitStatusInfo } from '@funny/shared';
import { rootCheckoutKey } from '@funny/shared/git-checkout';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import { joinStatus, threadStatus, type ProjectGitStatus } from './entries';
import { projectComparisonKey } from './keys';
import { getGitData } from './store';

/** Reads of the Git state as of now, for event handlers and store actions. */

/** The status the views show for a thread. */
export function readThreadGitStatus(
  threadId: string,
  layer: DataLayer = getDataLayer(),
): GitStatusInfo | undefined {
  const { checkouts, comparisons } = getGitData(layer);
  const thread = readThreadRow(threadId, layer);
  if (!thread) return undefined;
  return threadStatus(thread, layer.userId, {
    checkout: (key) => checkouts.read(key),
    comparison: (key) => comparisons.read(key),
  });
}

/** The status of a project's own folder. */
export function readProjectGitStatus(
  projectId: string,
  layer: DataLayer = getDataLayer(),
): ProjectGitStatus | undefined {
  const { checkouts, comparisons } = getGitData(layer);
  const comparison = comparisons.read(projectComparisonKey(projectId));
  return comparison && joinStatus(comparison, checkouts.read(rootCheckoutKey(projectId)));
}
