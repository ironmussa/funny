/**
 * SandboxesSettings — the user's sandbox provider connections (change
 * thread-sandboxes). With a connection, a new thread can run in its own
 * sandbox: the compose box offers "Sandbox · <label>" as a runtime.
 *
 * The credential is sent once, validated by the server against the provider
 * and stored encrypted; it is never returned.
 */
import { MAX_CONNECTION_MACHINES } from '@funny/shared/contracts/sandboxes';
import { Boxes, Check, Pencil, Trash2 } from 'lucide-react';
import { type ComponentProps, useEffect, useState } from 'react';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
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
import { WithTooltip } from '@/components/ui/tooltip';
import { useSandboxConnections } from '@/data/runner/hooks';
import { refreshSandboxConnections } from '@/data/runner/queries';
import { api } from '@/lib/api';
import type { InfraConnection, SandboxProviderInfo } from '@/lib/api/infra';

import { ActiveSandboxes } from './ActiveSandboxes';
import { SettingAnchor } from './SettingRow';

function canSubmitConnection(form: {
  provider: string;
  label: string;
  credential: string;
  saving: boolean;
}): boolean {
  return !!form.provider && !!form.label.trim() && !!form.credential.trim() && !form.saving;
}

/** Form state + submit for a new provider connection. */
function useAddConnectionForm(providers: SandboxProviderInfo[], onAdded: () => void) {
  // Providers load asynchronously: until one is chosen, the first one is the default.
  const [chosenProvider, setProvider] = useState('');
  const provider = chosenProvider || (providers[0]?.id ?? '');
  const [label, setLabel] = useState('');
  const [credential, setCredential] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    setSaving(true);
    const result = await api.addInfraConnection({
      provider,
      label: label.trim(),
      credential: credential.trim(),
    });
    setSaving(false);
    if (result.isErr()) {
      toast.error(result.error.message || 'Could not add the connection');
      return;
    }
    toast.success(`Connected to ${result.value.label}`);
    setLabel('');
    setCredential('');
    onAdded();
  };

  return {
    provider,
    setProvider,
    label,
    setLabel,
    credential,
    setCredential,
    saving,
    canSubmit: canSubmitConnection({ provider, label, credential, saving }),
    handleAdd,
  };
}

function AddConnectionForm({
  providers,
  onAdded,
}: {
  providers: SandboxProviderInfo[];
  onAdded: () => void;
}) {
  const {
    provider,
    setProvider,
    label,
    setLabel,
    credential,
    setCredential,
    saving,
    canSubmit,
    handleAdd,
  } = useAddConnectionForm(providers, onAdded);

  return (
    <div className="settings-card space-y-3 p-4">
      <div>
        <p className="text-sm font-medium">Add a sandbox provider</p>
        <p className="text-muted-foreground mt-0.5 text-sm">
          Each thread you start in a sandbox gets its own machine, created with this account. The
          key is checked with the provider and stored encrypted.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Select value={provider} onValueChange={setProvider}>
          <SelectTrigger size="xs" data-testid="sandbox-connection-provider">
            <SelectValue placeholder="Provider" />
          </SelectTrigger>
          <SelectContent>
            {providers.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.displayName}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          size="xs"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Name, e.g. Personal Boat"
          data-testid="sandbox-connection-label"
        />
        <Input
          mono
          size="xs"
          type="password"
          autoComplete="off"
          value={credential}
          onChange={(e) => setCredential(e.target.value)}
          placeholder="API key"
          data-testid="sandbox-connection-credential"
        />
        <Button
          size="xs"
          className="self-start"
          disabled={!canSubmit}
          onClick={handleAdd}
          data-testid="sandbox-connection-add"
        >
          {saving ? 'Checking…' : 'Add connection'}
        </Button>
      </div>
    </div>
  );
}

/** Handlers of an input edited in place: Enter or blur saves the draft, Escape drops it. */
const editInPlace = (
  setDraft: (draft: string | null) => void,
  save: () => Promise<void>,
): Pick<ComponentProps<typeof Input>, 'onChange' | 'onBlur' | 'onKeyDown'> => ({
  onChange: (e) => setDraft(e.target.value),
  onBlur: () => void save(),
  onKeyDown: (e) => {
    if (e.key === 'Enter') void save();
    if (e.key === 'Escape') setDraft(null);
  },
});

