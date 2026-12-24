import type { AgentExecutionProfileResponse } from '@funny/shared';
import { Bot, Check, Copy, Plus, Save, SquareTerminal, Trash2 } from 'lucide-react';
import type { ComponentProps, FormEvent } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { WithTooltip } from '@/components/ui/tooltip';
import { TooltipCode } from '@/components/ui/tooltip-code';
import { setProjectAgentProfile } from '@/data/agent-profiles/actions';
import { refreshProjectAgentProfiles } from '@/data/agent-profiles/queries';
import { useProjectById, useProjects } from '@/data/projects/hooks';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import {
  buildClaudeLoginCommand,
  defaultProfileConfigDir,
  isWindowsShellList,
  LOGIN_SHELL_KINDS,
  type LoginShellKind,
  preferredLoginShell,
} from '@/lib/agent-profile-commands';
import { api } from '@/lib/api';
import { openProviderLoginTerminal } from '@/lib/open-terminal-tab';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useProjectStore } from '@/stores/project-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTerminalStore } from '@/stores/terminal-store';

const NO_PROFILE_VALUE = '__default__';

interface ProfileDraft {
  name: string;
  configDir: string;
}

function profileToDraft(profile: AgentExecutionProfileResponse): ProfileDraft {
  return {
    name: profile.name,
    configDir: profile.config.claude.configDir,
  };
}

function profilesToDrafts(profiles: AgentExecutionProfileResponse[]): Record<string, ProfileDraft> {
  return Object.fromEntries(profiles.map((profile) => [profile.id, profileToDraft(profile)]));
}

function profileDraftPayload(draft: ProfileDraft) {
  return {
    name: draft.name.trim(),
    config: { claude: { configDir: draft.configDir.trim() } },
  };
}

/** An error handler that tells the user `title` and the error's message. */
function toastError(title: string) {
  return (error: { message: string }) => toast.error(title, { description: error.message });
}

/** The draft's payload, or null (after telling the user when a required field is empty). */
function completeDraftPayload(
  draft: ProfileDraft | undefined,
  t: ReturnType<typeof useTranslation>['t'],
): ReturnType<typeof profileDraftPayload> | null {
  // No draft: the profile is gone from the list, there is nothing to save.
  if (!draft) return null;
  const payload = profileDraftPayload(draft);
  if (payload.name && payload.config.claude.configDir) return payload;
  toast.error(t('agentProfiles.required', 'Name and config directory are required'));
  return null;
}

/** The agent execution profiles, or null after telling the user they could not be loaded. */
async function fetchProfiles(
  t: ReturnType<typeof useTranslation>['t'],
): Promise<AgentExecutionProfileResponse[] | null> {
  const result = await api.listAgentExecutionProfiles();
  if (result.isOk()) return result.value.profiles;
  toast.error(t('agentProfiles.loadError', 'Failed to load agent profiles'), {
    description: result.error.message,
  });
  return null;
}

/**
 * Which login command syntax is shown: the runner's OS once its shells are
 * known, until the user picks another one.
 */
function useLoginCommandShell() {
  const shells = useSettingsStore((s) => s.availableShells);
  const fetchAvailableShells = useSettingsStore((s) => s.fetchAvailableShells);
  const [picked, setShell] = useState<LoginShellKind | null>(null);
  useEffect(() => {
    void fetchAvailableShells();
  }, [fetchAvailableShells]);
  const shell = picked ?? preferredLoginShell(shells, navigator.platform);
  return { shell, setShell };
}

/**
 * Runs a profile's login in a funny terminal of the selected project (else the
 * first one), on that project's runner, and shows it. Null without a project.
 */
function useRunLoginInTerminal(): ((configDir: string) => void) | null {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projects = useProjects();
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const shells = useSettingsStore((s) => s.availableShells);
  const projectId =
    projects.find((project) => project.id === selectedProjectId)?.id ?? projects[0]?.id;
  if (!projectId) return null;
  return (configDir: string) => {
    const windows = isWindowsShellList(shells);
    openProviderLoginTerminal({
      projectId,
      command: buildClaudeLoginCommand(configDir, windows ? 'powershell' : 'posix'),
      shell: windows ? 'powershell' : 'default',
      label: t('agentProfiles.loginTerminalLabel', 'Claude login'),
    });
    useTerminalStore.getState().setPanelVisible(projectId, true);
    navigate(buildPath(`/projects/${projectId}`));
  };
}

