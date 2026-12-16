import { FolderOpen, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useOpenAddedProject } from '@/hooks/use-open-added-project';
import { api } from '@/lib/api';
import { toastError } from '@/lib/toast-error';
import { buildPath } from '@/lib/url';
import { useAuthStore } from '@/stores/auth-store';
import { useCloneRetryStore } from '@/stores/clone-retry-store';
import { useProjectStore } from '@/stores/project-store';

import { AddModeTabs, type AddMode } from './add-project/AddModeTabs';
import { GitInitDialog } from './add-project/GitInitDialog';
import { CloneRepoView } from './CloneRepoView';
import { FolderPicker } from './FolderPicker';

export function AddProjectView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openAddedProject = useOpenAddedProject();
  const loadProjects = useProjectStore((s) => s.loadProjects);
  // A clone retried from the activity panel opens on the GitHub tab, filled.
  const [cloneRetry] = useState(() => useCloneRetryStore.getState().pending);
  useEffect(() => {
    if (cloneRetry) useCloneRetryStore.getState().take();
  }, [cloneRetry]);
  const [mode, setMode] = useState<AddMode>(cloneRetry ? 'github' : 'local');
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectPath, setNewProjectPath] = useState('');
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [gitInitDialogOpen, setGitInitDialogOpen] = useState(false);
  const [isCloning, setIsCloning] = useState(false);

  const handleGitInit = async () => {
    setGitInitDialogOpen(false);
    setIsCreating(true);
    const initResult = await api.gitInit(newProjectPath);
    if (initResult.isErr()) {
      toastError(initResult.error, 'createProject');
      setIsCreating(false);
      return;
    }
    const retryResult = await api.createProject(newProjectName, newProjectPath);
    if (retryResult.isErr()) {
      toastError(retryResult.error, 'createProject');
      setIsCreating(false);
      return;
    }
    await loadProjects();
    toast.success(
      t('project.created', {
        name: newProjectName,
        defaultValue: `Project "${newProjectName}" created`,
      }),
    );
    openAddedProject(retryResult.value.id);
    setIsCreating(false);
  };

  const showExistingProject = async (orgId: string | null, message: string) => {
    if (useAuthStore.getState().activeOrgId !== orgId) return false;
    const existing = await api.listProjects(orgId);
    if (existing.isErr() || useAuthStore.getState().activeOrgId !== orgId) return false;
    const project = existing.value.find(
      (p) => p.path === newProjectPath.trim().replace(/\/$/, '') || p.name === newProjectName,
    );
    if (!project) return false;
    await loadProjects();
    const projectUrl = buildPath(`/projects/${project.id}`);
    toast.error(message, {
      action: {
        label: t('sidebar.openExistingProject'),
        onClick: () => navigate(projectUrl),
      },
    });
    return true;
  };

  const handleAddProject = async () => {
    if (!newProjectName || !newProjectPath || isCreating) return;
    setIsCreating(true);
    const orgId = useAuthStore.getState().activeOrgId;
    const result = await api.createProject(newProjectName, newProjectPath);
    if (result.isErr()) {
      if (
        result.error.message?.includes('Not a git repository') ||
        result.error.message?.includes('nested inside another git repository')
      ) {
        setIsCreating(false);
        setGitInitDialogOpen(true);
        return;
      }
      if (
        result.error.type === 'CONFLICT' &&
        (await showExistingProject(orgId, result.error.message))
      ) {
        setIsCreating(false);
        return;
      }
      toastError(result.error, 'createProject');
      setIsCreating(false);
      return;
    }
    await loadProjects();
    toast.success(
      t('project.created', {
        name: newProjectName,
        defaultValue: `Project "${newProjectName}" created`,
      }),
    );
    openAddedProject(result.value.id);
    setIsCreating(false);
  };

  return (
    <ScrollArea className="mt-4 flex flex-1 justify-center md:mt-[10vh]">
      <div className="mx-auto w-full max-w-md space-y-6 px-4 pb-8">
        {!isCloning && (
          <div className="space-y-2 text-center">
            <div className="bg-primary/10 mx-auto flex size-12 items-center justify-center rounded-full">
              <Plus className="icon-xl text-primary" />
            </div>
            <h2 className="text-xl font-semibold">{t('sidebar.addProject')}</h2>
          </div>
        )}

        <AddModeTabs mode={mode} hidden={isCloning} onModeChange={setMode} />

        {mode === 'local' ? (
          <div className="space-y-4">
            <p className="text-muted-foreground text-center text-sm">
              {t('sidebar.addProjectDescription', {
                defaultValue: 'Enter the project name and select the folder path.',
              })}
            </p>
            <div>
              <label htmlFor="add-project-name" className="mb-1.5 block text-sm font-medium">
                {t('sidebar.projectName')}
              </label>
              <Input
                id="add-project-name"
                data-testid="add-project-name"
                placeholder={t('sidebar.projectName')}
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="add-project-path" className="mb-1.5 block text-sm font-medium">
                {t('sidebar.absolutePath')}
              </label>
              <div className="flex gap-2">
                <Input
                  id="add-project-path"
                  data-testid="add-project-path"
                  className="flex-1"
                  placeholder={t('sidebar.absolutePath')}
                  value={newProjectPath}
                  onChange={(e) => setNewProjectPath(e.target.value)}
                />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      data-testid="add-project-browse"
                      variant="outline"
                      size="sm"
                      onClick={() => setFolderPickerOpen(true)}
                      aria-label={t('sidebar.browseFolder')}
                    >
                      <FolderOpen className="icon-base" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{t('sidebar.browseFolder')}</TooltipContent>
                </Tooltip>
              </div>
            </div>
            <div className="flex gap-2 pt-2">
              <Button
                data-testid="add-project-cancel"
                variant="outline"
                className="flex-1"
                onClick={() => navigate(buildPath('/'))}
              >
                {t('common.cancel', { defaultValue: 'Cancel' })}
              </Button>
              <Button
                data-testid="add-project-submit"
                className="flex-1"
                onClick={handleAddProject}
                disabled={isCreating || !newProjectName || !newProjectPath}
              >
                {isCreating ? (
                  <>
                    <Spinner size="base" className="mr-2" />
                    {t('common.loading')}
                  </>
                ) : (
                  t('sidebar.add')
                )}
              </Button>
            </div>
          </div>
        ) : (
          <CloneRepoView onCloningChange={setIsCloning} initialValues={cloneRetry ?? undefined} />
        )}
      </div>

      {folderPickerOpen && (
        <FolderPicker
          onSelect={async (path) => {
            setNewProjectPath(path);
            setFolderPickerOpen(false);
            if (!newProjectName) {
              const result = await api.repoName(path);
              if (result.isOk() && result.value.name) {
                setNewProjectName(result.value.name);
              } else {
                const folderName = path.split(/[\\/]/).filter(Boolean).pop() || '';
                setNewProjectName(folderName);
              }
            }
          }}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}

      <GitInitDialog
        open={gitInitDialogOpen}
        path={newProjectPath}
        onOpenChange={setGitInitDialogOpen}
        onConfirm={handleGitInit}
      />
    </ScrollArea>
  );
}
