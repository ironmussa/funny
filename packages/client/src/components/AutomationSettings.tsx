import type { Automation } from '@funny/shared';
import { type ComponentProps, type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { EmptyState } from '@/components/ui/empty-state';
import { deleteAutomation, updateAutomation } from '@/data/automations/actions';
import { useWithRepoAutomations } from '@/data/automations/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectStore } from '@/stores/project-store';

import {
  type AutomationFilter,
  type AutomationStatus,
  matchesAutomation,
  matchesRepoAutomation,
} from './automation-settings/automation-filter';
import { AutomationFormDialog } from './automation-settings/AutomationFormDialog';
import {
  AutomationGroups,
  CreateAutomationButton,
  groupAutomations,
} from './automation-settings/AutomationList';
import { RepoAutomations } from './automation-settings/RepoAutomations';
import type { AutomationRowContext } from './automation-settings/row-context';
import {
  useAutomationDialog,
  useAutomationTrigger,
  useListedAutomations,
  useRunHistory,
} from './automation-settings/use-automation-settings';

const handleToggleEnabled = async (a: Automation) => {
  await updateAutomation(a.id, { enabled: !a.enabled });
};

const handleDelete = async (a: Automation) => {
  await deleteAutomation(a.id);
};

interface AutomationSettingsProps {
  /** Project whose automations to manage. Defaults to the selected project
   *  (settings page); the automation inbox passes its own choice. */
  projectId?: string | null;
  /** List the automations of every project, grouped by project.
   *  Overrides `projectId`. */
  allProjects?: boolean;
  /** Lists only the automations with this text in their name or prompt. */
  search?: string;
  /** Lists only the automations that are on, or off. */
  status?: AutomationStatus;
  /** A run's thread is about to open: a popup closes. */
  onLeave?: () => void;
  /** Places the create button and the list; one under the other by default. */
  layout?: (parts: { create: ReactNode; list: ReactNode }) => ReactNode;
}

interface GroupsOrEmptyProps {
  /** Whether there is any automation, the repository's included. */
  hasAny: boolean;
  /** Some repository is still being read: an empty list says nothing yet. */
  reading: boolean;
  allProjects: boolean;
  list: ComponentProps<typeof AutomationGroups>;
  onCreate: () => void;
}

/** The groups, or why there is none: one project's repository has its own section below. */
function GroupsOrEmpty({ hasAny, reading, allProjects, list, onCreate }: GroupsOrEmptyProps) {
  const { t } = useTranslation();
  if (reading && list.groups.length === 0) return null;
  if (!hasAny) {
    return (
      <EmptyState
        padding="md"
        fill={false}
        title="No automations yet."
        action={
          <CreateAutomationButton testId="automations-create-first" onClick={onCreate}>
            Create your first automation
          </CreateAutomationButton>
        }
      />
    );
  }
  if (allProjects && list.groups.length === 0) {
    return <EmptyState padding="md" fill={false} title={t('automationInbox.noAutomationMatch')} />;
  }
  return <AutomationGroups {...list} />;
}

const stacked: NonNullable<AutomationSettingsProps['layout']> = ({ create, list }) => (
  <div className="space-y-4">
    {create && <div className="flex items-center justify-end">{create}</div>}
    {list}
  </div>
);

/** The automations of the project (or of all of them) and their groups, narrowed to `filter`. */
function useShownAutomations(
  projectId: string | null | undefined,
  allProjects: boolean,
  { search, status }: AutomationFilter,
) {
  const storeProjectId = useProjectStore((s) => s.selectedProjectId);
  const selectedProjectId = projectId === undefined ? storeProjectId : projectId;

  const projects = useProjects();
  const automations = useListedAutomations(selectedProjectId, allProjects);
  const projectIds = useMemo(() => {
    if (allProjects) return projects.map((project) => project.id);
    return selectedProjectId ? [selectedProjectId] : [];
  }, [allProjects, projects, selectedProjectId]);
  const { outside, definedIn, reading } = useWithRepoAutomations(automations, projectIds);
  const groups = useMemo(() => {
    const filter = { search, status };
    return groupAutomations(
      allProjects,
      outside.filter((a) => matchesAutomation(a, filter)),
      projects,
      (id) => definedIn(id).filter((automation) => matchesRepoAutomation(automation, filter)),
    );
  }, [allProjects, outside, definedIn, search, status, projects]);
  const hasAny = automations.length > 0 || projectIds.some((id) => definedIn(id).length > 0);
  return { selectedProjectId, projects, automations, groups, hasAny, reading };
}

export function AutomationSettings({
  projectId,
  allProjects = false,
  search = '',
  status = 'all',
  onLeave,
  layout = stacked,
}: AutomationSettingsProps = {}) {
  const navigate = useNavigate();
  const { selectedProjectId, projects, automations, groups, hasAny, reading } = useShownAutomations(
    projectId,
    allProjects,
    { search, status },
  );
  const dialog = useAutomationDialog(selectedProjectId, projects[0]?.id ?? null);
  const { triggeringIds, handleTrigger } = useAutomationTrigger();
  const history = useRunHistory();

  const rows: AutomationRowContext = {
    runsAutomationId: history.runsAutomationId,
    runs: history.runs,
    triggeringIds,
    onTrigger: handleTrigger,
    onToggleEnabled: handleToggleEnabled,
    onViewRuns: history.viewRuns,
    onEdit: dialog.openEditDialog,
    onDelete: handleDelete,
    onOpenThread: (a, threadId) => {
      onLeave?.();
      showThreadInGrid(threadId, navigate);
    },
    onCloseRuns: history.closeRuns,
  };

  if (!selectedProjectId && !allProjects) {
    return <EmptyState padding="md" fill={false} title="Select a project to manage automations." />;
  }

  // The empty list has its own create button.
  const create = hasAny && (
    <CreateAutomationButton testId="automations-create" onClick={dialog.openCreateDialog}>
      Create
    </CreateAutomationButton>
  );

  const list = (
    <div className="space-y-4">
      <GroupsOrEmpty
        hasAny={hasAny}
        reading={reading}
        allProjects={allProjects}
        list={{ groups, own: automations, rows, onDuplicate: dialog.openCopyDialog }}
        onCreate={dialog.openCreateDialog}
      />
      {!allProjects && selectedProjectId && (
        <RepoAutomations
          projectId={selectedProjectId}
          automations={automations}
          search={search}
          status={status}
          rows={rows}
          onDuplicate={(automation) => dialog.openCopyDialog(selectedProjectId, automation)}
        />
      )}
    </div>
  );

  return (
    <>
      {layout({ create, list })}

      <AutomationFormDialog
        open={dialog.dialogOpen}
        onOpenChange={dialog.setDialogOpen}
        isEditing={dialog.isEditing}
        form={dialog.form}
        setForm={dialog.setForm}
        onSave={dialog.handleSave}
        projectField={{
          projects,
          value: dialog.formProjectId,
          onChange: dialog.setFormProjectId,
        }}
      />
    </>
  );
}
