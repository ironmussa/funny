/**
 * @domain subdomain: Agent Tooling
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The `funny-tour` command: a thread's agent saves or reads the
 * thread's native PR / code code tour without adding MCP tools, so it
 * works identically across every provider (Claude, Codex, Gemini, OpenCode).
 */

import { randomBytes } from 'crypto';
import { chmod, mkdir, writeFile } from 'fs/promises';
import { join } from 'path';

import { CODE_TOUR_MAX_JSON_BYTES } from '@funny/shared/contracts/code-tour';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { mountAgentHttpRoute } from './agent-mcp-http.js';
import { OLD_SERVER_REFUSAL } from './agent-startup/secret-requests-support.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

const NS = 'agent-code-tour-command';
const ROUTE_PREFIX = '/agent/code-tour/';
const MAX_BODY_BYTES = CODE_TOUR_MAX_JSON_BYTES + 4096;
const OLD_SERVER_MESSAGE = 'This funny server does not serve code tours yet.';

const SCRIPT = `// Funny: publish or inspect the active thread's PR / code code tour.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const USAGE = [
  'Usage:',
  '  funny-tour save <code-tour.json | -> [--thread <target-thread-id>]',
  '  funny-tour show [--thread <target-thread-id>]',
].join('\\n');

function fail(message) {
  process.stderr.write(message + '\\n');
  process.exit(1);
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function call(path, body) {
  const base = process.env.FUNNY_CODE_TOUR_API_URL;
  const token = process.env.FUNNY_CODE_TOUR_API_TOKEN;
  if (!base || !token) fail('funny-tour is not available in this thread.');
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

function parseArgs(argv) {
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

const [command, ...rest] = process.argv.slice(2);
const { positional, flags } = parseArgs(rest);
const targetThreadId = flags.thread || undefined;

if (command === 'save') {
  const file = positional[0];
  if (!file) fail(USAGE);
  let documentJson;
  try {
    documentJson = file === '-' ? await readStdin() : await readFile(resolve(file), 'utf8');
  } catch (error) {
    fail('Could not read ' + file + ': ' + String(error));
  }
  const saved = await call('/agent/code-tour/save', { documentJson, targetThreadId });
  process.stdout.write(
    [
      'CodeTour saved: ' + saved.title + ' (v' + saved.version + ')',
      'Steps: ' + saved.stepCount + ' | Files: ' + saved.fileCount + ' | Risks: ' + saved.riskCount,
      'Id: ' + saved.id,
    ].join('\\n') + '\\n',
  );
} else if (command === 'show') {
  const got = await call('/agent/code-tour/show', { targetThreadId });
  if (!got.codeTour) {
    process.stdout.write('No codeTour exists for this thread yet.\\n');
  } else {
    const w = got.codeTour;
    process.stdout.write(
      [
        'CodeTour: ' + w.title + ' (v' + w.version + ')',
        'Steps reviewed: ' + w.checkedStepCount + '/' + w.stepCount,
        'Files reviewed: ' + w.checkedFileCount + '/' + w.fileCount,
        'Risks: ' + w.riskCount,
      ].join('\\n') + '\\n',
    );
  }
} else {
  fail(USAGE);
}
`;

const isWindows = process.platform === 'win32';
const binDir = join(DATA_DIR, 'bin');
const scriptPath = join(binDir, 'funny-tour.mjs');
const commandPath = join(binDir, isWindows ? 'funny-tour.cmd' : 'funny-tour');

let commandReady: Promise<void> | null = null;

