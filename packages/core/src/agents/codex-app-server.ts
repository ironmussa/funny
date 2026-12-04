/**
 * A stdio JSON-RPC connection to `codex app-server`, the two-way surface of
 * the Codex CLI (the one its editor integrations use). Unlike `codex exec`,
 * it can stop mid-turn and ask its client something: a question
 * (`item/tool/requestUserInput`) or an approval (`item/commandExecution/
 * requestApproval`, `item/fileChange/requestApproval`). `CodexProcess` keeps
 * one open for a thread's whole life.
 *
 * Protocol: `codex app-server generate-ts` prints its types.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { createInterface } from 'readline';

import { waitFor } from '@funny/shared/async';
import type { JsonObject, JsonValue as WireValue } from '@funny/shared/json';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { resolveCodexExecutable, withPathDirs } from './codex-binary.js';

/** Any JSON value, so `params` reaches the readers as plain JSON. */
const jsonValueSchema: z.ZodType<WireValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const rpcMessageSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), jsonValueSchema).optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).passthrough().optional(),
});
type RpcMessage = z.infer<typeof rpcMessageSchema>;

/** A value `JSON.stringify` writes as-is (an `undefined` field is left out). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
/** JSON-RPC `params`: the method's named arguments. */
export type CodexRpcParams = { readonly [key: string]: JsonValue };
/** A message this client writes: a request, a notification, or a reply. */
interface CodexRpcOutgoing {
  id?: number | string;
  method?: string;
  params?: CodexRpcParams;
  result?: JsonValue;
  error?: { code: number; message: string };
}

/** A notification from the server; `params` is decoded by whoever reads it. */
export interface CodexNotification {
  method: string;
  params: JsonObject;
}

/** A request from the server; the handler's value is the JSON-RPC result. */
export interface CodexServerRequest {
  id: number | string;
  method: string;
  params: JsonObject;
}

/** Answers a server request; a rejection becomes a JSON-RPC error reply. */
export type CodexRequestHandler = (request: CodexServerRequest) => Promise<JsonValue>;

export interface CodexAppServerOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** `-c key=value` overrides, as the CLI parses them (TOML values). */
  configOverrides?: readonly string[];
  /** Answers the server's requests; without one every request is refused. */
  onRequest?: CodexRequestHandler;
  /**
   * The program to run instead of the resolved Codex binary, with arguments
   * before `app-server` (tests run a fixture script through their runtime).
   */
  executable?: { path: string; args?: readonly string[] };
}

const REFUSED_REQUEST =
  'Interactive requests are unavailable for this command. Use the Codex terminal.';
const STDERR_TAIL_LINES = 20;

export class CodexAppServer {
  private process: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<
    number | string,
    { settle: (response: RpcMessage) => void; reject: (error: Error) => void }
  >();
  private listeners = new Set<(event: CodexNotification) => void>();
  private failure: Error | undefined;
  private stderrTail: string[] = [];
  private onRequest: CodexRequestHandler | undefined;
  private signal: AbortSignal;

