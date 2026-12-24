import type { GitStatusInfo, Thread } from '@funny/shared';
import { Bot, Factory, FolderX, Globe, Monitor, NotebookPen, Smartphone } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GitStatsChip } from '@/components/git/GitStatsChip';
import { ThreadActionRunsIndicator } from '@/components/thread/ThreadActionRunsIndicator';
import { ThreadTitle } from '@/components/thread/ThreadAttachmentsBadge';
import {
  ThreadWatcherIndicator,
  useThreadHasBackgroundActivity,
} from '@/components/thread/ThreadWatcherIndicator';
import { ThreadPowerline, type ThreadPowerlineProps } from '@/components/ThreadPowerline';
import { HighlightText } from '@/components/ui/highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openTool } from '@/components/workbench/workbench-controller';
import { useAgentTemplate } from '@/data/templates/hooks';
import {
  canShowPowerline,
  isFactoryThread,
  isScratch,
  isDoneThread,
  isWorktreeMissing,
  runsInSandbox,
} from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { useThreadHasLiveBrowser } from '@/stores/browser-live-threads-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useThreadUsesDesktop } from '@/stores/desktop-panel-store';
import { useThreadUsesDevice } from '@/stores/device-usage-store';

import { hasCompactPowerline, showsGitState } from './thread-row-meta';
import { ThreadRowTooltip, type ThreadRowTooltipProps } from './ThreadRowTooltip';

// ── Row 1: title + badges ────────────────────────────────────────────

function CreatedByIcon({ createdBy }: { createdBy?: string | null }) {
  const { t } = useTranslation();
  if (!createdBy || createdBy === 'user') return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Bot className="icon-xs text-muted-foreground shrink-0" />
      </TooltipTrigger>
      <TooltipContent side="top">{t('thread.createdBy', { creator: createdBy })}</TooltipContent>
    </Tooltip>
  );
}

/** The issue factory started this thread for one step of a run. */
function FactoryThreadIcon({ thread }: { thread: Thread }) {
  const { t } = useTranslation();
  if (!isFactoryThread(thread)) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Factory
          data-testid={`thread-item-factory-icon-${thread.id}`}
          className="icon-xs text-muted-foreground shrink-0"
        />
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('thread.factoryTooltip', { defaultValue: 'Started by the issue factory' })}
      </TooltipContent>
    </Tooltip>
  );
}

/** A sandbox thread has no badge: its powerline's cloud icon says so. */
function RuntimeBadge({ thread }: { thread: Thread }) {
  if (thread.runtime === 'remote') {
    return (
      <span className="bg-status-violet/15 text-status-violet chip-text h-chip flex shrink-0 items-center rounded px-1 leading-none font-medium">
        Remote
      </span>
    );
  }
  return null;
}

function AgentTemplateBadge({ thread }: { thread: Thread }) {
  const agentTemplate = useAgentTemplate(thread.agentTemplateId);
  if (!agentTemplate) return null;
  const color = agentTemplate.color;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'chip-text h-chip flex shrink-0 items-center gap-0.5 rounded px-1 leading-none font-medium',
            color
              ? 'bg-[color:var(--thread-template-tint)] text-[color:var(--thread-template-color)]'
              : 'bg-muted text-muted-foreground',
          )}
          style={
            color
              ? { '--thread-template-tint': `${color}22`, '--thread-template-color': color }
              : undefined
          }
          data-testid={`thread-template-badge-${thread.id}`}
        >
          {color && (
            <span className="inline-block size-1.5 rounded-full bg-[color:var(--thread-template-color)]" />
          )}
          {agentTemplate.name}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{agentTemplate.description || agentTemplate.name}</TooltipContent>
    </Tooltip>
  );
}