const shellQuote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function commandWrapper(): string {
  if (isWindows) {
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

interface CodeTourGrant {
  threadId: string;
  userId: string;
}

const grants = new Map<string, CodeTourGrant>();
const tokenByThread = new Map<string, string>();

function tokenFor(grant: CodeTourGrant): string {
  let token = tokenByThread.get(grant.threadId);
  if (!token || grants.get(token)?.userId !== grant.userId) {
    revokeCodeTourCommand(grant.threadId);
    token = randomBytes(32).toString('base64url');
    tokenByThread.set(grant.threadId, token);
  }
  grants.set(token, grant);
  return token;
}

const saveBody = z.object({
  documentJson: z.string().min(2).max(CODE_TOUR_MAX_JSON_BYTES),
  targetThreadId: z.string().trim().min(1).max(80).optional(),
});
const showBody = z.object({
  targetThreadId: z.string().trim().min(1).max(80).optional(),
});

const refusalAnswer = z.object({ error: z.string(), message: z.string().optional() });
const savedAnswer = z.object({
  id: z.string(),
  title: z.string(),
  version: z.number(),
  stepCount: z.number(),
  riskCount: z.number(),
  fileCount: z.number(),
});
const showAnswer = z.object({
  codeTour: z
    .object({
      id: z.string(),
      title: z.string(),
      version: z.number(),
      stepCount: z.number(),
      riskCount: z.number(),
      fileCount: z.number(),
      checkedStepCount: z.number(),
      checkedFileCount: z.number(),
    })
    .nullable(),
});

type CommandAnswer = { error: string } | z.output<typeof savedAnswer> | z.output<typeof showAnswer>;

const json = (status: number, body: CommandAnswer) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function statusForError(code: string): number {
  if (code === 'not-found') return 404;
  if (code === 'storage') return 500;
  return 400;
}

async function readBody<Schema extends z.ZodType>(
  req: Request,
  schema: Schema,
): Promise<z.output<Schema> | null> {
  const bytes = await req.arrayBuffer().catch(() => null);
  if (!bytes || bytes.byteLength > MAX_BODY_BYTES) return null;
  const parsed = parseStoredJson(schema, new TextDecoder().decode(bytes), 'codeTour command');
  return parsed.ok ? parsed.value : null;
}

type CodeTourOperation =
  | {
      name: 'data:upsert_code_tour';
      payload: { threadId: string; documentJson: string; targetThreadId?: string };
    }
  | { name: 'data:get_code_tour'; payload: { threadId: string; targetThreadId?: string } };

async function ask<Schema extends z.ZodType>(
  request: RemoteDataRequest,
  operation: CodeTourOperation,
  schema: Schema,
): Promise<{ ok: true; value: z.output<Schema> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await request(operation.name, operation.payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(OLD_SERVER_REFUSAL)) {
      return { ok: false, response: json(501, { error: OLD_SERVER_MESSAGE }) };
    }
    return { ok: false, response: json(502, { error: message }) };
  }
  const refused = refusalAnswer.safeParse(raw);
  if (refused.success) {
    return {
      ok: false,
      response: json(statusForError(refused.data.error), {
        error: refused.data.message ?? refused.data.error,
      }),
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    log.warn('codeTour command got an unexpected answer', {
      namespace: NS,
      operation: operation.name,
    });
    return { ok: false, response: json(502, { error: 'The server gave an unexpected answer.' }) };
  }
  return { ok: true, value: parsed.data };
}

function createCodeTourCommandRoute(request: RemoteDataRequest = sendRemoteData) {
  return async (req: Request, url: URL): Promise<Response> => {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    const grant = token ? grants.get(token) : undefined;
    if (!grant) {
      metric('agent_code_tour_command.unauthorized', 1, { unit: '1', type: 'sum' });
      return json(401, { error: 'funny-tour is not available in this thread.' });
    }
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    const action = url.pathname.slice(ROUTE_PREFIX.length);
    if (action === 'save') {
      const input = await readBody(req, saveBody);
      if (!input) {
        return json(400, { error: 'CodeTour JSON is missing or exceeds 512 KB.' });
      }
      const saved = await ask(
        request,
        {
          name: 'data:upsert_code_tour',
          payload: {
            threadId: grant.threadId,
            documentJson: input.documentJson,
            ...(input.targetThreadId && { targetThreadId: input.targetThreadId }),
          },
        },
        savedAnswer,
      );
      if (!saved.ok) return saved.response;
      metric('agent_code_tour_command.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { action: 'save' },
      });
      return json(200, saved.value);
    }
    if (action === 'show') {
      const input = await readBody(req, showBody);
      const got = await ask(
        request,
        {
          name: 'data:get_code_tour',
          payload: {
            threadId: grant.threadId,
            ...(input?.targetThreadId && { targetThreadId: input.targetThreadId }),
          },
        },
        showAnswer,
      );
      if (!got.ok) return got.response;
      metric('agent_code_tour_command.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { action: 'show' },
      });
      return json(200, got.value);
    }
    return json(404, { error: 'Not found.' });
  };
}

export async function grantCodeTourCommand(
  grant: CodeTourGrant,
  request: RemoteDataRequest = sendRemoteData,
): Promise<Record<string, string>> {
  await ensureCommand();
  const base = mountAgentHttpRoute(ROUTE_PREFIX, createCodeTourCommandRoute(request));
  return {
    FUNNY_CODE_TOUR: commandPath,
    FUNNY_CODE_TOUR_API_URL: base,
    FUNNY_CODE_TOUR_API_TOKEN: tokenFor(grant),
  };
}

export function revokeCodeTourCommand(threadId: string): void {
  const token = tokenByThread.get(threadId);
  if (!token) return;
  grants.delete(token);
  tokenByThread.delete(threadId);
}
