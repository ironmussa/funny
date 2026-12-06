import type {
  EnrollmentInfo,
  RunnerInfo,
  RunnerProjectAssignment,
} from '@funny/shared/runner-protocol';
import {
  ChevronDown,
  ChevronRight,
  CircleIcon,
  FolderPlus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
/**
 * RunnersSettings — lets users connect and manage their own remote runners.
 *
 * Users copy a generated install command, run it on any machine, and the runner
 * connects to the server under their account. No admin involvement needed.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConnectRunnerCard } from '@/components/ConnectRunnerCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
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
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipIconButton } from '@/components/ui/tooltip-icon-button';
import { useProjects } from '@/data/projects/hooks';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';

function statusLabel(status: RunnerInfo['status']) {
  if (status === 'online') return 'Online';
  if (status === 'busy') return 'Busy';
  return 'Offline';
}

function runnerBadgeVariant(status: RunnerInfo['status']): 'success' | 'warning' | 'secondary' {
  if (status === 'online') return 'success';
  if (status === 'busy') return 'warning';
  return 'secondary';
}

function osEmoji(os: string) {
  if (os === 'darwin') return '🍎';
  if (os === 'win32') return '🪟';
  return '🐧';
}

function formatRelativeTime(iso: string, now: number) {
  const diff = now - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

interface AssignFormProps {
  runnerId: string;
  onAssigned: () => void;
}

function AssignProjectForm({ runnerId, onAssigned }: AssignFormProps) {
  const projects = useProjects();
  const [projectId, setProjectId] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [saving, setSaving] = useState(false);

  const handleAssign = async () => {
    if (!projectId || !localPath.trim()) return;
    await whilePending(setSaving, async () => {
      const result = await api.assignRunnerProject(runnerId, projectId, localPath.trim());
      if (result.isOk()) {
        toast.success('Project assigned');
        setProjectId('');
        setLocalPath('');
        onAssigned();
      } else toast.error('Failed to assign project');
    });
  };

  return (
    <div className="border-border/50 bg-muted/30 mt-3 flex flex-col gap-2 rounded border p-3">
      <p className="text-muted-foreground text-sm">
        Assign a project and provide its local path on this runner's machine.
      </p>
      <Select value={projectId} onValueChange={setProjectId}>
        <SelectTrigger size="xs" data-testid={`runner-assign-project-select-${runnerId}`}>
          <SelectValue placeholder="Select project..." />
        </SelectTrigger>
        <SelectContent>
          {projects.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        mono
        size="xs"
        value={localPath}
        onChange={(e) => setLocalPath(e.target.value)}
        placeholder="/home/user/my-project"
        data-testid={`runner-assign-localpath-${runnerId}`}
      />
      <Button
        size="xs"
        className="h-6"
        disabled={!projectId || !localPath.trim() || saving}
        onClick={handleAssign}
        data-testid={`runner-assign-submit-${runnerId}`}
      >
        {saving ? 'Assigning...' : 'Assign'}
      </Button>
    </div>
  );
}

interface RunnerCardProps {
  runner: RunnerInfo;
  onDeleted: () => void;
}

function RunnerCard({ runner, onDeleted }: RunnerCardProps) {
  const now = useMinuteTick();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [assignments, setAssignments] = useState<RunnerProjectAssignment[]>([]);
  const [showAssignForm, setShowAssignForm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loadAssignments = useCallback(
    () =>
      // Fetch from the runner's projects list — reuse existing API
      api.getMyRunners().then((result) => {
        if (!result.isOk()) return;
        const r = result.value.runners.find((x) => x.runnerId === runner.runnerId);
        if (!r) return;
        // Assignments are by projectId, we just have the IDs
        setAssignments(
          r.assignedProjectIds.map((pid) => ({
            runnerId: runner.runnerId,
            projectId: pid,
            localPath: '',
            assignedAt: '',
          })),
        );
      }),
    [runner.runnerId],
  );

  const handleDelete = async () => {
    await whilePending(setDeleting, async () => {
      const result = await api.deleteRunner(runner.runnerId);
      if (result.isOk()) {
        setConfirmDelete(false);
        toast.success('Runner removed');
        onDeleted();
      } else toast.error('Failed to remove runner');
    });
  };

  const handleUnassign = async (projectId: string) => {
    const result = await api.unassignRunnerProject(runner.runnerId, projectId);
    if (result.isOk()) {
      toast.success('Project unassigned');
      loadAssignments();
    } else {
      toast.error('Failed to unassign project');
    }
  };

  useEffect(() => {
    if (open) loadAssignments();
  }, [open, loadAssignments]);

  const projects = useProjects();

  return (
    <div className="border-border/50 bg-card overflow-hidden rounded-lg border">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div
          className="flex items-center gap-3 px-3 py-2.5"
          data-testid={`runner-item-${runner.runnerId}`}
        >
          {/* Status dot */}
          <CircleIcon
            className={cn(
              'size-2 shrink-0 fill-current',
              runner.status === 'online' && 'text-status-success',
              runner.status === 'busy' && 'text-status-warning',
              runner.status !== 'online' && runner.status !== 'busy' && 'text-muted-foreground',
            )}
          />

          {/* Name + meta */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium">{runner.name}</span>
              <span className="text-xs">{osEmoji(runner.os)}</span>
              <Badge variant={runnerBadgeVariant(runner.status)} size="xxs">
                {statusLabel(runner.status)}
              </Badge>
            </div>
            <div className="text-muted-foreground truncate text-xs">
              {runner.hostname} · last seen {formatRelativeTime(runner.lastHeartbeatAt, now)}
              {runner.assignedProjectIds.length > 0 && (
                <>
                  {' '}
                  · {runner.assignedProjectIds.length} project
                  {runner.assignedProjectIds.length !== 1 ? 's' : ''}
                </>
              )}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <CollapsibleTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6"
                      data-testid={`runner-item-${runner.runnerId}-expand`}
                    />
                  }
                >
                  {open ? (
                    <ChevronDown className="icon-sm" />
                  ) : (
                    <ChevronRight className="icon-sm" />
                  )}
                </CollapsibleTrigger>
              </TooltipTrigger>
              <TooltipContent>{open ? t('common.collapse') : t('common.expand')}</TooltipContent>
            </Tooltip>
            <TooltipIconButton
              variant="ghost-destructive"
              size="icon"
              className="size-6"
              onClick={() => setConfirmDelete(true)}
              disabled={deleting}
              data-testid={`runner-item-${runner.runnerId}-delete`}
              tooltip={t('common.delete')}
            >
              <Trash2 className="icon-sm" />
            </TooltipIconButton>
          </div>
        </div>

        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Remove runner"
          description={`Are you sure you want to remove "${runner.name}"? This action cannot be undone.`}
          confirmLabel={t('common.remove', 'Remove')}
          loading={deleting}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={handleDelete}
        />

        <CollapsibleContent>
          <div className="px-3 pb-3">
            <div className="mt-2 space-y-1">
              {assignments.length === 0 ? (
                <p className="text-muted-foreground text-xs">No projects assigned yet.</p>
              ) : (
                assignments.map((a) => {
                  const project = projects.find((p) => p.id === a.projectId);
                  return (
                    <div
                      key={a.projectId}
                      className="hover:bg-muted/40 flex items-center justify-between rounded px-2 py-1 text-xs"
                    >
                      <span className="truncate">{project?.name ?? a.projectId}</span>
                      <TooltipIconButton
                        variant="ghost-destructive"
                        size="icon"
                        className="size-5"
                        onClick={() => handleUnassign(a.projectId)}
                        data-testid={`runner-item-${runner.runnerId}-unassign-${a.projectId}`}
                        tooltip={t('common.unassign')}
                      >
                        <Trash2 className="icon-xs" />
                      </TooltipIconButton>
                    </div>
                  );
                })
              )}

              <button
                className="text-primary mt-1 flex items-center gap-1 text-xs hover:underline"
                onClick={() => setShowAssignForm((v) => !v)}
                data-testid={`runner-item-${runner.runnerId}-add-project`}
              >
                <FolderPlus className="icon-sm" />
                Assign a project
              </button>
              {showAssignForm && (
                <AssignProjectForm
                  runnerId={runner.runnerId}
                  onAssigned={() => {
                    setShowAssignForm(false);
                    loadAssignments();
                  }}
                />
              )}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/**
 * LinkRunnerForm — device-link enrollment approval. The operator starts a
 * zero-config runner, which prints a short code; the user enters it here,
 * confirms the runner's identity, and approves — after which the runner
 * receives its credentials automatically (no token/secret to copy).
 */
