import { AlertTriangle, Package, Puzzle, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
/**
 * ExtensionsSettings — manage installed client extensions (visualizer plugins).
 *
 * Extensions are global to the server and live at `~/.funny/extensions`. v1
 * install copies a local pre-built package directory on the server host; remove
 * deletes it. Newly installed visualizers register live; removed ones fully
 * unload on the next page reload. Install/remove are admin-only (they mutate
 * server-global, every-user state) — non-admins see a read-only list.
 */
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { api } from '@/lib/api';
import type { InstalledExtension } from '@/lib/api/extensions';
import { createClientLogger } from '@/lib/client-logger';
import { loadInstalledVisualizers } from '@/lib/visualizer-loader';
import { useAuthStore } from '@/stores/auth-store';

const log = createClientLogger('extensions-settings');

export function ExtensionsSettings() {
  const isAdmin = useAuthStore((s) => s.user?.role === 'admin');
  const [extensions, setExtensions] = useState<InstalledExtension[]>([]);
  const [loading, setLoading] = useState(true);
  const [installPath, setInstallPath] = useState('');
  const [installing, setInstalling] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const result = await Promise.resolve(api.listInstalledExtensions()).finally(() =>
      setLoading(false),
    );
    if (result.isOk()) setExtensions(result.value);
    else {
      log.error('failed to list extensions', { error: result.error.message });
      toast.error('Failed to load extensions', { description: result.error.message });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await api.listInstalledExtensions();
      if (cancelled) return;
      if (result.isOk()) setExtensions(result.value);
      else {
        log.error('failed to list extensions', { error: result.error.message });
        toast.error('Failed to load extensions', { description: result.error.message });
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInstall = useCallback(async () => {
    const path = installPath.trim();
    if (!path) return;
    setInstalling(true);
    const result = await api.installExtension(path);
    if (result.isOk()) {
      toast.success(`Installed ${result.value.extension.id}`);
      setInstallPath('');
      await refresh();
      await loadInstalledVisualizers(); // register the new visualizer live (idempotent)
    } else {
      toast.error('Install failed', { description: result.error.message });
    }
    setInstalling(false);
  }, [installPath, refresh]);

  const handleRemove = useCallback(
    async (ext: InstalledExtension) => {
      setRemoving(ext.name);
      const result = await api.removeExtension(ext.name);
      if (result.isOk()) {
        toast.success(`Removed ${ext.id}`, { description: 'Reload the page to fully unload it.' });
        await refresh();
      } else {
        toast.error('Remove failed', { description: result.error.message });
      }
      setRemoving(null);
    },
    [refresh],
  );

  return (
    <>
      <div className="mb-2 flex items-center justify-end">
        <TooltipIconButton
          tooltip="Refresh"
          onClick={() => void refresh()}
          data-testid="extensions-refresh"
        >
          <Spinner icon={RefreshCw} size="base" spinning={loading} />
        </TooltipIconButton>
      </div>

      <p className="text-muted-foreground px-1 pb-3 text-sm">
        Visualizer plugins extend how funny renders fenced code blocks and file previews. They run
        with full access to your session — install only extensions you trust.
      </p>

      <div className="settings-card border-status-warning/30 bg-status-warning/5 mb-4 flex items-start gap-2 p-3">
        <AlertTriangle className="icon-base text-status-warning mt-0.5 shrink-0" />
        <span className="text-muted-foreground text-sm">
          Installing an extension runs its code inside your authenticated session, like installing
          an npm package. There is no sandbox.
        </span>
      </div>

      {/* Install by local path (admin only) */}
      {isAdmin && (
        <div className="settings-card mb-4 p-4">
          <label
            htmlFor="extensions-install-path"
            className="text-muted-foreground mb-1 block text-xs font-medium"
          >
            Install from a local package directory (on the server)
          </label>
          <div className="flex gap-2">
            <Input
              id="extensions-install-path"
              value={installPath}
              onChange={(e) => setInstallPath(e.target.value)}
              placeholder="/path/to/funny-visualizer-xyz"
              spellCheck={false}
              data-testid="extensions-install-path"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter' && !installing) void handleInstall();
              }}
            />
            <Button
              onClick={() => void handleInstall()}
              disabled={installing || !installPath.trim()}
              data-testid="extensions-install-submit"
            >
              <Package className="icon-base mr-1" />
              {installing ? 'Installing…' : 'Install'}
            </Button>
          </div>
          <p className="text-muted-foreground mt-1 text-xs">
            The directory must contain a <code>package.json</code> with a <code>funny.client</code>{' '}
            entry pointing at the built ESM bundle.
          </p>
        </div>
      )}

      {/* Installed list */}
      {extensions.length === 0 ? (
        loading ? (
          <LoadingState padding="md" fill={false} surface="card" label="Loading…" />
        ) : (
          <EmptyState
            padding="md"
            fill={false}
            surface="card"
            icon={Puzzle}
            title="No extensions installed."
          />
        )
      ) : (
        <div className="flex flex-col gap-2">
          {extensions.map((ext) => (
            <div
              key={ext.name}
              className="settings-card flex items-center gap-3 px-3 py-2.5"
              data-testid={`extension-item-${ext.name}`}
            >
              <Puzzle className="icon-base text-muted-foreground shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium">{ext.id}</span>
                  <span className="text-muted-foreground text-xs">v{ext.version}</span>
                </div>
                {ext.description && (
                  <p className="text-muted-foreground truncate text-xs">{ext.description}</p>
                )}
              </div>
              {isAdmin && (
                <TooltipIconButton
                  tooltip="Remove"
                  onClick={() => void handleRemove(ext)}
                  disabled={removing === ext.name}
                  data-testid={`extension-remove-${ext.name}`}
                >
                  <Trash2 className="icon-base" />
                </TooltipIconButton>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