/** The connection's name, editable in place. */
function ConnectionName({
  connection,
  onRenamed,
}: {
  connection: InfraConnection;
  onRenamed: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  const save = async () => {
    const label = draft?.trim();
    setDraft(null);
    if (!label || label === connection.label) return;
    const result = await api.updateInfraConnection(connection.id, { label });
    if (result.isErr()) {
      toast.error(result.error.message || 'Could not rename the connection');
      return;
    }
    onRenamed();
  };

  if (draft !== null) {
    return (
      <Input
        autoFocus
        value={draft}
        maxLength={120}
        aria-label="Connection name"
        className="h-6 max-w-[240px]"
        {...editInPlace(setDraft, save)}
        data-testid={`sandbox-connection-name-${connection.id}`}
      />
    );
  }
  return (
    <>
      <span className="truncate text-sm font-medium">{connection.label}</span>
      <Button
        size="icon-xs"
        variant="muted"
        aria-label="Rename"
        onClick={() => setDraft(connection.label)}
        data-testid={`sandbox-connection-rename-${connection.id}`}
      >
        <Pencil className="icon-xs" />
      </Button>
    </>
  );
}

/** How many machines the connection may run at once; empty: as many as the provider accepts. */
function MaxMachines({
  connection,
  onChanged,
}: {
  connection: InfraConnection;
  onChanged: () => void;
}) {
  const stored = connection.maxMachines === null ? '' : String(connection.maxMachines);
  const [draft, setDraft] = useState<string | null>(null);

  const save = async () => {
    const text = draft?.trim();
    setDraft(null);
    if (text === undefined || text === stored) return;
    const maxMachines = text === '' ? null : Number(text);
    if (
      maxMachines !== null &&
      !(Number.isInteger(maxMachines) && maxMachines >= 1 && maxMachines <= MAX_CONNECTION_MACHINES)
    ) {
      toast.error(`Enter a number from 1 to ${MAX_CONNECTION_MACHINES}, or leave it empty`);
      return;
    }
    const result = await api.updateInfraConnection(connection.id, { maxMachines });
    if (result.isErr()) {
      toast.error(result.error.message || 'Could not change the maximum');
      return;
    }
    onChanged();
  };

  return (
    <SettingAnchor settingId="sandboxes.max-machines">
      <WithTooltip label="Machines this connection may run at once. More threads wait their turn. Empty: as many as your plan allows.">
        <label className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-xs">
          Max machines
          <Input
            size="xs"
            inputMode="numeric"
            className="w-16"
            placeholder="Plan"
            value={draft ?? stored}
            {...editInPlace(setDraft, save)}
            data-testid={`sandbox-connection-max-${connection.id}`}
          />
        </label>
      </WithTooltip>
    </SettingAnchor>
  );
}

function ConnectionRow({
  connection,
  providerName,
  onChanged,
}: {
  connection: InfraConnection;
  providerName: string;
  onChanged: () => void;
}) {
  const [testing, setTesting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const handleTest = async () => {
    setTesting(true);
    const result = await api.testInfraConnection(connection.id);
    setTesting(false);
    if (result.isErr()) toast.error(result.error.message || 'The provider rejected the key');
    else toast.success(`${connection.label} works`);
  };

  const handleRemove = async () => {
    setRemoving(true);
    const result = await api.deleteInfraConnection(connection.id);
    setRemoving(false);
    setConfirmOpen(false);
    if (result.isErr()) {
      toast.error(result.error.message || 'Could not remove the connection');
      return;
    }
    onChanged();
  };

  return (
    <div
      className="border-border/50 bg-card flex items-center gap-3 rounded-lg border px-3 py-2.5"
      data-testid={`sandbox-connection-${connection.id}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <ConnectionName connection={connection} onRenamed={onChanged} />
          <Badge size="xs" variant="secondary">
            {providerName}
          </Badge>
        </div>
        {connection.accountLabel && (
          <p className="text-muted-foreground truncate text-xs">{connection.accountLabel}</p>
        )}
      </div>
      <MaxMachines connection={connection} onChanged={onChanged} />
      <Button
        size="xs"
        variant="ghost"
        disabled={testing}
        onClick={handleTest}
        data-testid={`sandbox-connection-test-${connection.id}`}
      >
        <Check className="icon-xs mr-1" />
        {testing ? 'Testing…' : 'Test'}
      </Button>
      <Button
        size="xs"
        variant="ghost-destructive"
        onClick={() => setConfirmOpen(true)}
        data-testid={`sandbox-connection-remove-${connection.id}`}
      >
        <Trash2 className="icon-xs" />
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Remove this connection?"
        description={`New threads will no longer be able to use "${connection.label}". Sandboxes that are already running keep working until they are stopped.`}
        confirmLabel="Remove"
        variant="destructive"
        loading={removing}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={handleRemove}
      />
    </div>
  );
}

export function SandboxesSettings() {
  const { connections, loading } = useSandboxConnections();
  const [providers, setProviders] = useState<SandboxProviderInfo[]>([]);

  useEffect(() => {
    void refreshSandboxConnections();
    void api.listSandboxProviders().then((result) => {
      if (result.isOk()) setProviders(result.value.providers);
    });
  }, []);

  const refresh = () => void refreshSandboxConnections();
  const providerName = (id: string) => providers.find((p) => p.id === id)?.displayName ?? id;

  return (
    <div className="space-y-6">
      <ActiveSandboxes providerName={providerName} />

      <AddConnectionForm providers={providers} onAdded={refresh} />

      <div className="space-y-2">
        <p className="text-sm font-medium">My connections</p>
        {loading && connections.length === 0 ? (
          <LoadingState fill={false} label="Loading…" />
        ) : connections.length === 0 ? (
          <EmptyState
            padding="md"
            fill={false}
            surface="dashed-muted"
            icon={Boxes}
            title="No sandbox providers connected yet."
            description="Add one above to run threads in their own sandbox."
          />
        ) : (
          <div className="space-y-2">
            {connections.map((c) => (
              <ConnectionRow
                key={c.id}
                connection={c}
                providerName={providerName(c.provider)}
                onChanged={refresh}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