const EMPTY_DRAFT: ProfileDraft = { name: '', configDir: '' };

/** The new-profile form's draft: its config directory follows the name until the user edits it. */
function useCreateProfileDraft() {
  const [draft, setDraft] = useState<ProfileDraft>(EMPTY_DRAFT);
  const [configDirEdited, setConfigDirEdited] = useState(false);
  const change = useCallback(
    (field: keyof ProfileDraft, value: string) => {
      if (field === 'configDir') {
        setConfigDirEdited(value.trim().length > 0);
        setDraft((current) => ({ ...current, configDir: value }));
        return;
      }
      setDraft((current) => ({
        name: value,
        configDir: configDirEdited ? current.configDir : defaultProfileConfigDir(value),
      }));
    },
    [configDirEdited],
  );
  const reset = useCallback(() => {
    setDraft(EMPTY_DRAFT);
    setConfigDirEdited(false);
  }, []);
  return { draft, change, reset };
}

/** The saved profiles, loaded on mount, and the edits drafted on each of them. */
function useSavedProfiles() {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState<AgentExecutionProfileResponse[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ProfileDraft>>({});
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    await whilePending(setLoading, async () => {
      const profiles = await fetchProfiles(t);
      if (!profiles) return;

      setProfiles(profiles);
      setDrafts(profilesToDrafts(profiles));
    });
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDraft = useCallback((id: string, field: keyof ProfileDraft, value: string) => {
    setDrafts((current) => ({
      ...current,
      [id]: {
        ...(current[id] ?? { name: '', configDir: '' }),
        [field]: value,
      },
    }));
  }, []);

  return { profiles, setProfiles, drafts, setDrafts, loading, updateDraft };
}

export function AgentExecutionProfilesSettings() {
  const { t } = useTranslation();
  const { profiles, setProfiles, drafts, setDrafts, loading, updateDraft } = useSavedProfiles();
  const create = useCreateProfileDraft();
  const { draft: createDraft, reset: resetCreateDraft } = create;
  const [creating, setCreating] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const login = useLoginCommandShell();
  const runInTerminal = useRunLoginInTerminal();

  const createProfile = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const payload = completeDraftPayload(createDraft, t);
      if (!payload) return;

      setCreating(true);
      const result = await api.createAgentExecutionProfile({
        provider: 'claude',
        ...payload,
      });
      setCreating(false);

      if (result.isErr()) {
        toast.error(t('agentProfiles.createError', 'Failed to create profile'), {
          description: result.error.message,
        });
        return;
      }

      setProfiles((current) => [...current, result.value]);
      refreshProjectAgentProfiles();
      setDrafts((current) => ({ ...current, [result.value.id]: profileToDraft(result.value) }));
      resetCreateDraft();
      toast.success(t('agentProfiles.created', 'Profile created'));
    },
    [createDraft, resetCreateDraft, setDrafts, setProfiles, t],
  );

  const saveProfile = useCallback(
    async (profile: AgentExecutionProfileResponse) => {
      const payload = completeDraftPayload(drafts[profile.id], t);
      if (!payload) return;

      setSavingId(profile.id);
      const result = await api.updateAgentExecutionProfile(profile.id, payload);
      setSavingId(null);

      result.match(
        (saved) => {
          setProfiles((current) => current.map((item) => (item.id === saved.id ? saved : item)));
          setDrafts((current) => ({ ...current, [saved.id]: profileToDraft(saved) }));
          refreshProjectAgentProfiles();
          toast.success(t('agentProfiles.saved', 'Profile saved'));
        },
        toastError(t('agentProfiles.saveError', 'Failed to save profile')),
      );
    },
    [drafts, setDrafts, setProfiles, t],
  );

  const deleteProfile = useCallback(
    async (profile: AgentExecutionProfileResponse) => {
      setSavingId(profile.id);
      const result = await api.deleteAgentExecutionProfile(profile.id);
      setSavingId(null);

      result.match(
        () => {
          setProfiles((current) => current.filter((item) => item.id !== profile.id));
          setDrafts((current) => {
            const next = { ...current };
            delete next[profile.id];
            return next;
          });
          refreshProjectAgentProfiles();
          toast.success(t('agentProfiles.deleted', 'Profile deleted'));
        },
        toastError(t('agentProfiles.deleteError', 'Failed to delete profile')),
      );
    },
    [setDrafts, setProfiles, t],
  );

  if (loading) {
    return <LoadingState padding="md" fill={false} label={t('common.loading', 'Loading…')} />;
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t('agentProfiles.profiles', 'Profiles')}</h3>
            <p className="text-muted-foreground text-xs">Claude</p>
          </div>
          <LoginShellPicker loginShell={login.shell} onLoginShellChange={login.setShell} />
        </div>

        <CreateProfileForm
          draft={createDraft}
          creating={creating}
          loginShell={login.shell}
          onDraftChange={create.change}
          onSubmit={createProfile}
        />

        <ProfileList
          profiles={profiles}
          drafts={drafts}
          savingId={savingId}
          loginShell={login.shell}
          onRunInTerminal={runInTerminal}
          onDraftChange={updateDraft}
          onSave={saveProfile}
          onDelete={deleteProfile}
        />
      </section>
    </div>
  );
}

