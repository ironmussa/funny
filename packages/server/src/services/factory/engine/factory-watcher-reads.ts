/**
 * What the steps of one watcher tick read of the repository together: the
 * default branch's head, asked at most once, and the tick's issues in batches.
 * Made for one tick of one factory and dropped with it, so the next tick asks
 * again and no other factory or reader gets this one's answers.
 *
 * @domain subdomain: Issue Factory
 * @domain type: app-service
 * @domain layer: application
 */

import type { ResultAsync } from 'neverthrow';

import { log } from '../../../lib/logger.js';
import { flowReadsOf, type LoadFactoryFlowDeps } from '../flow/index.js';
import type {
  FactoryHost,
  FactoryIssueDetail,
  FactoryRepoReader,
  HostCallError,
} from '../host/index.js';

type Head = ResultAsync<{ branch: string; sha: string }, HostCallError>;

export interface TickReads {
  /** The factory's enabler, whose access caps every read. */
  reader: FactoryRepoReader;
  /** The default branch and its commit, as first read in this tick (a failure included). */
  defaultBranchHead(): Head;
  /** The flow and definition loaders' reads, at the tick's head. */
  flows: LoadFactoryFlowDeps;
}

export function createTickReads(
  github: Pick<FactoryHost, 'defaultBranchHead' | 'readDefaultBranchFile' | 'readFileAt'>,
  reader: FactoryRepoReader,
): TickReads {
  let head: Head | undefined;
  const defaultBranchHead = () => (head ??= github.defaultBranchHead(reader));
  return {
    reader,
    defaultBranchHead,
    flows: { ...flowReadsOf(github, reader), defaultBranchHead },
  };
}

/**
 * The issues `numbers` as they are now, read together. One that could not be
 * read is not in the map: the caller leaves it as it is for the next tick,
 * never as closed or answered. `why` names the read in the log of a failure.
 */
export async function readIssuesNow(
  github: Pick<FactoryHost, 'getIssues'>,
  reader: FactoryRepoReader,
  numbers: readonly number[],
  why: string,
): Promise<Map<number, FactoryIssueDetail>> {
  return (await tryReadIssues(github, reader, numbers, why)) ?? new Map();
}

/** As `readIssuesNow`, for a caller that tells a failed read (null) from issues that are not there. */
export async function tryReadIssues(
  github: Pick<FactoryHost, 'getIssues'>,
  reader: FactoryRepoReader,
  numbers: readonly number[],
  why: string,
): Promise<Map<number, FactoryIssueDetail> | null> {
  if (numbers.length === 0) return new Map();
  const read = await github.getIssues(reader, numbers);
  if (read.isOk()) return read.value;
  log.warn('Issue factory could not read issues, it looks at them again next tick', {
    namespace: 'factory',
    projectId: reader.projectId,
    why,
    issues: numbers,
    error: read.error.message,
  });
  return null;
}