  constructor(options: CodexAppServerOptions) {
    this.signal = options.signal;
    this.onRequest = options.onRequest;
    const executable = options.executable
      ? { path: options.executable.path, pathDirs: [] }
      : resolveCodexExecutable(options.env);
    const args = [...(options.executable?.args ?? []), 'app-server'];
    for (const override of options.configOverrides ?? []) args.push('-c', override);
    this.process = spawn(executable.path, args, {
      cwd: options.cwd,
      env: withPathDirs(options.env, executable.pathDirs),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const lines = createInterface({ input: this.process.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => this.receive(line));
    const errLines = createInterface({ input: this.process.stderr, crlfDelay: Infinity });
    errLines.on('line', (line) => {
      if (!line.trim()) return;
      this.stderrTail.push(line);
      if (this.stderrTail.length > STDERR_TAIL_LINES) this.stderrTail.shift();
    });
    this.process.stdin.on('error', (error) => this.fail(error));
    this.process.on('error', (error) => this.fail(error));
    this.process.on('exit', (code) => {
      lines.close();
      errLines.close();
      const tail = this.stderrTail.slice(-3).join('\n');
      this.fail(
        new Error(
          `Codex App Server exited${code === null ? '' : ` with code ${code}`}${tail ? `: ${tail}` : ''}`,
        ),
      );
    });
    this.signal.addEventListener('abort', this.abort, { once: true });
    if (this.signal.aborted) this.abort();
  }

  /** The last lines the server printed on stderr (its errors). */
  get stderr(): string {
    return this.stderrTail.join('\n');
  }

  private receive(line: string): void {
    if (!line.trim()) return;
    const parsed = parseStoredJson(rpcMessageSchema, line, 'Codex App Server');
    if (!parsed.ok) {
      this.fail(new Error('Invalid Codex App Server response'));
      return;
    }
    const message = parsed.value;
    const params: JsonObject = message.params ?? {};
    if (message.method && message.id != null) {
      this.answer({ id: message.id, method: message.method, params });
    } else if (message.id != null) {
      const request = this.pending.get(message.id);
      this.pending.delete(message.id);
      request?.settle(message);
    } else if (message.method) {
      const event = { method: message.method, params };
      for (const listener of this.listeners) listener(event);
    }
  }

  /** Reply to a server request with the handler's result, or refuse it. */
  private answer(request: CodexServerRequest): void {
    const handler = this.onRequest;
    if (!handler) {
      // Never silently grant an approval the host cannot display.
      this.write({ id: request.id, error: { code: -32601, message: REFUSED_REQUEST } });
      return;
    }
    handler(request).then(
      (result) => this.write({ id: request.id, result: result ?? null }),
      (cause: unknown) =>
        this.write({
          id: request.id,
          error: { code: -32000, message: cause instanceof Error ? cause.message : String(cause) },
        }),
    );
  }

  private abort = () => {
    this.fail(new Error('Codex command cancelled'));
    this.close();
  };

  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
    for (const listener of this.listeners)
      listener({ method: 'connection/error', params: { message: error.message } });
  }

  /** The error that ended the connection, if it has ended. */
  get closedWith(): Error | undefined {
    return this.failure;
  }

  private write(message: CodexRpcOutgoing) {
    if (this.closed || this.process.stdin.destroyed) return;
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async initialize() {
    await this.request(
      'initialize',
      {
        clientInfo: { name: 'funny', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
      z.unknown(),
    );
    this.write({ method: 'initialized', params: {} });
  }

  /** Send a request; its `result` is parsed with `resultSchema` (a ZodError rejects). */
  async request<T>(
    method: string,
    params: CodexRpcParams,
    resultSchema: z.ZodType<T>,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.failure) throw this.failure;
    const id = this.nextId++;
    return waitFor<T>(
      (resolve, reject) => {
        const settle = (response: RpcMessage) => {
          if (response.error) return reject(new Error(response.error.message));
          const parsed = resultSchema.safeParse(response.result);
          if (parsed.success) resolve(parsed.data);
          else reject(parsed.error);
        };
        this.pending.set(id, { settle, reject });
        try {
          this.write({ id, method, params });
        } catch (error) {
          reject(error);
        }
        return () => {
          this.pending.delete(id);
        };
      },
      { timeoutMs, timeoutError: () => new Error(`Codex ${method} timed out`) },
    );
  }

  /** Listen to notifications (and `connection/error`); returns the unsubscribe. */
  subscribe(listener: (event: CodexNotification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Run a one-off operation that ends with `turn/completed` (review, compact)
   * and return the text it produced. Registers before sending: completion can
   * arrive before the RPC response.
   */
  async runTurn(method: string, params: CodexRpcParams & { threadId: string }): Promise<string> {
    let output = '';
    let unsubscribe: () => void = () => {};
    const controller = new AbortController();
    const completion = waitFor<string>(
      (resolve, reject) => {
        unsubscribe = this.subscribe((event) => {
          if (event.method === 'connection/error')
            return reject(this.failure ?? new Error('Codex App Server connection closed'));
          if (event.params.threadId !== params.threadId) return;
          if (event.method === 'item/completed') {
            const item = turnItemSchema.safeParse(event.params.item);
            if (!item.success) return;
            if (item.data.type === 'agentMessage' && item.data.text)
              output += `${item.data.text}\n`;
            if (item.data.type === 'exitedReviewMode' && item.data.review)
              output += `${item.data.review}\n`;
          }
          if (event.method === 'turn/completed') {
            const turn = turnSchema.safeParse(event.params.turn);
            if (!turn.success) return reject(new Error('Missing Codex turn result'));
            if (turn.data.status !== 'completed')
              reject(new Error(turn.data.error?.message ?? `Codex turn ${turn.data.status}`));
            else resolve(output.trim());
          }
        });
        return () => unsubscribe();
      },
      {
        signal: controller.signal,
        timeoutMs: 10 * 60_000,
        timeoutError: () => new Error('Codex operation timed out'),
      },
    );
    try {
      const [, result] = await Promise.all([this.request(method, params, z.unknown()), completion]);
      return result;
    } finally {
      controller.abort();
      unsubscribe();
    }
  }

  private closed = false;

  close() {
    if (this.closed) return;
    this.fail(new Error('Codex App Server connection closed'));
    this.closed = true;
    this.signal.removeEventListener('abort', this.abort);
    this.process.stdin.end();
    this.process.kill('SIGTERM');
    const timer = setTimeout(() => this.process.kill('SIGKILL'), 1000);
    timer.unref();
    this.process.once('exit', () => clearTimeout(timer));
  }
}

const turnItemSchema = z
  .object({ type: z.string(), text: z.string().optional(), review: z.string().optional() })
  .passthrough();

const turnSchema = z
  .object({ status: z.string(), error: z.object({ message: z.string() }).nullish() })
  .passthrough();

export function codexReviewTarget(args: string) {
  if (!args) return { type: 'uncommittedChanges' };
  const option = /^--(base|commit)\s+(\S+)$/.exec(args);
  if (option?.[1] === 'base') return { type: 'baseBranch', branch: option[2] };
  if (option?.[1] === 'commit') return { type: 'commit', sha: option[2], title: null };
  if (args.startsWith('--'))
    throw new Error('Usage: /review [--base branch | --commit sha | instructions]');
  return { type: 'custom', instructions: args };
}
