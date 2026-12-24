import {
  Profiler,
  type ProfilerOnRenderCallback,
  type ReactNode,
  useContext,
  useMemo,
} from 'react';

import { DockPanelVisibleContext } from '@/components/dockview/panel-visibility';
import { reportReactCommit } from '@/lib/react-commit-telemetry';

/** The profiler callback of a surface whose dock panel is shown, hidden, or absent (`undefined`). */
const onRenderWhile =
  (visible: boolean | undefined): ProfilerOnRenderCallback =>
  (surface, phase, actualDuration, baseDuration) => {
    reportReactCommit({ surface, phase, actualDuration, baseDuration, visible });
  };

/**
 * Measures the commits of one UI surface and publishes the long ones as
 * `ui.react_commit` (`lib/react-commit-telemetry.ts`). Wrap leaf surfaces (the
 * thread list, a conversation, a tool): a profiler's time includes every
 * surface nested in it.
 */
export function RenderProfiler({ surface, children }: { surface: string; children: ReactNode }) {
  const visible = useContext(DockPanelVisibleContext);
  const onRender = useMemo(() => onRenderWhile(visible), [visible]);
  return (
    <Profiler id={surface} onRender={onRender}>
      {children}
    </Profiler>
  );
}
