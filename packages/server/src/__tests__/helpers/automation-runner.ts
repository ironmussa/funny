/**
 * A runner as an automation's run uses it: it makes the thread (held or not),
 * runs its check, starts the agent on the first message and removes the
 * worktree. Everything on the server's side is real.
 */
import type { CheckResult } from '@funny/shared/contracts/automation-checks';
import { eq } from 'drizzle-orm';

import * as schema from '../../db/schema.js';
import type { RunnerRequest, RunnerResponse } from '../../services/runner-ports.js';
import type { StartThreadInput } from '../../services/runner-thread-launcher.js';
import { launchedThread, type LaunchResult } from './builders-services.js';
import { FakeRunnerRequestPort } from './runner-port-fakes.js';
import type { TestApp } from './test-app.js';
import { seedMessage, seedThread, seedThreadEvent } from './test-db.js';

/** The first message of a held agent, as the runner gets it. */
export interface FirstMessage {
  threadId: string;
  content: string;
  roleInputs: Record<string, string>;
}

const answer = <Body>(status: number, body: Body): RunnerResponse => ({
  status,
  headers: {},
  body: JSON.stringify(body),
  bodyEncoding: 'utf8',
});

export class AutomationRunner extends FakeRunnerRequestPort {
  /** Every thread created for a run. */
  readonly launches: StartThreadInput[] = [];
  /** The first messages sent: an agent started for each. */
  readonly starts: FirstMessage[] = [];
  readonly checks: unknown[] = [];
  /** The worktrees removed. */
  readonly removed: string[] = [];
  /** The branches deleted with them. */
  readonly deletedBranches: string[] = [];
  /** What the next check gives. */
  check: () => CheckResult = () => ({ ok: true, commit: 'c0ffee', branch: 'main', lines: [] });
  /** How a held thread comes out of its preparation. */
  prepared: 'idle' | 'failed' | 'setting_up' = 'idle';
  /** The check never ends. */
  hangs = false;
  /** The agent does not start. */
  refusesMessages = false;
  /** The worktree is not removed. */
  keepsWorktrees = false;
  private result: CheckResult | null = null;

  constructor(private readonly t: TestApp) {
    super();
  }

  readonly launch = async (input: StartThreadInput): Promise<LaunchResult> => {
    this.launches.push(input);
    const id = `t-${this.launches.length}`;
    const held = Boolean(input.body.holdAgent);
    const status = held ? this.prepared : 'running';
    seedThread(this.t.db, { id, projectId: 'p1', userId: input.userId, status });
    this.t.db
      .update(schema.threads)
      .set({ mode: 'worktree', branch: `auto/${id}`, worktreePath: `/worktrees/${id}` })
      .where(eq(schema.threads.id, id))
      .run();
    seedThreadEvent(this.t.db, {
      threadId: id,
      eventType: 'worktree:created',
      data: JSON.stringify({ ok: true, branch: `auto/${id}` }),
    });
    if (!held) this.addPrompt(id);
    return launchedThread(id);
  };

  /** The thread's agent ended. */
  finish(threadId: string, status = 'completed'): void {
    this.t.db.update(schema.threads).set({ status }).where(eq(schema.threads.id, threadId)).run();
  }

  private addPrompt(threadId: string): void {
    seedMessage(this.t.db, { id: `prompt-${threadId}`, threadId, role: 'user' });
  }

  override async request(runnerId: string, request: RunnerRequest): Promise<RunnerResponse> {
    await super.request(runnerId, request);
    const body = request.body ? JSON.parse(String(request.body)) : null;
    if (request.path.includes('/automation-checks')) return this.answerCheck(request, body);
    if (request.path.endsWith('/message')) {
      const threadId = request.path.split('/')[3]!;
      if (this.refusesMessages) return answer(500, { error: 'no agent' });
      this.starts.push({ ...body, threadId });
      this.addPrompt(threadId);
      this.finish(threadId, 'running');
      return answer(200, { ok: true });
    }
    if (request.path === '/api/worktrees') {
      if (this.keepsWorktrees) return answer(500, { error: 'busy' });
      this.removed.push(body.worktreePath);
      if (body.deleteBranch) this.deletedBranches.push(body.branchName);
      return answer(200, { ok: true });
    }
    return answer(404, { error: `unexpected ${request.path}` });
  }

  protected answerCheck({ method }: RunnerRequest, body: unknown): RunnerResponse {
    if (method === 'POST') {
      this.checks.push(body);
      this.result = this.check();
      return answer(202, { jobId: 'job-1' });
    }
    if (method === 'DELETE') return answer(200, { ok: true });
    return answer(200, this.hangs ? { state: 'running' } : { state: 'done', result: this.result });
  }
}
