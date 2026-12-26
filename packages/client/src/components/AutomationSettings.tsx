import type { Automation } from '@funny/shared';
import { includesSearchText } from '@funny/shared/lib/text-search';
import { type ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { showThreadInGrid } from '@/components/live-columns/grid-thread-opener';
import { EmptyState } from '@/components/ui/empty-state';
import { deleteAutomation, updateAutomation } from '@/data/automations/actions';
import { useAutomationsOutsideRepository } from '@/data/automations/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectStore } from '@/stores/project-store';

import { AutomationFormDialog } from './automation-settings/AutomationFormDialog';
import {
  AutomationGroups,
  type AutomationRowContext,
  CreateAutomationButton,
  groupAutomations,
} from './automation-settings/AutomationList';
import { RepoAutomations } from './automation-settings/RepoAutomations';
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
  /** A run's thread is about to open: a popup closes. */
  onLeave?: () => void;
  /** Places the create button and the list; one under the other by default. */
  layout?: (parts: { create: ReactNode; list: ReactNode }) => ReactNode;
}

/** The automations with `text` in their name or prompt; all of them without a text. */
function searchAutomations(automations: Automation[], text: string): Automation[] {
  const needle = text.trim();
  if (!needle) return automations;
  return automations.filter(
    (a) => includesSearchText(a.name, needle) || includesSearchText(a.prompt, needle),
  );
}

interface MadeInFunnyProps {
  /** Whether there is any automation, the repository's included. */
  hasAny: boolean;
  allProjects: boolean;
  groups: ReturnType<typeof groupAutomations>;
  rows: AutomationRowContext;
  onCreate: () => void;
}

/** The automations made in funny: empty when all of them are the repository's, listed below. */
function MadeInFunny({ hasAny, allProjects, groups, rows, onCreate }: MadeInFunnyProps) {
  const { t } = useTranslation();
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
  if (allProjects && groups.length === 0) {
    return <EmptyState padding="md" fill={false} title={t('automationInbox.noAutomationMatch')} />;
  }
  return <AutomationGroups groups={groups} rows={rows} />;
}

const stacked: NonNullable<AutomationSettingsProps['layout']> = ({ create, list }) => (
  <div className="space-y-4">
    {create && <div className="flex items-center justify-end">{create}</div>}
    {list}
  </div>
);

/** The automations of the project (or of all of them) and their groups, narrowed to `search`. */
function useShownAutomations(
  projectId: string | null | undefined,
  allProjects: boolean,
  search: string,
) {
  const storeProjectId = useProjectStore((s) => s.selectedProjectId);
  const selectedProjectId = projectId === undefined ? storeProjectId : projectId;

  const projects = useProjects();
  const automations = useListedAutomations(selectedProjectId, allProjects);
  // One project's screen lists the repository's automations in their own section.
  const listed = useAutomationsOutsideRepository(
    automations,
    allProjects ? null : selectedProjectId,
  );
  const groups = useMemo(
    () => groupAutomations(allProjects, searchAutomations(listed, search), projects),
    [allProjects, listed, search, projects],
  );
  return { selectedProjectId, projects, automations, groups };
}

export function AutomationSettings({
  projectId,
  allProjects = false,
  search = '',
  onLeave,
  layout = stacked,
}: AutomationSettingsProps = {}) {
  const navigate = useNavigate();
  const { selectedProjectId, projects, automations, groups } = useShownAutomations(
    projectId,
    allProjects,
    search,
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
  const create = automations.length > 0 && (
    <CreateAutomationButton testId="automations-create" onClick={dialog.openCreateDialog}>
      Create
    </CreateAutomationButton>
  );

  const list = (
    <div className="space-y-4">
      <MadeInFunny
        hasAny={automations.length > 0}
        allProjects={allProjects}
        groups={groups}
        rows={rows}
        onCreate={dialog.openCreateDialog}
      />
      {!allProjects && selectedProjectId && (
        <RepoAutomations
          projectId={selectedProjectId}
          automations={automations}
          search={search}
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
