import { isAccountProvider } from '@funny/shared/provider-account';
import { ACP_MANIFESTS, GATEABLE_ACP_PROVIDER_IDS } from '@funny/shared/provider-manifests';
import { AlertTriangle, Cpu, Package, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
/**
 * ProvidersSettings — manage runner-installed (external) ACP providers
 * (provider-install-ui). Providers are runner-owned: install copies a manifest
 * into the user's runner `<DATA_DIR>/extensions` and registers it live; remove
 * de-registers it. The spawn command is disclosed on install. Per-user-runner —
 * each user manages their own runner's providers.
 */
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useRunnerProviders } from '@/data/runner/hooks';
import { refreshRunnerProviders, setActiveBuiltins } from '@/data/runner/queries';
import { systemApi, type AdvertisedProvider } from '@/lib/api/system';
import { createClientLogger } from '@/lib/client-logger';
import { whilePending } from '@/lib/while-pending';

import { ProviderAccounts } from './ProviderAccounts';

const log = createClientLogger('providers-settings');

/** The gateable built-in ACP providers, with their display labels. */
// Grok's switch is on its account row above.
const BUILTIN_ACP = GATEABLE_ACP_PROVIDER_IDS.filter((id) => !isAccountProvider(id)).map((id) => ({
  id,
  label: ACP_MANIFESTS[id].label,
}));

/** Heuristic: a git URL vs a local path on the runner. */
function isGitSource(s: string): boolean {
  return /:\/\//.test(s) || /^git@/.test(s) || /^(github|gh):/i.test(s);
}

