/**
 * @domain subdomain: Agent Tooling
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The `funny-artifact` command (openspec form-artifacts): a thread's agent
 * makes a form from a questionnaire file and reads the answers back, with a
 * shell command instead of an MCP tool, so it adds nothing to the agent's tool
 * list and works with every provider.
 *
 * The command is a small script the runner writes once. It runs as the agent,
 * reads the questionnaire with the agent's own file access, and posts it to a
 * route on the loopback listener of `agent-mcp-http.ts`. The route knows the
 * thread from a per-thread bearer token (separate from the MCP token, and in
 * the environment only of a thread that may use the command) and asks the
 * server over the data channel. The server decides everything else, as the
 * thread's owner.
 */

import { randomBytes } from 'crypto';
import { chmod, mkdir, writeFile } from 'fs/promises';
import { join } from 'path';

import { BOARD_MAX_TITLE_LENGTH, FORM_MAX_SOURCE_LENGTH } from '@funny/shared/contracts/artifacts';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { mountAgentHttpRoute } from './agent-mcp-http.js';
import { OLD_SERVER_REFUSAL } from './agent-startup/secret-requests-support.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

const NS = 'agent-artifact-command';
const ROUTE_PREFIX = '/agent/artifacts/';
/** A questionnaire of the largest size, as JSON in UTF-8, with room to spare. */
const MAX_BODY_BYTES = FORM_MAX_SOURCE_LENGTH * 4 + 4096;
const OLD_SERVER_MESSAGE = 'This funny server does not serve artifacts yet.';

/** The script behind the command. Plain JavaScript, run by the runner's own Bun. */
const SCRIPT = `// Funny: make a form artifact from a questionnaire, or read its answers;
// draw a board in this thread (board-artifacts).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const USAGE = [
  'Usage:',
  '  funny-artifact form <questionnaire.md> [--label <who the link is for>]',
  '  funny-artifact answers <artifact-id> [--out <directory>]',
  '  funny-artifact board create --title <title> [<blocks.json>]',
  '  funny-artifact board edit <board-id> <edit.json | ->',
  '  funny-artifact board show <board-id> [--out <directory>]',
].join('\\n');

function fail(message) {
  process.stderr.write(message + '\\n');
  process.exit(1);
}

function parse(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      flags[arg.slice(2)] = argv[i + 1] ?? '';
      i += 1;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function call(path, body) {
  const base = process.env.FUNNY_AGENT_API_URL;
  const token = process.env.FUNNY_AGENT_API_TOKEN;
  if (!base || !token) fail('funny-artifact is not available in this thread.');
  let response;
  try {
    response = await fetch(base + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    fail('Could not reach the funny runner: ' + String(error));
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) fail(typeof answer.error === 'string' ? answer.error : 'The request failed.');
  return answer;
}

/** A file of the working directory: a board never reads or writes outside it. */
function inside(file) {
  const cwd = resolve('.');
  const path = resolve(file);
  if (path !== cwd && !path.startsWith(cwd + sep)) fail(file + ' is outside the working directory.');
  return path;
}

async function readInput(file) {
  if (file === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  }
  try {
    return await readFile(inside(file), 'utf8');
  } catch (error) {
    fail('Could not read ' + file + ': ' + String(error));
  }
}

function describeWrite(got, heading) {
  const lines = [heading, 'Board id: ' + got.board.id, 'Version: ' + got.board.version];
  if (got.targetId) lines.push('Target: ' + got.targetId);
  if (got.childIds && got.childIds.length) lines.push('Also written: ' + got.childIds.join(', '));
  if (!got.targetId) {
    for (const block of got.board.document) lines.push('- ' + block.id + ' (' + block.type + ')');
  }
  return lines.join('\\n') + '\\n';
}

async function board(sub, positional, flags) {
  if (sub === 'create') {
    if (!flags.title) fail(USAGE);
    const documentJson = positional[0] ? await readInput(positional[0]) : undefined;
    const got = await call('/agent/artifacts/board-create', { title: flags.title, documentJson });
    process.stdout.write(describeWrite(got, 'Board created: ' + got.board.title));
  } else if (sub === 'edit') {
    const [id, file] = positional;
    if (!id || !file) fail(USAGE);
    const editJson = await readInput(file);
    const got = await call('/agent/artifacts/board-edit', { artifactId: id, editJson });
    process.stdout.write(describeWrite(got, 'Board edited: ' + got.board.title));
  } else if (sub === 'show') {
    const id = positional[0];
    if (!id) fail(USAGE);
    const got = await call('/agent/artifacts/board-show', { artifactId: id });
    const out = inside(flags.out || '.');
    await mkdir(out, { recursive: true });
    const path = join(out, 'board-' + got.board.id + '.json');
    await writeFile(path, JSON.stringify(got.board.document, null, 2) + '\\n');
    process.stdout.write(
      [got.board.title + ' (version ' + got.board.version + ')', 'Document -> ' + path].join('\\n') +
        '\\n',
    );
  } else {
    fail(USAGE);
  }
}

const slug = (text) =>
  String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

const [command, ...rest] = process.argv.slice(2);
const { positional, flags } = parse(rest);

if (command === 'form') {
  const file = positional[0];
  if (!file) fail(USAGE);
  let markdown;
  try {
    markdown = await readFile(resolve(file), 'utf8');
  } catch (error) {
    fail('Could not read ' + file + ': ' + String(error));
  }
  const made = await call('/agent/artifacts/form', { markdown, label: flags.label || undefined });
  process.stdout.write(
    [
      'Form created: ' + made.title,
      'Questions: ' + made.questionCount,
      'Artifact id: ' + made.id,
      'Link (shown once): ' + made.url,
    ].join('\\n') + '\\n',
  );
} else if (command === 'answers') {
  const id = positional[0];
  if (!id) fail(USAGE);
  const got = await call('/agent/artifacts/answers', { artifactId: id });
  const out = resolve(flags.out || '.');
  await mkdir(out, { recursive: true });
  const lines = [got.title + ' (' + got.questionCount + ' questions)'];
  let n = 0;
  for (const link of got.links) {
    n += 1;
    const name = 'answers-' + (slug(got.title) || 'form') + '-' + n +
      (link.label && slug(link.label) ? '-' + slug(link.label) : '') + '.md';
    const path = join(out, name);
    await writeFile(path, link.markdown);
    const state = link.revoked ? 'revoked' : link.submitted ? 'submitted' : 'in progress';
    lines.push(
      '- ' + (link.label || 'link ' + n) + ': ' + link.answered + '/' + got.questionCount +
        ' answered, ' + state + ' -> ' + path,
    );
  }
  if (got.links.length === 0) lines.push('No links.');
  process.stdout.write(lines.join('\\n') + '\\n');
} else if (command === 'board') {
  await board(positional[0], positional.slice(1), flags);
} else {
  fail(USAGE);
}
`;