/** The saved profiles, each in its own editor, or an empty state. */
function ProfileList({
  profiles,
  drafts,
  savingId,
  ...editorProps
}: {
  profiles: AgentExecutionProfileResponse[];
  drafts: Record<string, ProfileDraft>;
  savingId: string | null;
} & Pick<
  ComponentProps<typeof ProfileEditor>,
  'loginShell' | 'onRunInTerminal' | 'onDraftChange' | 'onSave' | 'onDelete'
>) {
  const { t } = useTranslation();
  if (profiles.length === 0) {
    return (
      <EmptyState
        fill={false}
        surface="dashed"
        icon={Bot}
        title={t('agentProfiles.empty', 'No profiles yet.')}
      />
    );
  }
  return (
    <div className="space-y-2">
      {profiles.map((profile) => (
        <ProfileEditor
          key={profile.id}
          profile={profile}
          draft={drafts[profile.id] ?? profileToDraft(profile)}
          saving={savingId === profile.id}
          {...editorProps}
        />
      ))}
    </div>
  );
}

export function ProjectAgentExecutionProfileSettings() {
  const { t } = useTranslation();
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const selectedProject = useProjectById(useProjectStore((s) => s.selectedProjectId));
  const [profiles, setProfiles] = useState<AgentExecutionProfileResponse[]>([]);
  const [bindingProfileId, setBindingProfileId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [bindingSaving, setBindingSaving] = useState(false);

  const load = useCallback(async () => {
    await whilePending(setLoading, async () => {
      const profiles = await fetchProfiles(t);
      if (!profiles) return;

      setProfiles(profiles);

      if (selectedProjectId) {
        const bindingResult = await api.getProjectAgentProfileBinding(selectedProjectId);
        if (bindingResult.isOk()) setBindingProfileId(bindingResult.value.profile?.id ?? null);
        else {
          toast.error(t('agentProfiles.bindingLoadError', 'Failed to load project profile'), {
            description: bindingResult.error.message,
          });
          setBindingProfileId(null);
        }
      } else setBindingProfileId(null);
    });
  }, [selectedProjectId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateBinding = useCallback(
    async (value: string) => {
      if (!selectedProjectId) return;
      const nextProfileId = value === NO_PROFILE_VALUE ? null : value;
      setBindingProfileId(nextProfileId);
      await whilePending(setBindingSaving, async () => {
        const result = await setProjectAgentProfile(selectedProjectId, nextProfileId);
        if (result.isErr()) {
          toast.error(t('agentProfiles.bindingSaveError', 'Failed to save project profile'), {
            description: result.error.message,
          });
          await load();
          return;
        }

        setBindingProfileId(result.value.profile?.id ?? null);
        toast.success(t('agentProfiles.bindingSaved', 'Project profile saved'));
      });
    },
    [load, selectedProjectId, t],
  );

  if (loading) {
    return <LoadingState padding="md" fill={false} label={t('common.loading', 'Loading…')} />;
  }

  return (
    <ProjectProfileBinding
      projectName={selectedProject?.name ?? selectedProjectId ?? ''}
      profiles={profiles}
      bindingProfileId={bindingProfileId}
      bindingSaving={bindingSaving}
      onBindingChange={updateBinding}
    />
  );
}

function ProjectProfileBinding({
  projectName,
  profiles,
  bindingProfileId,
  bindingSaving,
  onBindingChange,
}: {
  projectName: string;
  profiles: AgentExecutionProfileResponse[];
  bindingProfileId: string | null;
  bindingSaving: boolean;
  onBindingChange: (value: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">
          {t('agentProfiles.projectProfile', 'Project profile')}
        </h3>
        <p className="text-muted-foreground text-xs">{projectName}</p>
      </div>
      <div className="border-border/50 rounded-lg border p-4">
        <Select
          value={bindingProfileId ?? NO_PROFILE_VALUE}
          onValueChange={onBindingChange}
          disabled={bindingSaving}
        >
          <SelectTrigger className="w-full max-w-md" data-testid="agent-profile-project-select">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_PROFILE_VALUE}>
              {t('agentProfiles.noProjectProfile', 'Default Claude profile')}
            </SelectItem>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {profile.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </section>
  );
}

function CreateProfileForm({
  draft,
  creating,
  onDraftChange,
  onSubmit,
  loginShell,
}: LoginShellProps & {
  draft: ProfileDraft;
  creating: boolean;
  onDraftChange: (field: keyof ProfileDraft, value: string) => void;
  onSubmit: (event: FormEvent) => void;
}) {
  const { t } = useTranslation();

  return (
    <form
      onSubmit={onSubmit}
      className="border-border/50 grid gap-3 rounded-lg border p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto]"
    >
      <LabeledInput
        id="agent-profile-new-name"
        label={t('agentProfiles.name', 'Name')}
        value={draft.name}
        onChange={(value) => onDraftChange('name', value)}
        placeholder={t('agentProfiles.namePlaceholder', 'Work Claude')}
        data-testid="agent-profile-create-name"
      />
      <LabeledInput
        id="agent-profile-new-config-dir"
        label={t('agentProfiles.configDir', 'CLAUDE_CONFIG_DIR')}
        value={draft.configDir}
        onChange={(value) => onDraftChange('configDir', value)}
        placeholder="~/.claude-work"
        mono
        data-testid="agent-profile-create-config-dir"
      />
      <div className="flex items-end">
        <Button
          type="submit"
          size="sm"
          className="w-full sm:w-auto"
          disabled={creating}
          data-testid="agent-profile-create"
        >
          <Plus className="icon-sm mr-1.5" />
          {t('common.create', 'Create')}
        </Button>
      </div>
      <ClaudeAuthCommand
        configDir={draft.configDir}
        loginShell={loginShell}
        className="sm:col-span-3"
      />
    </form>
  );
}

function LabeledInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  mono = false,
  'data-testid': testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
  'data-testid'?: string;
}) {
  return (
    <label htmlFor={id} className="grid gap-1.5">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        mono={mono}
        className="h-8"
        data-testid={testId}
      />
    </label>
  );
}

function ProfileEditor({
  profile,
  draft,
  saving,
  loginShell,
  onRunInTerminal,
  onDraftChange,
  onSave,
  onDelete,
}: LoginShellProps & {
  profile: AgentExecutionProfileResponse;
  draft: ProfileDraft;
  saving: boolean;
  onRunInTerminal: ((configDir: string) => void) | null;
  onDraftChange: (id: string, field: keyof ProfileDraft, value: string) => void;
  onSave: (profile: AgentExecutionProfileResponse) => void;
  onDelete: (profile: AgentExecutionProfileResponse) => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className="border-border/50 grid gap-3 rounded-lg border p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto]"
      data-testid={`agent-profile-${profile.id}`}
    >
      <LabeledInput
        id={`agent-profile-${profile.id}-name`}
        label={t('agentProfiles.name', 'Name')}
        value={draft.name}
        onChange={(value) => onDraftChange(profile.id, 'name', value)}
        data-testid={`agent-profile-${profile.id}-name`}
      />
      <LabeledInput
        id={`agent-profile-${profile.id}-config-dir`}
        label={t('agentProfiles.configDir', 'CLAUDE_CONFIG_DIR')}
        value={draft.configDir}
        onChange={(value) => onDraftChange(profile.id, 'configDir', value)}
        mono
        data-testid={`agent-profile-${profile.id}-config-dir`}
      />
      <div className="flex items-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onSave(profile)}
          disabled={saving}
          data-testid={`agent-profile-${profile.id}-save`}
        >
          <Save className="icon-sm mr-1.5" />
          {t('common.save', 'Save')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => onDelete(profile)}
          disabled={saving}
          aria-label={t('common.delete', 'Delete')}
          data-testid={`agent-profile-${profile.id}-delete`}
        >
          <Trash2 className="icon-sm" />
        </Button>
      </div>
      <ClaudeAuthCommand
        configDir={draft.configDir}
        loginShell={loginShell}
        onRunInTerminal={onRunInTerminal}
        className="sm:col-span-3"
      />
    </div>
  );
}

interface LoginShellProps {
  loginShell: LoginShellKind;
}

const LOGIN_SHELL_LABELS: Record<LoginShellKind, [key: string, fallback: string]> = {
  posix: ['agentProfiles.shellPosix', 'Linux / macOS'],
  powershell: ['agentProfiles.shellPowershell', 'Windows (PowerShell)'],
  cmd: ['agentProfiles.shellCmd', 'Windows (CMD)'],
};

function isLoginShellKind(value: unknown): value is LoginShellKind {
  return LOGIN_SHELL_KINDS.some((shell) => shell === value);
}

/** The OS whose login command syntax every profile shows, picked once for the section. */
function LoginShellPicker({
  loginShell,
  onLoginShellChange,
}: LoginShellProps & { onLoginShellChange: (shell: LoginShellKind) => void }) {
  const { t } = useTranslation();
  return (
    <ToggleGroup
      size="xs"
      segmented
      className="w-fit"
      value={[loginShell]}
      onValueChange={([shell]) => {
        // Clicking the pressed item would clear it; one shell stays selected.
        if (isLoginShellKind(shell)) onLoginShellChange(shell);
      }}
      aria-label={t('agentProfiles.loginShell', 'Login command for')}
      data-testid="agent-profile-login-shell"
    >
      {LOGIN_SHELL_KINDS.map((shell) => (
        <ToggleGroupItem
          key={shell}
          value={shell}
          data-testid={`agent-profile-login-shell-${shell}`}
        >
          {t(...LOGIN_SHELL_LABELS[shell])}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function ClaudeAuthCommand({
  configDir,
  loginShell,
  onRunInTerminal,
  className,
}: LoginShellProps & {
  configDir: string;
  /** Opens the login in a funny terminal; absent for an unsaved profile. */
  onRunInTerminal?: ((configDir: string) => void) | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopyToClipboard();
  const command = buildClaudeLoginCommand(configDir, loginShell);
  const hasConfigDir = configDir.trim().length > 0;

  return (
    <div className={cn('grid gap-1.5', className)}>
      <span className="text-muted-foreground text-xs font-medium">
        {t('agentProfiles.authCommand', 'Subscription login command')}
      </span>
      <div className="flex min-w-0 items-center gap-2">
        <WithTooltip label={<TooltipCode code={command} language="bash" />}>
          <code
            className="bg-muted text-foreground min-w-0 flex-1 truncate rounded px-3 py-2 font-mono text-xs"
            data-testid="agent-profile-auth-command"
          >
            {command}
          </code>
        </WithTooltip>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          onClick={() => copy(command)}
          disabled={!hasConfigDir}
          aria-label={t('agentProfiles.copyAuthCommand', 'Copy subscription login command')}
          data-testid="agent-profile-copy-auth-command"
        >
          {copied ? (
            <Check className="icon-sm copy-feedback-icon text-status-success" />
          ) : (
            <Copy className="icon-sm copy-feedback-icon" />
          )}
        </Button>
        {onRunInTerminal && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onRunInTerminal(configDir)}
            disabled={!hasConfigDir}
            data-testid="agent-profile-run-auth-command"
          >
            <SquareTerminal className="icon-sm mr-1.5" />
            {t('agentProfiles.runInTerminal', 'Run in terminal')}
          </Button>
        )}
      </div>
    </div>
  );
}
