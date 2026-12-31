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
import type { SecretValue } from '@funny/shared/project-secrets';
import type { Result } from 'neverthrow';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { isString } from '../lib/value-guards.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import { loadProjectSecrets } from './agent-startup/project-secrets.js';
import {
  listSecretFiles,
  secretFilesDirFor,
  type SecretFileEntry,
} from './agent-startup/secret-files.js';
import {
  OLD_SERVER_REFUSAL,
  noteSecretRequestsSupport,
} from './agent-startup/secret-requests-support.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

export const SECRET_TOOL_INSTRUCTIONS =
  'Credentials: funny_list_secrets, then funny_request_secret (never in the chat).';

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
      'go on without it. Check funny_list_secrets first: do not ask for one you already ' +
      'have. `delivery: "secret"` (the default) saves it as a project secret, in your ' +
      'environment as $NAME from that message on, and in every later thread of the ' +
      'project (needs a project): use it for any credential this or another thread may ' +
      'use again (a cloud or deploy token, an API key). `delivery: "file"` writes it to ' +
      '"$FUNNY_SECRET_FILES_DIR/<id>" for 24 hours, for THIS thread only (threads you ' +
      'start do not see it): only for a one-off use, as ' +
      '"$(cat "$FUNNY_SECRET_FILES_DIR/<id>")" inside the command, never printed.',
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
        .describe(
          '"secret": a project secret in your environment (reusable). "file": a file of this thread for 24 hours (one-off).',
        ),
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

// ── funny_list_secrets ───────────────────────────────────────────

/** What `funny_list_secrets` reads; tests give fixed answers. */
export interface ListSecretsSources {
  /** The project secrets the thread's agent receives: names and descriptions only are used. */
  projectSecrets: (threadId: string) => Promise<Result<SecretValue[], string>>;
  /** The thread's live secret files. */
  secretFiles: (userId: string, threadId: string) => Promise<SecretFileEntry[]>;
}

const defaultListSources: ListSecretsSources = {
  projectSecrets: (threadId) => loadProjectSecrets(threadId),
  secretFiles: (userId, threadId) => listSecretFiles(secretFilesDirFor(userId, threadId)),
};

/**
 * `funny_list_secrets`: the credentials the thread already has, by name, so
 * the agent does not ask the owner again for one it was given (an agent asked
 * again for a token it had as a file, after its context was summarized, and
 * searched the system keyring for it). Never a value: a project secret's value
 * is read with the list and dropped here.
 */
export function listSecretsToolDefinition(
  ctx: AgentToolContext,
  sources: ListSecretsSources = defaultListSources,
): AgentToolDefinition {
  return {
    name: 'funny_list_secrets',
    description:
      'List the credentials this thread already has, by name, never their values: the ' +
      "project's secrets (environment variables) and this thread's secret files. Call it " +
      'before funny_request_secret, and instead of searching the system keyring or the disk.',
    schema: {},
    run: async () => {
      const [secrets, files] = await Promise.all([
        sources.projectSecrets(ctx.threadId),
        sources.secretFiles(ctx.userId, ctx.threadId).catch((): SecretFileEntry[] => []),
      ]);
      log.info('funny_list_secrets', {
        namespace: 'agent-secret-tools',
        threadId: ctx.threadId,
        projectSecrets: secrets.isOk() ? secrets.value.length : -1,
        secretFiles: files.length,
      });
      return result(renderSecretList(secrets, files));
    },
  };
}

/** The list the agent reads: names, descriptions and file paths, never a value. */
function renderSecretList(
  secrets: Result<SecretValue[], string>,
  files: SecretFileEntry[],
): string {
  const lines = [...projectSecretLines(secrets), ...secretFileLines(files)];
  const any = (secrets.isOk() && secrets.value.length > 0) || files.length > 0;
  if (any) lines.push('Use one of these when it fits before asking with funny_request_secret.');
  return lines.join('\n');
}

function projectSecretLines(secrets: Result<SecretValue[], string>): string[] {
  if (secrets.isErr()) return [`Project secrets: could not be read (${secrets.error}).`];
  if (secrets.value.length === 0) return ['Project secrets: none.'];
  return [
    'Project secrets (environment variables, as $NAME):',
    ...secrets.value.map(({ name, description }) =>
      description ? `- ${name}: ${description}` : `- ${name}`,
    ),
    'One saved while this turn runs is in your environment from your next turn on.',
  ];
}