const binDir = join(DATA_DIR, 'bin');
const scriptPath = join(binDir, 'funny-artifact.mjs');
const isWindows = process.platform === 'win32';
// Windows runs no `#!/bin/sh` script: the command is a `.cmd` file there.
const commandPath = join(binDir, isWindows ? 'funny-artifact.cmd' : 'funny-artifact');
let commandReady: Promise<void> | null = null;

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The command's wrapper, which runs the script with this runner's Bun.
 * BUN_BE_BUN: a runner built as one executable still runs the script.
 */
function commandWrapper(): string {
  if (isWindows) {
    // `setlocal` keeps BUN_BE_BUN out of the calling shell.
    return `@echo off\r\nsetlocal\r\nset BUN_BE_BUN=1\r\n"${process.execPath}" "${scriptPath}" %*\r\n`;
  }
  return `#!/bin/sh\nBUN_BE_BUN=1 exec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`;
}

function ensureCommand(): Promise<void> {
  commandReady ??= (async () => {
    await mkdir(binDir, { recursive: true });
    await writeFile(scriptPath, SCRIPT, { mode: 0o644 });
    await writeFile(commandPath, commandWrapper(), { mode: 0o755 });
    if (!isWindows) await chmod(commandPath, 0o755);
  })().catch((error) => {
    commandReady = null;
    throw error;
  });
  return commandReady;
}

interface ArtifactGrant {
  threadId: string;
  userId: string;
}

/** token → thread; threadId → its token (one per thread, stable across starts). */
const grants = new Map<string, ArtifactGrant>();
const tokenByThread = new Map<string, string>();

function tokenFor(grant: ArtifactGrant): string {
  let token = tokenByThread.get(grant.threadId);
  if (!token || grants.get(token)?.userId !== grant.userId) {
    revokeArtifactCommand(grant.threadId);
    token = randomBytes(32).toString('base64url');
    tokenByThread.set(grant.threadId, token);
  }
  grants.set(token, grant);
  return token;
}

const formBody = z.object({
  markdown: z.string().refine((text) => text.trim().length > 0),
  label: z.string().trim().max(120).optional(),
});
const answersBody = z.object({ artifactId: z.string().min(1).max(64) });
const boardCreateBody = z.object({
  title: z.string().trim().min(1).max(BOARD_MAX_TITLE_LENGTH),
  documentJson: z.string().optional(),
});
const boardEditBody = z.object({
  artifactId: z.string().min(1).max(64),
  editJson: z.string().min(1),
});

