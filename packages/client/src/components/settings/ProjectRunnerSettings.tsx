import type { ProjectRunnerSettingsResponse, RunnerInfo } from '@funny/shared/runner-protocol';
import { AlertTriangle, KeyRound, Save, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { externalRunnerOf, projectRunnersMayHaveChanged } from '@/data/runner/queries';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useProjectStore } from '@/stores/project-store';

/**
 * The one runner a project runs on (project-runner-binding), and the user's
 * default runner, which a new project gets. A project may also carry its own
 * GitHub token.
 */
export function ProjectRunnerSettings() {
  const { t } = useTranslation();
  const projectId = useProjectStore((s) => s.selectedProjectId);
  const [settings, setSettings] = useState<ProjectRunnerSettingsResponse | null>(null);
  const [saving, setSaving] = useState(false);

  // The settings are set from the request's promise callback, so the effect
  // only starts the request.
  useEffect(() => {
    if (!projectId) return;
    void api.getProjectRunnerSettings(projectId).then((result) => {
      if (result.isErr()) {
        toast.error(t('projectRunner.loadError', 'Failed to load runner settings'), {
          description: result.error.message,
        });
        return;
      }
      setSettings(result.value);
    });
  }, [projectId, t]);

  const apply = useCallback(
    async (
      action: () => ReturnType<typeof api.getProjectRunnerSettings>,
      successMessage: string,
    ) => {
      await whilePending(setSaving, async () => {
        const result = await action();
        if (result.isErr()) {
          toast.error(t('projectRunner.saveError', 'Failed to save runner settings'), {
            description: result.error.message,
          });
          return;
        }
        setSettings((current) => ({ ...current, ...result.value }));
        projectRunnersMayHaveChanged();
        toast.success(successMessage);
      });
    },
    [t],
  );

  if (!projectId || !settings) {
    return <LoadingState padding="md" fill={false} label={t('common.loading', 'Loading…')} />;
  }

  const runners = settings.runners ?? [];
  const current = runners.find((r) => r.runnerId === settings.dedicatedRunnerId);

  const changeRunner = (runnerId: string) =>
    apply(
      () => api.updateProjectRunnerSettings(projectId, { dedicatedRunnerId: runnerId }),
      t('projectRunner.saved', 'Runner settings saved'),
    );

  // The projects without a runner get the new default: read this one again.
  const changeDefault = (runnerId: string) =>
    apply(
      () => api.setGeneralRunner(runnerId).andThen(() => api.getProjectRunnerSettings(projectId)),
      t('projectRunner.saved', 'Runner settings saved'),
    );

  const saveToken = (token: string | null) =>
    apply(
      () => api.updateProjectRunnerSettings(projectId, { githubToken: token }),
      token
        ? t('projectRunner.tokenSaved', 'Project GitHub token saved')
        : t('projectRunner.tokenCleared', 'Project GitHub token removed'),
    );

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold">
            {t('projectRunner.runnerTitle', 'Runner for this project')}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t(
              'projectRunner.runnerDesc',
              'This project runs only on this machine. While it is offline, nothing takes its place.',
            )}
          </p>
        </div>
        <div className="border-border/50 flex flex-col gap-3 rounded-lg border p-4">
          <RunnerSelect
            runners={runners}
            value={current?.runnerId}
            onChange={changeRunner}
            disabled={saving}
            testId="project-runner-select"
          />
          {runners.length > 0 && !current && (
            <RunnerAlert testId="project-runner-missing-alert">
              {t(
                'projectRunner.missing',
                'This project has no runner. Its agents will not run until you choose one.',
              )}
            </RunnerAlert>
          )}
          {current?.status === 'offline' && (
            <RunnerAlert testId="project-runner-offline-alert">
              {t(
                'projectRunner.offline',
                "This project's runner is offline. Its agents will not run until it reconnects.",
              )}
            </RunnerAlert>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold">
            {t('projectRunner.defaultTitle', 'Your default runner')}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t(
              'projectRunner.defaultDesc',
              'New projects get this runner, and scratch threads run on it. Changing it does not move the projects that already have a runner.',
            )}
          </p>
        </div>
        <div className="border-border/50 rounded-lg border p-4">
          <RunnerSelect
            runners={runners}
            value={settings.generalRunnerId ?? undefined}
            onChange={changeDefault}
            disabled={saving}
            testId="project-runner-default-select"
          />
        </div>
      </section>

      <GitCredentialsSection settings={settings} saving={saving} onSaveToken={saveToken} />
    </div>
  );
}