function secretFileLines(files: SecretFileEntry[]): string[] {
  if (files.length === 0) return ['Secret files of this thread: none.'];
  return [
    'Secret files of this thread (read one only inside the command that needs it, as ' +
      '"$(cat "$FUNNY_SECRET_FILES_DIR/<id>")"; never print it):',
    ...files.map(
      (file) =>
        `- ${file.name ?? '(unnamed)'}: $FUNNY_SECRET_FILES_DIR/${file.requestId} until ${file.expiresAt}`,
    ),
  ];
}

// ── funny_delete_secret ──────────────────────────────────────────

const deleteRefusalSchema = z.object({ error: z.string(), message: z.string() });
const deletionAskedSchema = z.object({
  id: z.string(),
  name: z.string(),
  scope: z.enum(['user', 'project']),
  otherScopeRemains: z.boolean(),
});

/**
 * `funny_delete_secret`: asks the owner, on a card like `funny_request_secret`'s,
 * to delete a project secret. Only their browser session approves it; the
 * outcome comes back as a follow-up.
 */
export function deleteSecretToolDefinition(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition {
  return {
    name: 'funny_delete_secret',
    description:
      "Ask the user to delete one of this project's secrets by name. A card in this thread " +
      'shows it, and nothing is deleted until they approve; the outcome arrives later as a ' +
      'message. Only when the user asked for it: the value cannot be recovered. ' +
      '`scope: "user"` (the default) is their personal secret; `"project"` is the one every ' +
      'member shares, and needs admin access. It does not revoke the credential where it was ' +
      'issued, nor delete a secret file (those go after 24 hours).',
    schema: {
      name: z
        .string()
        .min(1)
        .max(128)
        .describe('The secret name, as funny_list_secrets prints it, e.g. STRIPE_API_KEY.'),
      scope: z
        .enum(['user', 'project'])
        .default('user')
        .describe('"user": the owner\'s personal secret. "project": the shared one.'),
      reason: z
        .string()
        .min(1)
        .max(SECRET_REQUEST_REASON_MAX_LENGTH)
        .describe('One line the user reads on the card: why it should be deleted.'),
    },
    run: async (args) => {
      const failed = (message: string) => {
        log.warn('funny_delete_secret failed', {
          namespace: 'agent-secret-tools',
          threadId: ctx.threadId,
          error: message,
        });
        return result(
          message === OLD_SERVER_REFUSAL
            ? 'This funny server does not take deletion requests yet. The user can do it in the project settings.'
            : 'Could not ask the user to delete the secret.',
          true,
        );
      };
      let response: unknown;
      try {
        response = await request('data:request_secret_deletion', {
          threadId: ctx.threadId,
          name: args.name,
          scope: args.scope ?? 'user',
          reason: args.reason,
        });
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
      const refusal = deleteRefusalSchema.safeParse(response);
      log.info('funny_delete_secret', {
        namespace: 'agent-secret-tools',
        threadId: ctx.threadId,
        secretName: args.name,
        refused: refusal.success,
      });
      if (refusal.success) return result(refusal.data.message, true);
      const asked = deletionAskedSchema.safeParse(response);
      return asked.success ? result(deletionAskedText(asked.data)) : failed('unreadable answer');
    },
  };
}

function deletionAskedText(asked: z.infer<typeof deletionAskedSchema>): string {
  const { id, name, scope, otherScopeRemains } = asked;
  const lines = [
    `${SECRET_REQUEST_LINE} ${id}`,
    `Asked the user to approve deleting the ${scope === 'user' ? 'personal' : 'shared'} project ` +
      `secret ${name}, on a card in this thread. Nothing is deleted yet: you will get a message ` +
      'when they approve, decline, or the request expires in 30 minutes. Do not say it is deleted ' +
      'before that.',
  ];
  if (otherScopeRemains) {
    lines.push(
      `There is also a ${scope === 'user' ? 'shared' : 'personal'} secret named ${name}, which stays.`,
    );
  }
  return lines.join('\n');
}