export function ThreadItemTitleRow({
  thread,
  search,
  titleBadge,
  tooltip,
}: {
  thread: Thread;
  search?: string;
  titleBadge?: ReactNode;
  /** A compact row's details, shown in a tooltip on the title. */
  tooltip?: Pick<ThreadRowTooltipProps, 'projectName' | 'gitStatus'>;
}) {
  const title = (
    <ThreadTitle
      title={thread.title}
      projectId={thread.projectId || undefined}
      search={search}
      density="compact"
      className="text-thread-title text-sm leading-tight"
      badgeTestId={`thread-item-attachments-${thread.id}`}
    />
  );
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {tooltip ? (
        <ThreadRowTooltip thread={thread} {...tooltip}>
          {title}
        </ThreadRowTooltip>
      ) : (
        title
      )}
      {titleBadge}
      {/* External creator icon */}
      <CreatedByIcon createdBy={thread.createdBy} />
      {/* Issue factory thread */}
      <FactoryThreadIcon thread={thread} />
      {/* Remote runtime badge */}
      <RuntimeBadge thread={thread} />
      {/* Agent template badge */}
      <AgentTemplateBadge thread={thread} />
    </div>
  );
}

const ACTIVE_STATUSES: ReadonlySet<Thread['status']> = new Set([
  'running',
  'setting_up',
  'pending',
]);

type SnippetKind = 'highlight' | 'text' | 'backlog' | null;

/**
 * What the snippet slot shows: a search match in the thread's content, the
 * agent's last message where the row asks for it (`showLastMessage`), or
 * "Ready to Launch" for an idle backlog thread the agent has not answered in.
 * The tool the agent runs is never shown. A thread
 * that is starting or running shows no text (its blinking status dot says so);
 * a newly-created thread is returned as `pending` before the runner emits its
 * first `running` status, so it never briefly looks like a backlog item.
 */
function resolveSnippetKind(
  thread: Thread,
  highlight: boolean,
  showLastMessage: boolean,
): SnippetKind {
  if (highlight) return 'highlight';
  if (thread.lastAssistantMessage) return showLastMessage ? 'text' : null;
  if (ACTIVE_STATUSES.has(thread.status)) return null;
  return (thread.stage ?? 'backlog') === 'backlog' ? 'backlog' : null;
}

const SNIPPET_CLASS = 'text-muted-foreground/50 min-w-0 flex-1 truncate text-xs';

function ThreadSnippet({
  kind,
  text,
  search,
}: {
  kind: SnippetKind;
  text: string;
  search?: string;
}) {
  const { t } = useTranslation();
  switch (kind) {
    case 'highlight':
      return <HighlightText text={text} query={search!} className={SNIPPET_CLASS} />;
    case 'text':
      return <span className={SNIPPET_CLASS}>{text}</span>;
    case 'backlog':
      return (
        <span className={cn(SNIPPET_CLASS, 'italic')}>
          {t('thread.readyToLaunch', 'Ready to Launch')}
        </span>
      );
    default:
      return null;
  }
}

function ScratchBadge({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-scratch-badge-${threadId}`}
          className="bg-muted/60 text-muted-foreground chip-text h-chip flex shrink-0 items-center gap-1 rounded px-1.5 leading-none font-medium"
        >
          <NotebookPen className="icon-chip shrink-0" />
          <span>{t('thread.scratchBadge', { defaultValue: 'Scratch' })}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('thread.scratchTooltip', {
          defaultValue: 'Scratch thread — no project, no git',
        })}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The thread has a live browser. Clicking it shows that browser in the panel;
 * the click goes on to the row, which opens the thread. It stays a `span`: the
 * row is a button, and buttons must not nest.
 */
/** The thread's worktree checkout is gone (missing-worktree-state): in place of its git chip. */
function MissingWorktreeIcon({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-worktree-missing-${threadId}`}
          className="text-muted-foreground flex shrink-0 items-center leading-none"
        >
          <FolderX className="icon-xs" aria-label={t('missingWorktree.chip')} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{t('missingWorktree.rowTooltip')}</TooltipContent>
    </Tooltip>
  );
}

