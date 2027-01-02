import type { TestMachine } from '@funny/shared/test-progress';
import { Server } from 'lucide-react';

import { formatDuration, StatusIcon, type TFunction } from './progress-parts';

/**
 * The machine a suite runs on when it is not this computer: creating it and sending
 * the files takes most of a minute, in which no test reports anything.
 */
export function TestMachineCard({
  suite,
  machine,
  now,
  t,
}: {
  suite: string;
  machine: TestMachine;
  now: number;
  t: TFunction;
}) {
  const { provider, steps, unavailable } = machine;
  // The machine is deleted whatever happened: the step before is the one that failed.
  const failed = unavailable ? steps.findLast((step) => step.id !== 'delete') : undefined;
  return (
    <div
      className="bg-muted/40 ml-5 flex flex-col gap-1 rounded-md border px-2 py-1.5"
      data-testid={`test-progress-machine-${suite}`}
    >
      <span className="flex items-center gap-1.5 font-medium">
        <Server className="size-3.5" aria-hidden />
        {t(unavailable ? 'testProgress.machine.unavailable' : 'testProgress.machine.title', {
          provider,
        })}
      </span>
      <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
        {steps.map((step) => {
          const open = step.durationMs === undefined;
          const ended = step === failed ? 'failed' : 'passed';
          return (
            <li
              key={`${step.id}:${step.startedAt}`}
              className="flex items-center gap-1.5"
              data-testid={`test-progress-machine-step-${step.id}`}
              data-status={open ? 'running' : ended}
            >
              <StatusIcon status={open ? 'running' : ended} />
              <span>{t(`testProgress.machine.steps.${step.id}`)}</span>
              <span className="tabular-nums">
                {formatDuration(step.durationMs ?? now - step.startedAt, t)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
