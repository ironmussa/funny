import type { GitStatusInfo, Thread } from '@funny/shared';
import {
  Bot,
  Cloud,
  Factory,
  Folder,
  FolderX,
  Globe,
  Monitor,
  NotebookPen,
  Smartphone,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { GitStatsChip } from '@/components/git/GitStatsChip';
import { ThreadActionRunsIndicator } from '@/components/thread/ThreadActionRunsIndicator';
import { ThreadTitle } from '@/components/thread/ThreadAttachmentsBadge';
import {
  ThreadWatcherIndicator,
  useThreadHasBackgroundActivity,
} from '@/components/thread/ThreadWatcherIndicator';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { HighlightText } from '@/components/ui/highlight-text';
import { colorFromName } from '@/components/ui/project-chip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openTool } from '@/components/workbench/workbench-controller';
import { useAgentTemplate } from '@/data/templates/hooks';
import {
  isFactoryThread,
  isScratch,
  rowReportsMissingWorktree,
  runsInSandbox,
} from '@/lib/thread-variant';
import { cn } from '@/lib/utils';
import { useThreadHasLiveBrowser } from '@/stores/browser-live-threads-store';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';
import { useThreadUsesDesktop } from '@/stores/desktop-panel-store';
import { useThreadUsesDevice } from '@/stores/device-usage-store';

import { hasPowerlineContent, showsGitState } from './thread-row-meta';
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

/** A sandbox thread has no badge: its cloud icon (powerline or compact row) says so. */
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
  status,
  compact = false,
  indicators,
}: {
  thread: Thread;
  search?: string;
  titleBadge?: ReactNode;
  /** A compact row's details, shown in a tooltip on the title. */
  tooltip?: ThreadRowTooltipProps['details'];
  /** The status the row shows, in words, for the title's tooltip. */
  status?: string;
  /** The row is this line alone: its icons are shown here. */
  compact?: boolean;
  /** A compact row's icons, after the title. */
  indicators?: ReactNode;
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
    <div
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        // One line high whatever the icons: a row does not grow when one appears.
        compact && 'h-[1.09375rem]',
        // The hover actions reach past the time, over the end of this line: the
        // title gives up that width, so the icons stay visible and clickable.
        compact &&
          'group-hover/thread:has-[[data-row-indicators]:not(:empty)]:pr-12 group-has-[:focus-visible]/thread:has-[[data-row-indicators]:not(:empty)]:pr-12',
      )}
    >
      <ThreadRowTooltip thread={thread} details={tooltip} status={status}>
        {title}
      </ThreadRowTooltip>
      {titleBadge}
      {/* External creator icon */}
      <CreatedByIcon createdBy={thread.createdBy} />
      {/* Issue factory thread */}
      <FactoryThreadIcon thread={thread} />
      {/* Remote runtime badge */}
      <RuntimeBadge thread={thread} />
      {/* Agent template badge */}
      <AgentTemplateBadge thread={thread} />
      {compact && (
        <span data-row-indicators className="flex shrink-0 items-center gap-1.5 empty:hidden">
          {indicators}
        </span>
      )}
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

