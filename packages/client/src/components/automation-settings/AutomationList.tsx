import type { Automation } from '@funny/shared';
import type { RepoAutomation } from '@funny/shared/contracts/automations';
import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { AutomationRow } from './AutomationRow';
import { RepoAutomationRows } from './RepoAutomations';
import type { AutomationRowContext } from './row-context';

/** Automations under one project heading; `project` is null for a single-project list. */
export interface AutomationGroup {
  project: { id: string; name: string } | null;
  items: Automation[];
  /** The ones its repository defines, on or off; a single project's list has its own section. */
  defined: RepoAutomation[];
}

/** One group with no heading, or one group per project that has automations. */
export function groupAutomations(
  allProjects: boolean,
  automations: Automation[],
  projects: { id: string; name: string }[],
  definedIn: (projectId: string) => RepoAutomation[],
): AutomationGroup[] {
  if (!allProjects) return [{ project: null, items: automations, defined: [] }];
  return projects.flatMap((project) => {
    const items = automations.filter((a) => a.projectId === project.id);
    const defined = definedIn(project.id);
    return items.length + defined.length > 0 ? [{ project, items, defined }] : [];
  });
}

export function CreateAutomationButton({
  testId,
  onClick,
  children,
}: {
  testId: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button variant="outline" size="sm" gap="snug" data-testid={testId} onClick={onClick}>
      <Plus className="icon-sm" />
      {children}
    </Button>
  );
}

interface GroupListProps {
  /** The caller's automations: a row of the repository's finds its runs there. */
  own: Automation[];
  rows: AutomationRowContext;
  onDuplicate: (projectId: string, automation: RepoAutomation) => void;
}

function AutomationGroupSection({
  group,
  own,
  rows,
  onDuplicate,
}: GroupListProps & { group: AutomationGroup }) {
  const { project, items, defined } = group;
  return (
    <section
      className={cn(project ? 'space-y-2' : 'space-y-4')}
      data-testid={project ? `automations-group-${project.id}` : undefined}
    >
      {project && <h3 className="text-muted-foreground text-xs font-medium">{project.name}</h3>}
      {items.map((a) => (
        <AutomationRow
          key={a.id}
          a={a}
          runsOpen={rows.runsAutomationId === a.id}
          runs={rows.runs}
          onTrigger={rows.onTrigger}
          triggering={rows.triggeringIds.has(a.id)}
          onToggleEnabled={rows.onToggleEnabled}
          onViewRuns={rows.onViewRuns}
          onEdit={rows.onEdit}
          onDelete={rows.onDelete}
          onOpenThread={(threadId) => rows.onOpenThread(a, threadId)}
          onCloseRuns={rows.onCloseRuns}
        />
      ))}
      {project && (
        <RepoAutomationRows
          automations={defined}
          own={own}
          rows={rows}
          onDuplicate={(automation) => onDuplicate(project.id, automation)}
        />
      )}
    </section>
  );
}

export function AutomationGroups({
  groups,
  ...list
}: GroupListProps & { groups: AutomationGroup[] }) {
  return (
    <>
      {groups.map((group) => (
        <AutomationGroupSection key={group.project?.id ?? 'project'} group={group} {...list} />
      ))}
    </>
  );
}
