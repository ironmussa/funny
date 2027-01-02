// Live test progress for the client's `test-progress` visualizer.
//
// `run-tests.ts` feeds each suite's output, line by line, to the parser in
// `@funny/shared/checks`, and a `ProgressFile` rewrites the JSON file `FUNNY_TEST_PROGRESS`
// names (atomically, at most every `intervalMs`). The shape is `TestProgress` in
// `@funny/shared/test-progress`.

import { suiteFields, type SuiteCounts } from '../packages/shared/src/checks';
import {
  openProgressFile,
  type ThrottledJsonFile,
  type ThrottleOptions,
} from '../packages/shared/src/checks/progress-file';
import {
  TEST_PROGRESS_VERSION,
  type TestMachine,
  type TestProgress,
  type TestMachineStepId,
  type TestProgressSuite,
} from '../packages/shared/src/test-progress';

interface ProgressFileOptions extends ThrottleOptions {
  /** Suites the runner runs at once. */
  concurrency?: number;
}

function queuedSuite({ name, related }: { name: string; related: boolean }): TestProgressSuite {
  return {
    name,
    related,
    status: 'queued',
    passed: 0,
    failed: 0,
    skipped: 0,
    running: [],
    slow: [],
    failures: [],
    files: [],
  };
}

/** Rewrites the progress file as suites start, report and finish. */
export class ProgressFile {
  private readonly file: ThrottledJsonFile<TestProgress>;

  constructor(
    path: string,
    suites: readonly { name: string; related: boolean }[],
    options: ProgressFileOptions = {},
  ) {
    this.file = openProgressFile<TestProgress>(
      path,
      (head) => ({ version: TEST_PROGRESS_VERSION, ...head, suites: suites.map(queuedSuite) }),
      options,
    );
  }

  start(index: number): void {
    this.patch(index, { status: 'running', startedAt: this.file.now() });
  }

  report(index: number, counts: SuiteCounts): void {
    this.patch(index, suiteFields(counts));
  }

  /** The suite's machine went on to its next step. */
  machineStep(index: number, provider: string, id: TestMachineStepId): void {
    const steps = this.file.value.suites[index].machine?.steps ?? [];
    if (steps.at(-1)?.id === id) return;
    const next = { id, startedAt: this.file.now() };
    this.patch(index, { machine: { provider, steps: [...this.ended(steps), next] } });
  }

  /** The machine could not run the suite: it waits for its turn on this computer. */
  machineUnavailable(index: number): void {
    const { machine } = this.file.value.suites[index];
    if (!machine) return;
    this.patch(index, {
      status: 'queued',
      machine: { ...machine, steps: this.ended(machine.steps), unavailable: true },
    });
  }

  /** The steps with the open one ended now. */
  private ended(steps: TestMachine['steps']): TestMachine['steps'] {
    const now = this.file.now();
    return steps.map((step) => ({ ...step, durationMs: step.durationMs ?? now - step.startedAt }));
  }

  finish(index: number, code: number, durationMs: number): void {
    const { machine } = this.file.value.suites[index];
    this.patch(index, {
      status: code === 0 ? 'passed' : 'failed',
      durationMs,
      running: [],
      ...(machine && { machine: { ...machine, steps: this.ended(machine.steps) } }),
    });
  }

  /** Marks the run finished and writes it now. */
  close(code: number): void {
    this.file.value.status = code === 0 ? 'passed' : 'failed';
    this.file.value.finishedAt = this.file.now();
    this.file.flush();
  }

  private patch(index: number, fields: Partial<TestProgressSuite>): void {
    Object.assign(this.file.value.suites[index], fields);
    this.file.changed();
  }
}
