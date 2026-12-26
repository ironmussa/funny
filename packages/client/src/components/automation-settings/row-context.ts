import type { Automation, AutomationRun } from '@funny/shared';

/** What the rows of the list share: the open run history and the row actions. */
export interface AutomationRowContext {
  runsAutomationId: string | null;
  runs: AutomationRun[];
  triggeringIds: ReadonlySet<string>;
  onTrigger: (a: Automation) => void;
  onToggleEnabled: (a: Automation) => void;
  onViewRuns: (automationId: string) => void;
  onEdit: (a: Automation) => void;
  onDelete: (a: Automation) => void;
  onOpenThread: (a: Automation, threadId: string) => void;
  onCloseRuns: () => void;
}
