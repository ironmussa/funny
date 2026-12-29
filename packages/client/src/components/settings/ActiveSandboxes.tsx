/**
 * The user's sandboxes that exist at a provider (Preferences > Sandboxes): the
 * ones that are on first, then the ones that sleep until their next message.
 * A row opens its thread.
 */
import { Boxes } from 'lucide-react';

import { timeAgo } from '@/components/pull-requests/time-ago';
import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { EmptyState } from '@/components/ui/empty-state';
import { LabelBadge, type LabelBadgeTone } from '@/components/ui/label-badge';
import { LoadingState } from '@/components/ui/loading-state';
import { useSandboxes } from '@/data/runner/hooks';
import { useStableNavigate } from '@/hooks/use-stable-navigate';
import type { ThreadSandboxSummary } from '@/lib/api/sandboxes';
import { goToThread } from '@/navigation/go-to-thread';
import { useUIStore } from '@/stores/ui-store';

import { SettingAnchor } from './SettingRow';

const STATE_BADGES: Record<
  ThreadSandboxSummary['state'],
  { label: string; tone: LabelBadgeTone; on: boolean }
> = {
  queued: { label: 'Waiting', tone: 'neutral', on: false },
  provisioning: { label: 'Starting', tone: 'info', on: true },
  installing: { label: 'Starting', tone: 'info', on: true },
  connecting: { label: 'Starting', tone: 'info', on: true },
  bootstrapping: { label: 'Starting', tone: 'info', on: true },
  running: { label: 'Running', tone: 'success', on: true },
  stopping: { label: 'Going to sleep', tone: 'neutral', on: true },
  stopped: { label: 'Asleep', tone: 'neutral', on: false },
};

const isOn = (sandbox: ThreadSandboxSummary) => STATE_BADGES[sandbox.state].on;

function SandboxRow({
  sandbox,
  providerName,
}: {
  sandbox: ThreadSandboxSummary;
  providerName: string;
}) {
  const navigate = useStableNavigate();
  const { threadId, threadTitle, projectId } = sandbox;
  const badge = STATE_BADGES[sandbox.state];
  const details = [
    sandbox.projectName,
    sandbox.connectionLabel ? `${providerName} · ${sandbox.connectionLabel}` : providerName,
    `created ${timeAgo(sandbox.createdAt)}`,
  ].filter(Boolean);

  return (
    <button
      type="button"
      // A deleted thread whose machine is still being removed has nothing to open.
      disabled={threadTitle === null}
      onClick={() => {
        goToThread(navigate, { id: threadId, projectId: projectId ?? '' });
        // The grid keeps its path, so the dialog does not close by itself.
        useUIStore.getState().closeSettings();
      }}
      className="border-border/50 bg-card enabled:hover:bg-accent flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left"
      data-testid={`sandbox-item-${threadId}`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm">
          <ThreadTitle thread={{ title: threadTitle }} variant="inline" fallback="Deleted thread" />
        </span>
        <span className="text-muted-foreground block truncate text-xs">{details.join(' · ')}</span>
      </span>
      <LabelBadge tone={badge.tone}>{badge.label}</LabelBadge>
    </button>
  );
}

export function ActiveSandboxes({ providerName }: { providerName: (id: string) => string }) {
  const { sandboxes, failed } = useSandboxes();
  const on = sandboxes?.filter(isOn) ?? [];
  const asleep = sandboxes?.filter((s) => !isOn(s)) ?? [];

  return (
    <SettingAnchor settingId="sandboxes.active" className="space-y-2">
      <p className="text-sm font-medium">Active sandboxes</p>
      {sandboxes && (
        <p className="text-muted-foreground text-xs" data-testid="sandbox-list-summary">
          {on.length} on, {asleep.length} asleep. A sandbox that sleeps wakes up with your next
          message.
        </p>
      )}
      {!sandboxes && !failed && <LoadingState fill={false} label="Loading…" />}
      {!sandboxes && failed && (
        <p className="text-destructive text-xs" data-testid="sandbox-list-error">
          Could not load your sandboxes. Trying again…
        </p>
      )}
      {sandboxes?.length === 0 && (
        <EmptyState
          padding="md"
          fill={false}
          surface="dashed-muted"
          icon={Boxes}
          title="No active sandboxes."
          description="Threads you start in a sandbox show up here."
        />
      )}
      {[...on, ...asleep].map((sandbox) => (
        <SandboxRow
          key={sandbox.threadId}
          sandbox={sandbox}
          providerName={providerName(sandbox.provider)}
        />
      ))}
    </SettingAnchor>
  );
}