function ScratchBadge({ threadId, iconOnly }: { threadId: string; iconOnly?: boolean }) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-scratch-badge-${threadId}`}
          className={cn(
            'text-muted-foreground flex shrink-0 items-center leading-none',
            !iconOnly && 'bg-muted/60 chip-text h-chip gap-1 rounded px-1.5 font-medium',
          )}
        >
          <NotebookPen className={cn('shrink-0', iconOnly ? 'icon-xs' : 'icon-chip')} />
          <span className={cn(iconOnly && 'sr-only')}>
            {t('thread.scratchBadge', { defaultValue: 'Scratch' })}
          </span>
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

/**
 * The thread has a live browser. Clicking it shows that browser in the panel;
 * the click goes on to the row, which opens the thread. It stays a `span`: the
 * row is a button, and buttons must not nest.
 */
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

/** What the thread has going on now, each with its own icon in the row. */
interface LiveSurfaces {
  browser: boolean;
  desktop: boolean;
  device: boolean;
}

function useLiveSurfaces(thread: Thread): LiveSurfaces {
  const browser = useThreadHasLiveBrowser(thread.id);
  const desktop = useThreadUsesDesktop(thread.id);
  const deviceUsed = useThreadUsesDevice(thread.id);
  // The Device panel shows the devices of the user's own runner, not a sandbox's Android.
  return { browser, desktop, device: deviceUsed && !runsInSandbox(thread) };
}

function ThreadActivityIcons({
  thread,
  gitStatus,
  surfaces,
}: {
  thread: Thread;
  gitStatus?: GitStatusInfo;
  surfaces: LiveSurfaces;
}) {
  return (
    <>
      {/* Background jobs (funny_run_command) / watchers (funny_watch) */}
      <ThreadWatcherIndicator threadId={thread.id} />
      {/* GitHub Actions runs working on the thread's branch */}
      <ThreadActionRunsIndicator thread={thread} gitStatus={gitStatus} />
      {surfaces.browser && <LiveBrowserIcon threadId={thread.id} />}
      {surfaces.desktop && <DesktopInUseIcon threadId={thread.id} />}
      {surfaces.device && <DeviceInUseIcon threadId={thread.id} />}
    </>
  );
}

interface ThreadPlaceProps {
  thread: Thread;
  projectName?: string;
  /** The project the row marks, when the list mixes projects. */
  markedProject?: string;
  projectColor?: string;
}

/**
 * Where a compact row's thread belongs, as one icon: a cloud for a sandbox
 * thread, else the project's folder in its color when the list mixes projects.
 */
function ThreadPlaceIcon({ thread, projectName, markedProject, projectColor }: ThreadPlaceProps) {
  const { t } = useTranslation();
  if (isScratch(thread)) return null;
  const color = markedProject && (projectColor || colorFromName(markedProject));
  if (runsInSandbox(thread)) {
    const label = t('powerline.tooltipSandbox', { project: projectName });
    return <PlaceIcon threadId={thread.id} icon={Cloud} label={label} color={color} />;
  }
  if (!markedProject) return null;
  return <PlaceIcon threadId={thread.id} icon={Folder} label={markedProject} color={color} />;
}

function PlaceIcon({
  threadId,
  icon: Icon,
  label,
  color,
}: {
  threadId: string;
  icon: LucideIcon;
  label: string;
  color?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid={`thread-place-${threadId}`}
          className={cn(
            'flex shrink-0 items-center leading-none',
            color ? 'text-[color:var(--project-color)]' : 'text-muted-foreground',
          )}
          style={color ? { '--project-color': color } : undefined}
        >
          <Icon className="icon-xs" aria-hidden="true" />
          <span className="sr-only">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A compact row's icons, on the title's line. Renders nothing at all when none applies. */
export function ThreadRowIndicators({
  thread,
  gitStatus,
  metadataBadge,
  ...place
}: ThreadPlaceProps & {
  gitStatus?: GitStatusInfo;
  metadataBadge?: ReactNode;
}) {
  const surfaces = useLiveSurfaces(thread);
  return (
    <>
      <ThreadPlaceIcon thread={thread} {...place} />
      {isScratch(thread) && <ScratchBadge threadId={thread.id} iconOnly />}
      <ThreadGitState thread={thread} gitStatus={gitStatus} />
      <ThreadActivityIcons thread={thread} gitStatus={gitStatus} surfaces={surfaces} />
      {metadataBadge}
    </>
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
  /** Show a worktree thread's branch (default); off where the worktree is named apart. */
  worktreeIcon?: boolean;
}

/** Whether the row shows anything besides the snippet. */
function hasMetaContent(
  showPowerline: boolean,
  scratch: boolean,
  liveSurface: boolean,
  { thread, metadataBadge, gitStatus }: ThreadItemMetaRowProps,
): boolean {
  return (
    showPowerline || scratch || liveSurface || !!metadataBadge || showsGitState(thread, gitStatus)
  );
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
  const showPowerline = hasPowerlineContent(thread, subtitle);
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
 * git counts. A worktree funny removed itself is not reported.
 */
function ThreadGitState({
  thread,
  gitStatus,
}: {
  thread: Thread;
  gitStatus: GitStatusInfo | undefined;
}) {
  if (rowReportsMissingWorktree(thread, gitStatus)) {
    return <MissingWorktreeIcon threadId={thread.id} />;
  }
  if (!gitStatus) return null;
  return (
    <GitStatsChip
      gitStatus={gitStatus}
      id={thread.id}
      testIdPrefix="thread-git"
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
export function ThreadItemMetaRow({
  compact,
  ...props
}: ThreadItemMetaRowProps & {
  /** A compact row has no second line. */
  compact: boolean;
}) {
  return compact ? null : <MetaRow {...props} />;
}

function MetaRow(props: ThreadItemMetaRowProps) {
  const { thread, subtitle, projectColor, projectPath, gitStatus, metadataBadge, search } = props;
  const surfaces = useLiveSurfaces(thread);
  const hasBackground = useThreadHasBackgroundActivity(thread.id);
  const liveSurface = surfaces.browser || surfaces.desktop || surfaces.device;
  const row = resolveMetaRow(props, liveSurface || hasBackground);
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
              worktreeIcon={props.worktreeIcon}
              query={search}
              data-testid={`thread-powerline-${thread.id}`}
            />
          )}
          <ThreadGitState thread={thread} gitStatus={gitStatus} />
        </div>
      )}
      <ThreadActivityIcons thread={thread} gitStatus={gitStatus} surfaces={surfaces} />
      {row.scratch && <ScratchBadge threadId={thread.id} />}
      {metadataBadge}
      <ThreadSnippet kind={row.snippetKind} text={row.snippetText ?? ''} search={search} />
    </div>
  );
}
