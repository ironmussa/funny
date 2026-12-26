/**
 * What the steps of one watcher tick share (issue #777): the default branch's
 * head, for one reader and one tick, and issues read together.
 */
import { describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import {
  createTickReads,
  readIssuesNow,
} from '../../../services/factory/engine/factory-watcher-reads.js';
import type { FactoryRepoReader, HostCallError } from '../../../services/factory/host/index.js';

const alice = { repo: 'o/r', ownerId: 'alice', projectId: 'p1' };
const bob = { repo: 'o/r', ownerId: 'bob', projectId: 'p1' };
const failure: HostCallError = { kind: 'transient', message: 'GitHub answered 502' };

/** A host that records who asked for the head; each answer is a new commit. */
function host(options: { fails?: boolean } = {}) {
  const asked: string[] = [];
  return {
    asked,
    port: {
      defaultBranchHead: (reader: FactoryRepoReader) => {
        asked.push(reader.ownerId);
        return options.fails
          ? errAsync(failure)
          : okAsync({ branch: 'main', sha: `sha-${asked.length}` });
      },
      readDefaultBranchFile: () => okAsync(null),
      readFileAt: (_reader: FactoryRepoReader, path: string, ref: string) =>
        okAsync(`${path}@${ref}`),
    },
  };
}

describe('createTickReads', () => {
  test('the head is asked once for the tick, and the flow reads share it', async () => {
    const { asked, port } = host();
    const reads = createTickReads(port, alice);
    const [first, flow] = await Promise.all([
      reads.defaultBranchHead(),
      reads.flows.defaultBranchHead!(),
    ]);
    expect(first._unsafeUnwrap().sha).toBe('sha-1');
    expect(flow._unsafeUnwrap().sha).toBe('sha-1');
    expect(asked).toEqual(['alice']);
  });

  test('another tick, or another reader, asks for its own: a failure is not kept past its tick', async () => {
    const { asked, port } = host();
    const failed = createTickReads(host({ fails: true }).port, alice);
    expect((await failed.defaultBranchHead()).isErr()).toBe(true);
    const next = await createTickReads(port, alice).defaultBranchHead();
    const other = await createTickReads(port, bob).defaultBranchHead();
    expect(next._unsafeUnwrap().sha).toBe('sha-1');
    expect(other._unsafeUnwrap().sha).toBe('sha-2');
    expect(asked).toEqual(['alice', 'bob']);
  });
});

describe('readIssuesNow', () => {
  test('no issues ask nothing', async () => {
    const getIssues = () => {
      throw new Error('asked');
    };
    expect((await readIssuesNow({ getIssues }, alice, [], 'test')).size).toBe(0);
  });

  test('a failed read knows no issue', async () => {
    const getIssues = () => errAsync(failure);
    expect((await readIssuesNow({ getIssues }, alice, [1, 2], 'test')).size).toBe(0);
  });
});