/** What the server answers (`@funny/shared/runner-data-operations/artifacts`). */
const refusalAnswer = z.object({ error: z.string(), message: z.string().optional() });
const createdAnswer = z.object({
  id: z.string(),
  title: z.string(),
  questionCount: z.number(),
  path: z.string(),
  origin: z.string().optional(),
});
const answersAnswer = z.object({
  title: z.string(),
  questionCount: z.number(),
  links: z.array(
    z.object({
      linkId: z.string(),
      label: z.string().nullable(),
      answered: z.number(),
      submitted: z.boolean(),
      revoked: z.boolean(),
      markdown: z.string(),
    }),
  ),
});

const boardAnswer = z.object({
  id: z.string(),
  title: z.string(),
  version: z.number(),
  document: z.array(z.object({ id: z.string().optional(), type: z.string() }).passthrough()),
});
const boardWriteAnswer = z.object({
  board: boardAnswer,
  targetId: z.string().optional(),
  childIds: z.array(z.string()).optional(),
});

/** What the route answers the command. */
type CommandAnswer =
  | { error: string }
  | { id: string; title: string; questionCount: number; url: string }
  | z.infer<typeof answersAnswer>
  | z.infer<typeof boardWriteAnswer>;

const json = (status: number, body: CommandAnswer) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** The origin a form link is sent with: the server's, as the runner knows it. */
export function formLinkOrigin(
  serverOrigin: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  for (const candidate of [serverOrigin, env.FUNNY_PUBLIC_URL, env.TEAM_SERVER_URL]) {
    if (!candidate?.trim()) continue;
    try {
      const url = new URL(candidate.trim());
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
    } catch {
      // Not a URL: try the next one.
    }
  }
  return null;
}

/** The request's body as `schema` reads it, or null: too large, not JSON, or not that shape. */
async function readBody<Schema extends z.ZodTypeAny>(
  req: Request,
  schema: Schema,
): Promise<z.infer<Schema> | null> {
  const raw = await req.arrayBuffer();
  if (raw.byteLength > MAX_BODY_BYTES) return null;
  const parsed = parseStoredJson(schema, new TextDecoder().decode(raw), 'funny-artifact request');
  return parsed.ok ? parsed.value : null;
}

type ArtifactOperation =
  | {
      name: 'data:create_form_artifact';
      payload: { threadId: string; markdown: string; linkLabel?: string };
    }
  | { name: 'data:get_artifact_answers'; payload: { threadId: string; artifactId: string } }
  | {
      name: 'data:create_board_artifact';
      payload: { threadId: string; title: string; documentJson?: string };
    }
  | {
      name: 'data:edit_board_artifact';
      payload: { threadId: string; artifactId: string; editJson: string };
    }
  | { name: 'data:get_board_artifact'; payload: { threadId: string; artifactId: string } };

