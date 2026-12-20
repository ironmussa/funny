/**
 * @domain subdomain: Agent Tooling
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The `funny-walkthrough` command: a thread's agent saves or reads the
 * thread's native PR / code review walkthrough without adding MCP tools, so it
 * works identically across every provider (Claude, Codex, Gemini, OpenCode).
 */

import { randomBytes } from 'crypto';
import { chmod, mkdir, writeFile } from 'fs/promises';
import { join } from 'path';

import { WALKTHROUGH_MAX_JSON_BYTES } from '@funny/shared/contracts/walkthrough';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { DATA_DIR } from '../lib/data-dir.js';
import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { mountAgentHttpRoute } from './agent-mcp-http.js';
import { OLD_SERVER_REFUSAL } from './agent-startup/secret-requests-support.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

const NS = 'agent-walkthrough-command';
const ROUTE_PREFIX = '/agent/walkthrough/';
const MAX_BODY_BYTES = WALKTHROUGH_MAX_JSON_BYTES + 4096;
const OLD_SERVER_MESSAGE = 'This funny server does not serve review walkthroughs yet.';

const SCRIPT = `// Funny: publish or inspect the active thread's PR / code review walkthrough.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const USAGE = [
  'Usage:',
  '  funny-walkthrough save <walkthrough.json | ->',
  '  funny-walkthrough show',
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
  const base = process.env.FUNNY_WALKTHROUGH_API_URL;
  const token = process.env.FUNNY_WALKTHROUGH_API_TOKEN;
  if (!base || !token) fail('funny-walkthrough is not available in this thread.');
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

const [command, file] = process.argv.slice(2);

if (command === 'save') {
  if (!file) fail(USAGE);
  let documentJson;
  try {
    documentJson = file === '-' ? await readStdin() : await readFile(resolve(file), 'utf8');
  } catch (error) {
    fail('Could not read ' + file + ': ' + String(error));
  }
  const saved = await call('/agent/walkthrough/save', { documentJson });
  process.stdout.write(
    [
      'Walkthrough saved: ' + saved.title + ' (v' + saved.version + ')',
      'Steps: ' + saved.stepCount + ' | Files: ' + saved.fileCount + ' | Risks: ' + saved.riskCount,
      'Id: ' + saved.id,
    ].join('\\n') + '\\n',
  );
} else if (command === 'show') {
  const got = await call('/agent/walkthrough/show', {});
  if (!got.walkthrough) {
    process.stdout.write('No walkthrough exists for this thread yet.\\n');
  } else {
    const w = got.walkthrough;
    process.stdout.write(
      [
        'Walkthrough: ' + w.title + ' (v' + w.version + ')',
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
const scriptPath = join(binDir, 'funny-walkthrough.mjs');
const commandPath = join(binDir, isWindows ? 'funny-walkthrough.cmd' : 'funny-walkthrough');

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

interface WalkthroughGrant {
  threadId: string;
  userId: string;
}

const grants = new Map<string, WalkthroughGrant>();
const tokenByThread = new Map<string, string>();

function tokenFor(grant: WalkthroughGrant): string {
  let token = tokenByThread.get(grant.threadId);
  if (!token || grants.get(token)?.userId !== grant.userId) {
    revokeWalkthroughCommand(grant.threadId);
    token = randomBytes(32).toString('base64url');
    tokenByThread.set(grant.threadId, token);
  }
  grants.set(token, grant);
  return token;
}

const saveBody = z.object({
  documentJson: z.string().min(2).max(WALKTHROUGH_MAX_JSON_BYTES),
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
  walkthrough: z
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
  const parsed = parseStoredJson(schema, new TextDecoder().decode(bytes), 'walkthrough command');
  return parsed.ok ? parsed.value : null;
}

type WalkthroughOperation =
  | { name: 'data:upsert_walkthrough'; payload: { threadId: string; documentJson: string } }
  | { name: 'data:get_walkthrough'; payload: { threadId: string } };

async function ask<Schema extends z.ZodType>(
  request: RemoteDataRequest,
  operation: WalkthroughOperation,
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
    log.warn('walkthrough command got an unexpected answer', {
      namespace: NS,
      operation: operation.name,
    });
    return { ok: false, response: json(502, { error: 'The server gave an unexpected answer.' }) };
  }
  return { ok: true, value: parsed.data };
}

function createWalkthroughCommandRoute(request: RemoteDataRequest = sendRemoteData) {
  return async (req: Request, url: URL): Promise<Response> => {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    const grant = token ? grants.get(token) : undefined;
    if (!grant) {
      metric('agent_walkthrough_command.unauthorized', 1, { unit: '1', type: 'sum' });
      return json(401, { error: 'funny-walkthrough is not available in this thread.' });
    }
    if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    const action = url.pathname.slice(ROUTE_PREFIX.length);
    if (action === 'save') {
      const input = await readBody(req, saveBody);
      if (!input) {
        return json(400, { error: 'Walkthrough JSON is missing or exceeds 512 KB.' });
      }
      const saved = await ask(
        request,
        {
          name: 'data:upsert_walkthrough',
          payload: { threadId: grant.threadId, documentJson: input.documentJson },
        },
        savedAnswer,
      );
      if (!saved.ok) return saved.response;
      metric('agent_walkthrough_command.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { action: 'save' },
      });
      return json(200, saved.value);
    }
    if (action === 'show') {
      const got = await ask(
        request,
        { name: 'data:get_walkthrough', payload: { threadId: grant.threadId } },
        showAnswer,
      );
      if (!got.ok) return got.response;
      metric('agent_walkthrough_command.calls', 1, {
        unit: '1',
        type: 'sum',
        attributes: { action: 'show' },
      });
      return json(200, got.value);
    }
    return json(404, { error: 'Not found.' });
  };
}

export async function grantWalkthroughCommand(
  grant: WalkthroughGrant,
  request: RemoteDataRequest = sendRemoteData,
): Promise<Record<string, string>> {
  await ensureCommand();
  const base = mountAgentHttpRoute(ROUTE_PREFIX, createWalkthroughCommandRoute(request));
  return {
    FUNNY_WALKTHROUGH: commandPath,
    FUNNY_WALKTHROUGH_API_URL: base,
    FUNNY_WALKTHROUGH_API_TOKEN: tokenFor(grant),
  };
}

export function revokeWalkthroughCommand(threadId: string): void {
  const token = tokenByThread.get(threadId);
  if (!token) return;
  grants.delete(token);
  tokenByThread.delete(threadId);
}