function LiveBrowserIcon({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-browser-open-${threadId}`}
          onClick={(e) => {
            // Ctrl / Cmd-click opens the thread in another window: leave this one's panel alone.
            if (e.ctrlKey || e.metaKey) return;
            useBrowserPanelStore.getState().showThreadBrowser(threadId);
            // The panel may already be open behind another tab or with the
            // workbench hidden: bring its tab to the front either way.
            openTool('browser');
          }}
          className="text-muted-foreground hover:text-foreground flex shrink-0 cursor-pointer items-center leading-none"
        >
          <Globe className="icon-xs" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('thread.browserOpenTooltip', { defaultValue: 'Browser open — click to show it' })}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The thread's agent is using the user's desktop. Clicking it shows the Desktop
 * panel; the click goes on to the row, which opens the thread. A `span` for
 * the same reason as the browser icon.
 */
function DesktopInUseIcon({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-desktop-open-${threadId}`}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey) return;
            openTool('desktop');
          }}
          className="text-muted-foreground hover:text-foreground flex shrink-0 cursor-pointer items-center leading-none"
        >
          <Monitor className="icon-xs" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('thread.desktopInUseTooltip', {
          defaultValue: 'Using your desktop — click to show it',
        })}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The thread's agent used an Android emulator or device (`funny_device`).
 * Clicking it shows the Device panel; the click goes on to the row, which
 * opens the thread. A `span` for the same reason as the browser icon.
 */