/** Ask the server; a transport failure or a refusal becomes the command's error line. */
async function ask<Answer>(
  request: RemoteDataRequest,
  operation: ArtifactOperation,
  schema: z.ZodType<Answer>,
): Promise<{ ok: true; value: Answer } | { ok: false; response: Response }> {
  const { threadId } = operation.payload;
  let answer: unknown;
  try {
    answer = await request(operation.name, operation.payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.warn('artifact command failed', {
      namespace: NS,
      threadId,
      operation: operation.name,
      error: message,
    });
    // A server from before artifacts refuses the operation's name.
    const oldServer = message === OLD_SERVER_REFUSAL;
    return {
      ok: false,
      response: json(502, {
        error: oldServer ? OLD_SERVER_MESSAGE : 'Could not reach the server.',
      }),
    };
  }
  const refusal = refusalAnswer.safeParse(answer);
  if (refusal.success) {
    return {
      ok: false,
      response: json(400, { error: refusal.data.message ?? 'The server refused.' }),
    };
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) {
    log.warn('artifact command got an unexpected answer', {
      namespace: NS,
      threadId,
      operation: operation.name,
    });
    return { ok: false, response: json(502, { error: 'The server gave an unexpected answer.' }) };
  }
  return { ok: true, value: parsed.data };
}

async function createForm(
  request: RemoteDataRequest,
  grant: ArtifactGrant,
  input: z.infer<typeof formBody> | null,
): Promise<Response> {
  if (!input) return json(400, { error: 'The questionnaire file is empty or too large.' });
  const made = await ask(
    request,
    {
      name: 'data:create_form_artifact',
      payload: {
        threadId: grant.threadId,
        markdown: input.markdown,
        ...(input.label && { linkLabel: input.label }),
      },
    },
    createdAnswer,
  );
  if (!made.ok) return made.response;
  log.info('form artifact created', {
    namespace: NS,
    threadId: grant.threadId,
    artifactId: made.value.id,
  });
  return json(200, {
    id: made.value.id,
    title: made.value.title,
    questionCount: made.value.questionCount,
    // Without an origin the agent still gets the path to put after the server's address.
    url: `${formLinkOrigin(made.value.origin) ?? ''}${made.value.path}`,
  });
}

async function readAnswers(
  request: RemoteDataRequest,
  grant: ArtifactGrant,
  input: z.infer<typeof answersBody> | null,
): Promise<Response> {
  if (!input) return json(400, { error: 'An artifact id is required.' });
  const got = await ask(
    request,
    {
      name: 'data:get_artifact_answers',
      payload: { threadId: grant.threadId, artifactId: input.artifactId },
    },
    answersAnswer,
  );
  return got.ok ? json(200, got.value) : got.response;
}

/** Ask for one board operation and answer what the server wrote or read. */
async function answerBoard(
  request: RemoteDataRequest,
  operation: ArtifactOperation,
): Promise<Response> {
  const got = await ask(request, operation, boardWriteAnswer);
  if (!got.ok) return got.response;
  log.info('board command done', {
    namespace: NS,
    threadId: operation.payload.threadId,
    operation: operation.name,
    artifactId: got.value.board.id,
    version: got.value.board.version,
  });
  return json(200, got.value);
}

type RouteAction = (
  request: RemoteDataRequest,
  grant: ArtifactGrant,
  req: Request,
) => Promise<Response>;

/** What each path under the route does; the server decides, as the thread's owner. */
const ACTIONS = {
  form: async (request, grant, req) => createForm(request, grant, await readBody(req, formBody)),
  answers: async (request, grant, req) =>
    readAnswers(request, grant, await readBody(req, answersBody)),
  // board-artifacts: a board of this thread.
  'board-create': async (request, { threadId }, req) => {
    const input = await readBody(req, boardCreateBody);
    if (!input) return json(400, { error: 'A board needs a title; its blocks may be too large.' });
    return answerBoard(request, {
      name: 'data:create_board_artifact',
      payload: {
        threadId,
        title: input.title,
        ...(input.documentJson !== undefined && { documentJson: input.documentJson }),
      },
    });
  },
  'board-edit': async (request, { threadId }, req) => {
    const input = await readBody(req, boardEditBody);
    if (!input) return json(400, { error: 'A board id and an edit are required.' });
    return answerBoard(request, {
      name: 'data:edit_board_artifact',
      payload: { threadId, ...input },
    });
  },
  'board-show': async (request, { threadId }, req) => {
    const input = await readBody(req, answersBody);
    if (!input) return json(400, { error: 'A board id is required.' });
    return answerBoard(request, {
      name: 'data:get_board_artifact',
      payload: { threadId, ...input },
    });
  },
} satisfies Record<string, RouteAction>;

const isAction = (action: string): action is keyof typeof ACTIONS => Object.hasOwn(ACTIONS, action);

/** The route's handler, with the data channel injected (tests). */
function createArtifactCommandRoute(request: RemoteDataRequest = sendRemoteData) {
  return async (req: Request, url: URL): Promise<Response> => {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    const grant = token ? grants.get(token) : undefined;
    if (!grant) {
      metric('agent_artifact_command.unauthorized', 1, { unit: '1', type: 'sum' });
      return json(401, { error: 'funny-artifact is not available in this thread.' });
    }
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    const action = url.pathname.slice(ROUTE_PREFIX.length);
    const run = isAction(action) ? ACTIONS[action] : undefined;
    if (!run) return json(404, { error: 'Not found.' });
    metric('agent_artifact_command.calls', 1, { unit: '1', type: 'sum', attributes: { action } });
    return run(request, grant, req);
  };
}

/**
 * Give a thread's agent the command. Returns what to add to its environment.
 * Only for a thread `canUseArtifactCommand` allows.
 */
export async function grantArtifactCommand(
  grant: ArtifactGrant,
  request: RemoteDataRequest = sendRemoteData,
): Promise<Record<string, string>> {
  await ensureCommand();
  const base = mountAgentHttpRoute(ROUTE_PREFIX, createArtifactCommandRoute(request));
  return {
    FUNNY_ARTIFACT: commandPath,
    FUNNY_AGENT_API_URL: base,
    FUNNY_AGENT_API_TOKEN: tokenFor(grant),
  };
}

/** Revoke the thread's token (thread deleted). */
export function revokeArtifactCommand(threadId: string): void {
  const token = tokenByThread.get(threadId);
  if (!token) return;
  grants.delete(token);
  tokenByThread.delete(threadId);
}
