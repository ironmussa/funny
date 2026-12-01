/**
 * Compile-time checks of the catalog (`bun run typecheck`). Each
 * `@ts-expect-error` line is a mistake the catalog must refuse; if one starts
 * to compile, the typecheck reports an unused directive.
 */

import { z } from 'zod';

import { defineDataOperation, returns, type OperationKind } from '../define.js';
import type { DataOperationKind, DataOperationName, ListOperationName } from '../index.js';
import { readThreadId, sendInputThreadId } from '../wire.js';

const declared = {
  name: 'data:example',
  kind: 'getThread',
  scope: 'refs',
  sandbox: 'allowed',
  persistent: false,
  input: z.object({ threadId: z.string() }),
  output: returns<{ type: 'data:example_response' }>(),
  toWire: sendInputThreadId,
  fromWire: readThreadId,
} as const;

export const complete = defineDataOperation(declared);

const { scope: _scope, ...withoutScope } = declared;
// @ts-expect-error an operation without a scope rule is not an operation
export const noScope = defineDataOperation(withoutScope);

const { sandbox: _sandbox, ...withoutSandboxRule } = declared;
// @ts-expect-error an operation must say whether a sandbox runner may send it
export const noSandboxRule = defineDataOperation(withoutSandboxRule);

// @ts-expect-error the kind must be a case of the OperationsRequest oneof
export const unknownKind = defineDataOperation({ ...declared, kind: 'getThreadd' });

// @ts-expect-error the name is a `data:` name
export const badName = defineDataOperation({ ...declared, name: 'get_thread' });

type Expect<Check extends true> = Check;
type Covers<Declared> = [Exclude<OperationKind, Declared>] extends [never] ? true : false;

/** The catalog covers every proto case. */
export type Covered = Expect<Covers<DataOperationKind>>;
// @ts-expect-error a proto case without an entry (here: every one but getThread) fails the check
export type NotCovered = Expect<Covers<Exclude<DataOperationKind, 'getThread'>>>;

/** A name outside the catalog is not an operation name. */
// @ts-expect-error not a declared operation
export const typo: DataOperationName = 'data:get_thred';

/** Exactly the seven collection operations are list operations. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type ListOperations = Expect<
  Same<
    ListOperationName,
    | 'data:list_projects'
    | 'data:search_threads'
    | 'data:watcher_list_pending'
    | 'data:watcher_list_due'
    | 'data:watcher_list_by_user'
    | 'data:job_list_running'
    | 'data:job_list_by_user'
  >
>;