function LinkRunnerForm({ onLinked }: { onLinked: () => void }) {
  const [code, setCode] = useState('');
  const [looking, setLooking] = useState(false);
  const [approving, setApproving] = useState(false);
  const [pending, setPending] = useState<EnrollmentInfo | null>(null);

  const handleLookup = async () => {
    const trimmed = code.trim();
    if (!trimmed) return;
    setLooking(true);
    const result = await api.getRunnerEnrollment(trimmed);
    setLooking(false);
    if (result.isOk()) {
      setPending(result.value);
    } else {
      toast.error('Unknown or expired code');
    }
  };

  const handleApprove = async () => {
    if (!pending) return;
    setApproving(true);
    const result = await api.approveRunnerEnrollment(pending.userCode);
    setApproving(false);
    if (result.isOk()) {
      toast.success('Runner linked');
      setPending(null);
      setCode('');
      onLinked();
    } else {
      toast.error('Failed to link runner');
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        mono
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') handleLookup();
        }}
        placeholder="Enter runner code, e.g. WXYZ-1234"
        size="xs"
        caps
        className="flex-1"
        data-testid="link-runner-code"
      />
      <Button
        size="sm"
        variant="outline"
        onClick={handleLookup}
        disabled={!code.trim() || looking}
        className="shrink-0"
        data-testid="link-runner-submit"
      >
        {looking ? 'Checking…' : 'Link a runner'}
      </Button>

      <ConfirmDialog
        open={!!pending}
        onOpenChange={(open) => !open && setPending(null)}
        title="Approve this runner?"
        description={
          pending
            ? `Link "${pending.hostname}" (${pending.os}, from ${pending.ip || 'unknown IP'}) ` +
              `to your account? Only approve runners you started.`
            : ''
        }
        confirmLabel="Approve"
        loading={approving}
        onCancel={() => setPending(null)}
        onConfirm={handleApprove}
      />
    </div>
  );
}

