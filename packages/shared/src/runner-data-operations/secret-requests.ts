/**
 * Secret requests (openspec agent-secret-requests): an agent asks its thread's
 * owner for a credential through a private card, and the runner takes the
 * answered `file` values before an agent start. The value never travels from
 * the runner to the server; only `data:secret_files_take` carries values, from
 * the server, once each.
 */

import { z } from 'zod';

import { defineDataOperation, returns, type AgentToolAnswer } from './define.js';
import { id, text, threadCommand } from './fields.js';
import { readThreadId, sendInputThreadId } from './wire.js';

/** An answered `file` request, as the runner writes it to disk. */
export interface SecretFileValue {
  requestId: string;
  name: string;
  value: string;
}

export const SECRET_REQUEST_OPERATIONS = [
  // The service refuses an invalid name, a reason too long, an unknown
  // delivery or a limit reached, with an answer the agent reads.
  defineDataOperation({
    name: 'data:secret_request_create',
    kind: 'secretRequestCreate',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: z.object({ threadId: id, name: text, reason: text, delivery: text }),
    output: returns<
      AgentToolAnswer<
        'data:secret_request_create_response',
        {
          id: string;
          name: string;
          delivery: string;
          expiresAt: string;
          /**
           * Set when the answer is a live `file` the owner already gave
           * (`saved`: written at the next start; `delivered`: on disk), not a
           * new card. `expiresAt` is then the file's.
           */
          existing?: 'saved' | 'delivered';
        }
      >
    >(),
    toWire: (input) => ({
      threadId: input.threadId,
      name: input.name,
      reason: input.reason,
      delivery: input.delivery,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      name: value.name,
      reason: value.reason,
      delivery: value.delivery,
    }),
  }),
  // An agent asks its owner to delete a project secret (`funny_delete_secret`):
  // nothing is deleted until the owner approves the card. The service takes the
  // owner and the project from the thread's row; an unknown name or scope is
  // refused with an answer the agent reads. Never from a sandbox: what runs
  // there is readable and steerable by others.
  defineDataOperation({
    name: 'data:request_secret_deletion',
    kind: 'requestSecretDeletion',
    scope: 'refs',
    sandbox: 'never',
    persistent: false,
    input: z.object({ threadId: id, name: text, scope: text, reason: text }),
    output: returns<
      AgentToolAnswer<
        'data:request_secret_deletion_response',
        {
          id: string;
          name: string;
          scope: 'user' | 'project';
          /** The other scope has a secret of this name too, which stays. */
          otherScopeRemains: boolean;
        }
      >
    >(),
    toWire: (input) => ({
      threadId: input.threadId,
      name: input.name,
      scope: input.scope,
      reason: input.reason,
    }),
    fromWire: (value) => ({
      threadId: value.threadId,
      name: value.name,
      scope: value.scope,
      reason: value.reason,
    }),
  }),
  // The handler adds the owner check `refs` does not make, as for project secrets.
  defineDataOperation({
    name: 'data:secret_files_take',
    kind: 'secretFilesTake',
    scope: 'refs',
    sandbox: 'allowed',
    persistent: false,
    input: threadCommand,
    output: returns<
      | { type: 'data:secret_files_take_response'; files: SecretFileValue[] }
      | { type: 'data:secret_files_take_response'; error: string; message: string }
    >(),
    toWire: sendInputThreadId,
    fromWire: readThreadId,
  }),
] as const;