function RunnerSelect({
  runners,
  value,
  onChange,
  disabled,
  testId,
}: {
  runners: RunnerInfo[];
  value: string | undefined;
  onChange: (runnerId: string) => void;
  disabled: boolean;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <Select
      value={value ?? ''}
      onValueChange={onChange}
      disabled={disabled || runners.length === 0}
    >
      <SelectTrigger className="w-full max-w-md" data-testid={testId}>
        <SelectValue
          placeholder={
            runners.length === 0
              ? t('projectRunner.none', 'No runner is linked')
              : t('projectRunner.choose', 'Choose a runner')
          }
        />
      </SelectTrigger>
      <SelectContent>
        {runners.map((runner) => (
          <SelectItem key={runner.runnerId} value={runner.runnerId}>
            <RunnerLabel runner={runner} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RunnerAlert({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <Alert variant="destructive" data-testid={testId}>
      <AlertTriangle className="icon-sm" />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function GitCredentialsSection({
  settings,
  saving,
  onSaveToken,
}: {
  settings: ProjectRunnerSettingsResponse;
  saving: boolean;
  onSaveToken: (token: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [tokenDraft, setTokenDraft] = useState('');
  const saveToken = (token: string | null) => onSaveToken(token).then(() => setTokenDraft(''));

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">{t('projectRunner.gitTitle', 'Git credentials')}</h3>
        <p className="text-muted-foreground text-xs">
          {settings.hasGithubToken
            ? t('projectRunner.tokenSet', 'This project uses its own GitHub token.')
            : t(
                'projectRunner.tokenInherited',
                'This project uses your personal GitHub token from your profile.',
              )}
        </p>
      </div>
      {externalRunnerOf(settings) && !settings.hasGithubToken && (
        <Alert data-testid="project-runner-personal-token-warning">
          <KeyRound className="icon-sm" />
          <AlertDescription>
            {t(
              'projectRunner.personalTokenWarning',
              'This runner uses your personal GitHub token, which can reach all your repositories. Consider a fine-grained token limited to this repository.',
            )}
          </AlertDescription>
        </Alert>
      )}
      <form
        className="border-border/50 flex flex-wrap items-center gap-2 rounded-lg border p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!saving && tokenDraft.trim()) saveToken(tokenDraft.trim());
        }}
        data-testid="project-runner-github-token-form"
      >
        <Input
          mono
          type="password"
          value={tokenDraft}
          onChange={(e) => setTokenDraft(e.target.value)}
          placeholder={t('projectRunner.tokenPlaceholder', 'github_pat_…')}
          className={cn('max-w-md flex-1')}
          autoComplete="off"
          data-testid="project-runner-github-token"
        />
        <Button
          type="submit"
          size="sm"
          disabled={saving || !tokenDraft.trim()}
          data-testid="project-runner-github-token-save"
        >
          <Save className="icon-sm mr-1.5" />
          {t('common.save', 'Save')}
        </Button>
        {settings.hasGithubToken && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => saveToken(null)}
            disabled={saving}
            data-testid="project-runner-github-token-clear"
          >
            <Trash2 className="icon-sm mr-1.5" />
            {t('projectRunner.useProfileToken', 'Use my personal token')}
          </Button>
        )}
      </form>
    </section>
  );
}

function RunnerLabel({ runner }: { runner: RunnerInfo }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className={cn(
          'size-2 shrink-0 rounded-full',
          runner.status === 'online' ? 'bg-status-success' : 'bg-muted-foreground/40',
        )}
      />
      <span className="truncate">{runner.name}</span>
    </span>
  );
}