export function RunnersSettings() {
  const [runners, setRunners] = useState<RunnerInfo[]>([]);
  const [loadingRunners, setLoadingRunners] = useState(true);

  const loadRunners = useCallback(async () => {
    await whilePending(setLoadingRunners, async () => {
      const result = await api.getMyRunners();
      if (result.isOk()) setRunners(result.value.runners);
    });
  }, []);

  useEffect(() => {
    loadRunners();

    // Refresh runner statuses every 30s
    const interval = setInterval(loadRunners, 30_000);
    return () => clearInterval(interval);
  }, [loadRunners]);

  return (
    <div className="space-y-6">
      {/* Connect a new runner — device-link (boot a runner, approve its code) */}
      <div className="settings-card space-y-3 p-4">
        <div>
          <p className="text-sm font-medium">Connect a new runner</p>
          <p className="text-muted-foreground mt-0.5 text-sm">
            Start a runner on any machine, then approve the code it prints to link it to your
            account — no token or secret to copy.
          </p>
        </div>
        <ConnectRunnerCard />
        <div className="border-border/50 border-t pt-3">
          <p className="text-muted-foreground mb-2 text-xs">
            Already started a runner? Enter the code it printed to approve it:
          </p>
          <LinkRunnerForm onLinked={loadRunners} />
        </div>
      </div>

      {/* My runners list */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">My Runners</p>
          <Button
            size="xs"
            variant="ghost"
            onClick={loadRunners}
            disabled={loadingRunners}
            className="h-6"
            data-testid="runners-refresh"
          >
            <Spinner icon={RefreshCw} size="xs" spinning={loadingRunners} className="mr-1" />
            Refresh
          </Button>
        </div>

        {loadingRunners && runners.length === 0 ? (
          <LoadingState fill={false} label="Loading…" />
        ) : runners.length === 0 ? (
          <EmptyState
            padding="md"
            fill={false}
            surface="dashed-muted"
            icon={Server}
            title="No runners connected yet."
            description="Copy the install command above and run it on any machine."
          />
        ) : (
          <div className="space-y-2">
            {runners.map((r) => (
              <RunnerCard key={r.runnerId} runner={r} onDeleted={loadRunners} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