export function ProvidersSettings() {
  const [providers, setProviders] = useState<AdvertisedProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState('');
  const [installing, setInstalling] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [togglingBuiltin, setTogglingBuiltin] = useState<string | null>(null);
  // Loads the picker's provider data on mount; the toggles read its activeBuiltins.
  const { activeBuiltins } = useRunnerProviders();

  const refresh = useCallback(async () => {
    await whilePending(setLoading, async () => {
      const result = await systemApi.getProviders();
      if (result.isOk()) setProviders(result.value.providers);
      else {
        log.error('failed to list providers', { error: result.error.message });
        toast.error('Failed to load providers', { description: result.error.message });
      }
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleInstall = useCallback(async () => {
    const src = source.trim();
    if (!src) return;
    setInstalling(true);
    const body = isGitSource(src) ? { git: src } : { path: src };
    const result = await systemApi.installProvider(body);
    if (result.isOk()) {
      const p = result.value.provider;
      toast.success(`Installed ${p.id}`, {
        description: `Launches "${[p.spawn.command, ...p.spawn.args].join(' ')}" on your runner.`,
      });
      setSource('');
      await refresh();
      await refreshRunnerProviders(); // so the new provider shows in the model picker
    } else {
      toast.error('Install failed', { description: result.error.message });
    }
    setInstalling(false);
  }, [source, refresh]);

  // A built-in is active when the runner advertises no set (null = unknown, all
  // active — no regression) or when it's in the advertised active set.
  const isBuiltinActive = useCallback(
    (id: string) => activeBuiltins === null || activeBuiltins.includes(id),
    [activeBuiltins],
  );

  const handleToggleBuiltin = useCallback(async (id: string, enable: boolean) => {
    setTogglingBuiltin(id);
    const result = await systemApi.setBuiltinEnabled(id, enable);
    if (result.isOk()) {
      // Optimistic: reflect in the picker now; the server cache catches up on
      // the next runner heartbeat.
      setActiveBuiltins(result.value.active);
      toast.success(`${enable ? 'Enabled' : 'Disabled'} ${id}`, {
        description: 'Saved — your selection is restored when the runner restarts.',
      });
    } else {
      toast.error(`${enable ? 'Enable' : 'Disable'} failed`, {
        description: result.error.message,
      });
    }
    setTogglingBuiltin(null);
  }, []);

  const handleRemove = useCallback(
    async (id: string) => {
      setRemoving(id);
      const result = await systemApi.removeProvider(id);
      if (result.isOk()) {
        toast.success(`Removed ${id}`);
        await refresh();
        await refreshRunnerProviders();
      } else {
        toast.error('Remove failed', { description: result.error.message });
      }
      setRemoving(null);
    },
    [refresh],
  );

  return (
    <>
      <ProviderAccounts />

      <p className="text-muted-foreground px-1 pb-3 text-sm">
        Install ACP agent providers onto your runner. A provider is a declarative manifest pointing
        at an agent CLI already installed on the runner — installing one lets funny launch that
        binary.
      </p>

      <div className="settings-card border-status-warning/30 bg-status-warning/5 mb-4 flex items-start gap-2 p-3">
        <AlertTriangle className="icon-base text-status-warning mt-0.5 shrink-0" />
        <span className="text-muted-foreground text-sm">
          Installing a provider lets funny spawn the binary it declares on your runner. Install only
          providers you trust.
        </span>
      </div>

      <div className="settings-card mb-4 p-4">
        <label
          htmlFor="providers-install-source"
          className="text-muted-foreground mb-1 block text-xs font-medium"
        >
          Install from a git repo or a local path on the runner
        </label>
        <div className="flex gap-2">
          <Input
            id="providers-install-source"
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="github:user/funny-myagent  ·  or  /path/to/funny-myagent"
            spellCheck={false}
            data-testid="providers-install-source"
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && !installing) void handleInstall();
            }}
          />
          <Button
            onClick={() => void handleInstall()}
            disabled={installing || !source.trim()}
            data-testid="providers-install-submit"
          >
            <Package className="icon-base mr-1" />
            {installing ? 'Installing…' : 'Install'}
          </Button>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          The package must contain a <code>package.json</code> with a <code>funny.provider</code>{' '}
          entry pointing at a <code>funny.provider.json</code> manifest.
        </p>
      </div>

      <div className="mt-2 mb-1 flex items-center justify-between px-1">
        <h4 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
          Built-in providers
        </h4>
        <TooltipIconButton
          tooltip="Refresh"
          onClick={() => void refresh()}
          data-testid="providers-refresh"
        >
          <Spinner icon={RefreshCw} size="base" spinning={loading} />
        </TooltipIconButton>
      </div>
      <p className="text-muted-foreground px-1 pb-2 text-sm">
        Enable or disable bundled ACP providers in the model picker. Your selection is saved and
        restored when the runner restarts. Set <code>FUNNY_PROVIDERS</code> on the runner to change
        the built-in default.
      </p>
      <div className="settings-card divide-border mb-4 space-y-0 divide-y">
        {BUILTIN_ACP.map(({ id, label }) => {
          const active = isBuiltinActive(id);
          return (
            <div
              key={id}
              className="flex items-center gap-3 px-4 py-3.5"
              data-testid={`builtin-provider-${id}`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium">{label}</span>
                  <span className="text-muted-foreground text-xs">{id}</span>
                </div>
              </div>
              <Switch
                checked={active}
                onCheckedChange={(next) => void handleToggleBuiltin(id, next)}
                disabled={togglingBuiltin === id}
                aria-label={`${active ? 'Disable' : 'Enable'} ${label}`}
                data-testid={`builtin-toggle-${id}`}
              />
            </div>
          );
        })}
      </div>

      <div className="mt-2 mb-1 px-1">
        <h4 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
          Installed providers
        </h4>
      </div>
      {providers.length === 0 ? (
        loading ? (
          <LoadingState padding="md" fill={false} surface="card" label="Loading…" />
        ) : (
          <EmptyState
            padding="md"
            fill={false}
            surface="card"
            icon={Cpu}
            title="No external providers installed."
          />
        )
      ) : (
        <div className="flex flex-col gap-2">
          {providers.map((p) => (
            <div
              key={p.id}
              className="settings-card flex items-center gap-3 px-3 py-2.5"
              data-testid={`provider-item-${p.id}`}
            >
              <Cpu className="icon-base text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium">{p.label}</span>
                  <span className="text-muted-foreground text-xs">{p.id}</span>
                </div>
                <p className="text-muted-foreground truncate text-xs">
                  {p.models.kind} catalog · default {p.models.defaultModel} · auth {p.auth.mode}
                </p>
              </div>
              <TooltipIconButton
                tooltip="Remove"
                onClick={() => void handleRemove(p.id)}
                disabled={removing === p.id}
                data-testid={`provider-remove-${p.id}`}
              >
                <Trash2 className="icon-base" />
              </TooltipIconButton>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