function DeviceInUseIcon({ threadId }: { threadId: string }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-device-open-${threadId}`}
          onClick={(e) => {
            if (e.ctrlKey || e.metaKey) return;
            openTool('device');
          }}
          className="text-muted-foreground hover:text-foreground flex shrink-0 cursor-pointer items-center leading-none"
        >
          <Smartphone className="icon-xs" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        {t('thread.deviceInUseTooltip', {
          defaultValue: 'Using an Android device — click to show it',
        })}
      </TooltipContent>
    </Tooltip>
  );
}

interface ThreadItemMetaRowProps {
  thread: Thread;
  subtitle?: string;
  projectColor?: string;
  projectPath: string;
  gitStatus?: GitStatusInfo;
  metadataBadge?: ReactNode;
  contentSnippet?: string;
  /** Show the agent's last message when nothing else fills the snippet slot. */
  showLastMessage?: boolean;
  search?: string;
  /** The project chip's icon marks a worktree thread (default); off where the worktree is named apart. */
  worktreeIcon?: boolean;
  /** Only what tells the thread apart from the rows beside it (`thread-row-meta.ts`). */
  compact?: boolean;
}

/**
 * Scratch threads have no project / branch / worktree — never show the
 * powerline even if older DB rows still carry a stale `branch` value.
 * Instead they get a scratch-pad icon as the row's identifier.
 */
function hasPowerlineInfo(thread: Thread, subtitle?: string, compact?: boolean): boolean {
  if (compact) return hasCompactPowerline(thread, subtitle);
  if (!canShowPowerline(thread)) return false;
  return !!subtitle || !!thread.baseBranch || !!thread.branch;
}

/** A compact row's chips are plain text, with the project's color on its icon only. */
function powerlineStyle(
  compact: boolean | undefined,
): Pick<ThreadPowerlineProps, 'variant' | 'showTooltips' | 'ownBranchOnly'> {
  return compact
    ? { variant: 'plain', showTooltips: true, ownBranchOnly: true }
    : { showTooltips: false };
}

/** Whether the row shows anything besides the snippet. */
function hasMetaContent(
  showPowerline: boolean,
  scratch: boolean,
  liveSurface: boolean,
  { thread, metadataBadge, gitStatus, compact }: ThreadItemMetaRowProps,
): boolean {
  if (showPowerline || scratch || liveSurface || metadataBadge) return true;
  return compact ? showsGitState(thread, gitStatus) : !!gitStatus;
}

function resolveMetaRow(
  props: ThreadItemMetaRowProps,
  /** The thread shows a live browser or desktop icon, or a background job / watcher. */
  liveSurface: boolean,
) {
  const { thread, subtitle, contentSnippet, search, showLastMessage = false } = props;
  const highlight = !!(contentSnippet && search);
  const snippetText = highlight ? contentSnippet : thread.lastAssistantMessage;
  const snippetKind = resolveSnippetKind(thread, highlight, showLastMessage);
  const scratch = isScratch(thread);
  const showPowerline = hasPowerlineInfo(thread, subtitle, props.compact);
  return {
    snippetText,
    snippetKind,
    scratch,
    showPowerline,
    visible: snippetKind !== null || hasMetaContent(showPowerline, scratch, liveSurface, props),
  };
}

/**
 * The row's git state beside its powerline: the missing-worktree icon, or its
 * git counts. A done thread's worktree may be removed with the move to Done
 * (`removeOnDone`): that is not reported.
 */
function ThreadGitState({
  thread,
  gitStatus,
}: {
  thread: Thread;
  gitStatus: GitStatusInfo | undefined;
}) {
  if (isWorktreeMissing(thread, gitStatus)) {
    return isDoneThread(thread) ? null : <MissingWorktreeIcon threadId={thread.id} />;
  }
  if (!gitStatus) return null;
  return (
    <GitStatsChip
      gitStatus={gitStatus}
      id={thread.id}
      testIdPrefix="thread-git"
      diff="icon"
      prTestId={`thread-pr-badge-${thread.id}`}
      projectId={thread.projectId || undefined}
    />
  );
}

/**
 * Row 2: the project chip (its icon: folder, worktree or sandbox), the thread's
 * PR and pending git work (one chip), background jobs / watchers, then the snippet. Below the title, so the
 * title row keeps its width for the title.
 */
export function ThreadItemMetaRow(props: ThreadItemMetaRowProps) {
  const { thread, subtitle, projectColor, projectPath, gitStatus, metadataBadge, search } = props;
  const liveBrowser = useThreadHasLiveBrowser(thread.id);
  const usesDesktop = useThreadUsesDesktop(thread.id);
  const deviceUsed = useThreadUsesDevice(thread.id);
  // The Device panel shows the devices of the user's own runner, not a sandbox's Android.
  const usesDevice = deviceUsed && !runsInSandbox(thread);
  const hasBackground = useThreadHasBackgroundActivity(thread.id);
  const row = resolveMetaRow(props, liveBrowser || usesDesktop || usesDevice || hasBackground);
  if (!row.visible) return null;

  return (
    <div className="flex min-h-[22px] min-w-0 flex-col items-stretch gap-1.5 sm:flex-row sm:items-center">
      {(row.showPowerline || gitStatus) && (
        <div className="flex min-w-0 items-center gap-1.5">
          {row.showPowerline && (
            <ThreadPowerline
              thread={thread}
              projectName={subtitle}
              projectColor={projectColor}
              projectTooltip={projectPath}
              gitStatus={gitStatus}
              showDiffStats={false}
              showPRBadge={false}
              {...powerlineStyle(props.compact)}
              worktreeIcon={props.worktreeIcon}
              query={search}
              data-testid={`thread-powerline-${thread.id}`}
            />
          )}
          <ThreadGitState thread={thread} gitStatus={gitStatus} />
        </div>
      )}
      {/* Background jobs (funny_run_command) / watchers (funny_watch) */}
      <ThreadWatcherIndicator threadId={thread.id} />
      {/* GitHub Actions runs working on the thread's branch */}
      <ThreadActionRunsIndicator thread={thread} gitStatus={gitStatus} />
      {liveBrowser && <LiveBrowserIcon threadId={thread.id} />}
      {usesDesktop && <DesktopInUseIcon threadId={thread.id} />}
      {usesDevice && <DeviceInUseIcon threadId={thread.id} />}
      {row.scratch && <ScratchBadge threadId={thread.id} />}
      {metadataBadge}
      <ThreadSnippet kind={row.snippetKind} text={row.snippetText ?? ''} search={search} />
    </div>
  );
}
