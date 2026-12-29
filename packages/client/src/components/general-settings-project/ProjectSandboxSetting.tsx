/**
 * The project's sandbox for the current user (change project-runtime-settings):
 * which of their provider connections new threads use, which kind of machine
 * (openspec sandbox-variants) and at what size. Whether
 * new threads start in it is the Sandbox option of the default thread mode
 * (`ProjectThreadModeSetting`). Whether the member's issue factory runs in it is
 * its own switch, apart from that mode. Every member configures their own
 * connection.
 */
import type { SandboxVariant } from '@funny/shared/sandbox-variant';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { GithubConnectNotice } from '@/components/github-connect/GithubConnectNotice';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useCanSteerProject } from '@/data/projects/hooks';
import { clearProjectSandbox, saveProjectSandbox } from '@/data/runner/actions';
import { useProjectSandbox, useSandboxConnections, useSandboxProviders } from '@/data/runner/hooks';
import type { ProjectSandboxSettings } from '@/lib/api/infra';
import { buildPath } from '@/lib/url';

import { ProjectSettingRow } from './setting-primitives';

const NO_SANDBOX = '__none__';

/** The select value: the attached connection, or "none" (also for a row that kept only its runtime). */
function connectionValue(settings: { connectionId: string } | null): string {
  return settings?.connectionId || NO_SANDBOX;
}

/** What the attached connection's provider offers. */
function capabilitiesFor(
  connectionId: string | undefined,
  connections: ReturnType<typeof useSandboxConnections>['connections'],
  providers: ReturnType<typeof useSandboxProviders>,
) {
  const connection = connections.find((c) => c.id === connectionId);
  return providers.find((p) => p.id === connection?.provider)?.capabilities;
}

type Capabilities = NonNullable<ReturnType<typeof capabilitiesFor>>;

/** The sizes with the memory a variant needs. */
function sizesFor(capabilities: Capabilities | undefined, variant: SandboxVariant | undefined) {
  const minMemoryGb = capabilities?.variants.find((v) => v.id === variant)?.minMemoryGb ?? 0;
  return capabilities?.sizes.filter((s) => s.memoryGb >= minMemoryGb) ?? [];
}

interface VariantRowProps {
  projectId: string;
  settings: ProjectSandboxSettings;
  capabilities: Capabilities;
}

