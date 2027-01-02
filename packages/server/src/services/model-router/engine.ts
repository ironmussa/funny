/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The router's child process, seen from the server: started at the first
 * question, stopped after a while without one, and started again after a crash.
 */
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import {
  workerMessageSchema,
  type EngineVerdict,
  type RouteRequest,
  type WorkerMessage,
} from './protocol.js';

export type EngineFailure = 'timeout' | 'overloaded' | 'refused' | 'unavailable';
type Answer = Result<EngineVerdict, EngineFailure>;
export type EngineQuestion = Omit<RouteRequest, 'id'>;

export interface RouterEngine {
  route(question: EngineQuestion): Promise<Answer>;
  stop(): void;
}

interface EngineOptions {
  workerPath: string;
  installDir: string;
  /** A question's whole time, the process's start included. Below the runner's own limit. */
  answerMs?: number;
  /** How long the process stays without questions. */
  idleMs?: number;
  /** After a process that never got ready, how long none is started. */
  retryMs?: number;
}

/** Questions waiting at once: one takes milliseconds, so more means the process hangs. */
const MAX_PENDING = 32;

interface Child {
  process: Bun.Subprocess;
  ready: boolean;
  /** Questions to send once it is ready. */
  held: RouteRequest[];
  pending: Map<number, (answer: Answer) => void>;
}

export function createRouterEngine({
  workerPath,
  installDir,
  answerMs = 3_000,
  idleMs = 10 * 60_000,
  retryMs = 60_000,
}: EngineOptions): RouterEngine {
  let current: Child | null = null;
  let nextId = 1;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let blockedUntil = 0;

  /** Forget `child` and answer whoever waits for it. Safe to call twice. */
  function discard(child: Child): void {
    if (current === child) current = null;
    for (const settle of child.pending.values()) settle(err('unavailable'));
    child.process.kill();
  }

  function receive(child: Child, message: WorkerMessage): void {
    switch (message.kind) {
      case 'ready':
        child.ready = true;
        for (const request of child.held.splice(0)) child.process.send(request);
        return;
      case 'failed':
        log.error('Model router could not start', {
          namespace: 'model-router',
          error: message.message,
        });
        return;
      case 'verdict':
        child.pending.get(message.id)?.(ok(message.verdict));
        return;
      case 'refused':
        log.warn('Model router refused a question', {
          namespace: 'model-router',
          error: message.message,
        });
        child.pending.get(message.id)?.(err('refused'));
    }
  }

  function start(): Child {
    const subprocess = Bun.spawn([process.execPath, workerPath, installDir], {
      // It runs third-party native code: none of the server's secrets.
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      ipc: (raw) => {
        const message = workerMessageSchema.safeParse(raw);
        if (message.success) receive(child, message.data);
      },
      onExit: (_process, exitCode, signal) => {
        if (current !== child) return;
        if (!child.ready) blockedUntil = Date.now() + retryMs;
        log.warn('Model router process ended', {
          namespace: 'model-router',
          exitCode,
          signal,
          ready: child.ready,
        });
        discard(child);
      },
    });
    const child: Child = { process: subprocess, ready: false, held: [], pending: new Map() };
    // It must not keep the server alive at shutdown.
    subprocess.unref();
    return child;
  }

  function stop(): void {
    clearTimeout(idleTimer);
    if (current) discard(current);
  }

  function stopWhenIdle(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, idleMs);
    idleTimer.unref();
  }

  async function route(question: EngineQuestion): Promise<Answer> {
    if (!current) {
      if (Date.now() < blockedUntil) return err('unavailable');
      try {
        current = start();
      } catch (error) {
        log.error('Model router process could not be spawned', {
          namespace: 'model-router',
          error: error instanceof Error ? error.message : String(error),
        });
        blockedUntil = Date.now() + retryMs;
        return err('unavailable');
      }
    }
    const child = current;
    if (child.pending.size >= MAX_PENDING) return err('overloaded');
    // Idle counts from the last answer: a question that waits is not idleness.
    clearTimeout(idleTimer);

    const request: RouteRequest = { id: nextId++, ...question };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Answer>((settle) => {
        child.pending.set(request.id, settle);
        timer = setTimeout(() => settle(err('timeout')), answerMs);
        if (child.ready) child.process.send(request);
        else child.held.push(request);
      });
    } finally {
      clearTimeout(timer);
      child.pending.delete(request.id);
      // Nobody waits for it any more: it must not be sent once the process is ready.
      child.held = child.held.filter((held) => held !== request);
      if (current === child && child.pending.size === 0) stopWhenIdle();
    }
  }

  return { route, stop };
}
