/**
 * @domain subdomain: Projects
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 *
 * `funny_request_secret` (openspec agent-secret-requests): an agent asks its
 * thread's owner for a credential. A private card appears in the thread; the
 * owner types the value there, never in the chat. The tool answers at once
 * with the request id; the outcome comes back later as a follow-up naming the
 * environment variable or the file, never the value.
 *
 * Security: the thread comes from the spawn's grant, never from the model.
 * The server decides every refusal (owner's runner or the thread's sandbox,
 * valid name, limits) and only the owner's browser session answers.
 */

import { SECRET_REQUEST_REASON_MAX_LENGTH } from '@funny/shared/contracts/secret-requests';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { isString } from '../lib/value-guards.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import {
  OLD_SERVER_REFUSAL,
  noteSecretRequestsSupport,
} from './agent-startup/secret-requests-support.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

export const SECRET_TOOL_INSTRUCTIONS =
  'Ask for a missing credential with funny_request_secret, never in the chat.';

/** Shown on the request card in the thread, so `secret_request:` lines stay parseable. */
const SECRET_REQUEST_LINE = 'secret_request:';

function result(text: string, isError = false): AgentToolResult {
  return { content: [{ type: 'text', text }], ...(isError && { isError: true }) };
}

export function secretToolDefinition(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition {
  return {
    name: 'funny_request_secret',
    description:
      'Ask the user for a secret (API key, token, password) through a private card in ' +
      'this thread; the value never appears in the chat or reaches you as text. Returns ' +
      'at once: the outcome arrives later as a message, so end your turn if you cannot ' +
      'go on without it. `delivery: "secret"` saves it ' +
      'as a project secret, in your environment as $NAME from that message on (needs a ' +
      'project). `delivery: "file"` writes it to "$FUNNY_SECRET_FILES_DIR/<id>" for 24 ' +
      'hours, for one-off commands: use it as "$(cat "$FUNNY_SECRET_FILES_DIR/<id>")" ' +
      'inside the command and never print it.',
    schema: {
      name: z.string().min(1).max(128).describe('Environment variable name, e.g. STRIPE_API_KEY.'),
      reason: z
        .string()
        .min(1)
        .max(SECRET_REQUEST_REASON_MAX_LENGTH)
        .describe('One line the user reads on the card: what the secret is and why you need it.'),
      delivery: z
        .enum(['secret', 'file'])
        .default('secret')
        .describe('"secret": a project secret in your environment. "file": a file for 24 hours.'),
    },
    run: async (args) => {
      let response: any;
      try {
        response = await request('data:secret_request_create', {
          threadId: ctx.threadId,
          name: args.name,
          reason: args.reason,
          delivery: args.delivery ?? 'secret',
        });
      } catch (error) {
        return transportFailure(
          ctx.threadId,
          error instanceof Error ? error.message : String(error),
        );
      }
      log.info('funny_request_secret', {
        namespace: 'agent-secret-tools',
        threadId: ctx.threadId,
        secretName: args.name,
        refused: !!response?.error,
      });
      return answerOf(response);
    },
  };
}

/** The request did not reach the server, or an older server does not know it. */
function transportFailure(threadId: string, message: string): AgentToolResult {
  if (message === OLD_SERVER_REFUSAL) {
    noteSecretRequestsSupport(false);
    return result('This funny server does not take secret requests yet.', true);
  }
  log.warn('funny_request_secret failed', {
    namespace: 'agent-secret-tools',
    threadId,
    error: message,
  });
  return result('Could not ask the user for the secret.', true);
}

/** What the agent reads from the server's answer: the request id, or the refusal. */
function answerOf(response: any): AgentToolResult {
  if (!response || response.error) {
    return result(
      isString(response?.message) ? response.message : 'Could not ask for the secret.',
      true,
    );
  }
  if (response.existing === 'saved' || response.existing === 'delivered') {
    return existingFileAnswer(response);
  }
  return result(
    [
      `${SECRET_REQUEST_LINE} ${String(response.id)}`,
      `Asked the user for ${String(response.name)} on a private card in this thread. ` +
        'Nothing is answered yet: you will get a message when they answer, decline, or ' +
        'the request expires in 30 minutes. Do not ask for it in the chat meanwhile. ' +
        'If you need it to continue, end your turn now: the value cannot reach this ' +
        'run, only the one that answer starts. Otherwise go on with work that does ' +
        'not need it.',
    ].join('\n'),
  );
}

/**
 * The user already gave this secret as a file that is still live: no card was
 * shown, the agent is told where it is. A `saved` one is written when the
 * agent's next turn starts (the answer's message starts it).
 */
function existingFileAnswer(response: any): AgentToolResult {
  const id = String(response.id);
  const path = `$FUNNY_SECRET_FILES_DIR/${id}`;
  const until = isString(response.expiresAt) ? ` until ${response.expiresAt}` : '';
  const where =
    response.existing === 'delivered'
      ? `It is already in the file "${path}"${until}.`
      : `It will be in the file "${path}"${until}, written when your next turn starts: ` +
        'if the file is not there yet and you need it to continue, end your turn.';
  return result(
    [
      `${SECRET_REQUEST_LINE} ${id}`,
      `The user already gave you ${String(response.name)}; no card was shown. ${where} ` +
        'Read it only inside the command that needs it, for example ' +
        `tool --token "$(cat "${path}")". Never print it, copy it or write it anywhere else.`,
    ].join('\n'),
  );
}