/** The kind of machine; shown only when the provider has more than one. */
function SandboxVariantRow({ projectId, settings, capabilities }: VariantRowProps) {
  const { t } = useTranslation();
  const labels: Record<SandboxVariant, string> = {
    base: t('settings.projectSandboxVariantBase', 'Standard'),
    desktop: t('settings.projectSandboxVariantDesktop', 'Desktop'),
    android: t('settings.projectSandboxVariantAndroid', 'Android'),
    windows: t('settings.projectSandboxVariantWindows', 'Windows Server 2025'),
  };

  const onVariantChange = (value: string) => {
    const variant = capabilities.variants.find((v) => v.id === value)?.id;
    if (!variant) return;
    // Keep the size when the new kind can run on it, else start from the default one.
    const keepsSize = sizesFor(capabilities, variant).some((s) => s.id === settings.sizeId);
    const defaultSize = capabilities.sizes.find((s) => s.default)?.id;
    void saveProjectSandbox(projectId, {
      mode: settings.mode,
      connectionId: settings.connectionId,
      variant,
      sizeId: keepsSize ? settings.sizeId : defaultSize,
    });
  };

  return (
    <ProjectSettingRow
      settingId="project-general.sandbox-variant"
      title={t('settings.projectSandboxVariant', 'Sandbox type')}
      description={t(
        'settings.projectSandboxVariantDesc',
        'Desktop adds a virtual screen where the agent can open programs and use them. Android adds an Android device the agent can install apps on and take screenshots of (x86_64 apps, no Google Play). Windows runs Windows Server 2025 with its desktop; the issue factory cannot use it',
      )}
    >
      <Select value={settings.variant} onValueChange={onVariantChange}>
        <SelectTrigger className="w-[220px]" data-testid="settings-project-sandbox-variant">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {capabilities.variants.map((v) => (
            <SelectItem
              key={v.id}
              value={v.id}
              data-testid={`settings-project-sandbox-variant-${v.id}`}
            >
              {labels[v.id]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ProjectSettingRow>
  );
}

function SandboxSizeRow({
  projectId,
  settings,
  capabilities,
}: Omit<VariantRowProps, 'capabilities'> & Partial<Pick<VariantRowProps, 'capabilities'>>) {
  const { t } = useTranslation();
  return (
    <ProjectSettingRow
      settingId="project-general.sandbox-size"
      title={t('settings.projectSandboxSize', 'Sandbox size')}
      description={t('settings.projectSandboxSizeDesc', 'Machine size for new sandboxes')}
    >
      <Select
        value={settings.sizeId}
        onValueChange={(sizeId) =>
          void saveProjectSandbox(projectId, {
            mode: settings.mode,
            connectionId: settings.connectionId,
            sizeId,
          })
        }
      >
        <SelectTrigger className="w-[220px]" data-testid="settings-project-sandbox-size">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {sizesFor(capabilities, settings.variant).map((s) => (
            <SelectItem
              key={s.id}
              value={s.id}
              data-testid={`settings-project-sandbox-size-${s.id}`}
            >
              {`${s.id} · ${s.vcpu} vCPU · ${s.memoryGb} GB`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ProjectSettingRow>
  );
}

/** A project's sandbox works on its repository: offer to connect GitHub while that lacks. */
function SandboxGithubNotice({
  projectId,
  settings,
}: {
  projectId: string;
  settings: ProjectSandboxSettings | null;
}) {
  if (!settings?.connectionId) return null;
  return (
    <GithubConnectNotice
      projectId={projectId}
      returnTo={buildPath(`/projects/${projectId}/settings/sandbox`)}
      className="mx-4 my-3"
    />
  );
}

function ProjectSandboxSettingRows({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { connections, loading } = useSandboxConnections();
  const providers = useSandboxProviders();
  const { sandbox } = useProjectSandbox(projectId);
  const settings = sandbox?.settings ?? null;

  if (!loading && connections.length === 0) {
    return (
      <ProjectSettingRow
        settingId="project-general.sandbox"
        title={t('settings.projectSandbox', 'Sandbox')}
        description={t(
          'settings.projectSandboxNoConnections',
          'Add a sandbox provider connection to run this project’s threads in a sandbox.',
        )}
      >
        <Button
          variant="outline"
          size="sm"
          data-testid="settings-project-sandbox-add-connection"
          onClick={() => navigate(buildPath('/preferences/sandboxes'))}
        >
          {t('settings.projectSandboxAddConnection', 'Add a connection')}
        </Button>
      </ProjectSettingRow>
    );
  }

  const capabilities = capabilitiesFor(settings?.connectionId, connections, providers);
  // Two connections can share a name: the provider tells them apart.
  const providerName = (id: string) => providers.find((p) => p.id === id)?.displayName ?? id;

  const onConnectionChange = (value: string) => {
    if (value === NO_SANDBOX) {
      void clearProjectSandbox(projectId);
      return;
    }
    // A new connection may be another provider: start from its default size.
    // Picking a connection does not change the runtime mode on its own.
    void saveProjectSandbox(projectId, {
      mode: settings?.mode ?? 'local',
      connectionId: value,
    });
  };

  return (
    <>
      <ProjectSettingRow
        settingId="project-general.sandbox"
        title={t('settings.projectSandbox', 'Sandbox')}
        description={t(
          'settings.projectSandboxDesc',
          'Provider connection your new threads in this project can run in',
        )}
      >
        <Select value={connectionValue(settings)} onValueChange={onConnectionChange}>
          <SelectTrigger className="w-[220px]" data-testid="settings-project-sandbox-connection">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_SANDBOX} data-testid="settings-project-sandbox-connection-none">
              {t('settings.projectSandboxNone', 'None')}
            </SelectItem>
            {connections.map((c) => (
              <SelectItem
                key={c.id}
                value={c.id}
                data-testid={`settings-project-sandbox-connection-${c.id}`}
              >
                <span>{c.label}</span>
                <span className="text-muted-foreground">{` · ${providerName(c.provider)}`}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ProjectSettingRow>
      <SandboxGithubNotice projectId={projectId} settings={settings} />
      {settings?.connectionId && capabilities && capabilities.variants.length > 1 && (
        <SandboxVariantRow projectId={projectId} settings={settings} capabilities={capabilities} />
      )}
      {settings?.connectionId && (
        <SandboxSizeRow projectId={projectId} settings={settings} capabilities={capabilities} />
      )}
      {settings?.connectionId && (
        <ProjectSettingRow
          settingId="project-general.factory-sandbox"
          title={t('settings.projectFactorySandbox', 'Factory in sandbox')}
          description={t(
            'settings.projectFactorySandboxDesc',
            'Your issue factory runs its threads in this sandbox. Off, it runs them in worktrees. Your own new threads follow the default thread mode.',
          )}
        >
          <Switch
            checked={settings.factorySandbox}
            onCheckedChange={(factorySandbox) =>
              void saveProjectSandbox(projectId, {
                mode: settings.mode,
                connectionId: settings.connectionId,
                sizeId: settings.sizeId || undefined,
                factorySandbox,
              })
            }
            data-testid="settings-project-factory-sandbox"
          />
        </ProjectSettingRow>
      )}
      {settings?.connectionId && (
        <ProjectSettingRow
          settingId="project-general.sandbox-public-backup"
          title={t('settings.projectSandboxPublicBackup', 'Copy work to a public repository')}
          description={t(
            'settings.projectSandboxPublicBackupDesc',
            'A sandbox keeps a copy of its work in the project’s repository, so losing the machine does not lose it. On a public repository anyone can read that copy, uncommitted files included, so it is off unless you turn it on. Applies to new sandboxes.',
          )}
        >
          <Switch
            checked={settings.publicBackup}
            onCheckedChange={(publicBackup) =>
              void saveProjectSandbox(projectId, {
                mode: settings.mode,
                connectionId: settings.connectionId,
                sizeId: settings.sizeId || undefined,
                publicBackup,
              })
            }
            data-testid="settings-project-sandbox-public-backup"
          />
        </ProjectSettingRow>
      )}
    </>
  );
}

/** Hidden from a viewer: the setting is per-user and only matters to whoever may start threads. */
export function ProjectSandboxSetting({ projectId }: { projectId: string }) {
  const canSteer = useCanSteerProject(projectId);
  return canSteer ? <ProjectSandboxSettingRows projectId={projectId} /> : null;
}
