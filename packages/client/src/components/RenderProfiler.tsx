import { Profiler, type ProfilerOnRenderCallback, type ReactNode } from 'react';

import { reportReactCommit } from '@/lib/react-commit-telemetry';

const onRender: ProfilerOnRenderCallback = (surface, phase, actualDuration, baseDuration) => {
  reportReactCommit({ surface, phase, actualDuration, baseDuration });
};

/**
 * Measures the commits of one UI surface and publishes the long ones as
 * `ui.react_commit` (`lib/react-commit-telemetry.ts`). Wrap leaf surfaces (the
 * thread list, a conversation, a tool): a profiler's time includes every
 * surface nested in it.
 */
export function RenderProfiler({ surface, children }: { surface: string; children: ReactNode }) {
  return (
    <Profiler id={surface} onRender={onRender}>
      {children}
    </Profiler>
  );
}
