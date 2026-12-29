import type { GitStatusInfo, Thread } from '@funny/shared';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import { Boxes } from 'lucide-react';
import { lazy, Suspense, useMemo, useState, type ReactElement } from 'react';

import { GithubConnectNotice } from '@/components/github-connect/GithubConnectNotice';
import { ToolPolicySelect } from '@/components/prompt-input/ToolPolicySelect';
import { ModeSelect } from '@/components/PromptSelectors';
import { FactoryRunIndicator } from '@/components/thread/FactoryRunIndicator';
import { ProjectSegmentMenu } from '@/components/thread/ProjectSegmentMenu';
import { ThreadPowerline } from '@/components/ThreadPowerline';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { openTool } from '@/components/workbench/workbench-controller';
import { useOpenThreadGitStatus } from '@/data/git/hooks';
import { useProjectById } from '@/data/projects/hooks';
import { useProjectExternalRunner } from '@/data/runner/hooks';
import { useIsMobile } from '@/hooks/use-mobile';
import type { SandboxToggle } from '@/hooks/use-prompt-model-state';
import { useThreadById } from '@/lib/thread-selectors';
import { canShowPowerline, isFactoryThread } from '@/lib/thread-variant';
import { resolveThreadBranch } from '@/lib/utils';

// Loaded on its first open: it carries the diff viewer.
const BranchUncommittedDialog = lazy(() =>
  import('@/components/commit-history/BranchUncommittedDialog').then((m) => ({
    default: m.BranchUncommittedDialog,
  })),
);

export interface RuntimeMode {
  value: string;
  label: string;
}

export interface PromptFooterBarProps {
  isNewThread: boolean;
  /** Runtime choices for a new thread; the selector shows when there is more than one. */
  runtimeModes: RuntimeMode[];
  runtime: string;
  onRuntimeChange: (v: string) => void;
  /** The project's sandbox on/off toggle; absent when the project has none. */
  sandboxToggle?: SandboxToggle | null;
  /** A new thread's tool policy and its setter; no selector without the setter. */
  toolPolicy?: ToolPolicyId;
  onToolPolicyChange?: (policy: ToolPolicyId) => void;
  /** The provider chosen for the new thread: it decides which policies are offered. */
  provider?: string;
  /** The open thread (follow-up only): its powerline, and a factory thread's run. */
  activeThread?: Thread;
}

const SANDBOX_VALUE = 'sandbox';

/**
 * Local (or remote) vs. the project's sandbox, as one switch. Only the sandbox
 * configured for the project is offered, never every connection.
 */
function RuntimeSwitch({
  modes,
  runtime,
  onRuntimeChange,
  toggle,
}: {
  modes: RuntimeMode[];
  runtime: string;
  onRuntimeChange: (v: string) => void;
  toggle: SandboxToggle;
}) {
  const value = toggle.enabled ? SANDBOX_VALUE : runtime;
  const onValueChange = ([next]: string[]) => {
    // Clicking the selected item would clear a single ToggleGroup: keep it.
    if (!next || next === value) return;
    if (next === SANDBOX_VALUE) {
      toggle.setEnabled(true);
      return;
    }
    toggle.setEnabled(false);
    onRuntimeChange(next);
  };
  const itemClass = '[&_svg]:size-3.5';
  return (
    <ToggleGroup
      size="xs"
      segmented
      value={[value]}
      onValueChange={onValueChange}
      className="shrink-0"
      data-testid="prompt-runtime-switch"
    >
      {modes.map((m) => (
        <ToggleGroupItem
          key={m.value}
          value={m.value}
          className={itemClass}
          data-testid={`prompt-runtime-switch-${m.value}`}
        >
          {m.label}
        </ToggleGroupItem>
      ))}
      <ToggleGroupItem
        value={SANDBOX_VALUE}
        aria-label={`Sandbox · ${toggle.label}`}
        className={itemClass}
        data-testid="prompt-sandbox-toggle"
      >
        <Boxes />
        {`Sandbox · ${toggle.label}`}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/**
 * A follow-up's footer: the thread's powerline (project, branch or worktree,
 * uncommitted changes, PR) and a factory thread's run. Read live, since the
 * thread passed in is a load-time snapshot.
 */
function FollowUpFooter({ thread: snapshot }: { thread: Thread }) {
  const thread = useThreadById(snapshot.id) ?? snapshot;
  const showPowerline = canShowPowerline(thread);
  const showFactoryRun = !!thread.projectId && isFactoryThread(thread);
  if (!showPowerline && !showFactoryRun) return null;
  return (
    <div className="no-scrollbar phone:mt-0 mt-1.5 flex min-h-6 items-center gap-2 overflow-x-auto px-2">
      {showPowerline && <FooterPowerline thread={thread} />}
      {showFactoryRun && <FactoryRunIndicator projectId={thread.projectId} threadId={thread.id} />}
    </div>
  );
}

/**
 * The thread's powerline in the footer, with its project and live git status.
 * Its uncommitted changes chip opens them in the dialog the History graph's
 * chip opens, for the thread's own checkout; on a phone, where that dialog does
 * not fit, in the full-screen review.
 */
function FooterPowerline({ thread }: { thread: Thread }) {
  const project = useProjectById(thread.projectId || undefined);
  const projectRunner = useProjectExternalRunner(project);
  const gitStatus = useOpenThreadGitStatus(thread.id);
  const isMobile = useIsMobile();
  const [diffOpen, setDiffOpen] = useState(false);
  const projectId = project?.id;
  const projectPath = project?.path;
  const renderProjectMenu = useMemo(
    () =>
      projectId
        ? (trigger: ReactElement) => (
            <ProjectSegmentMenu trigger={trigger} projectId={projectId} projectPath={projectPath} />
          )
        : undefined,
    [projectId, projectPath],
  );
  return (
    <>
      <ThreadPowerline
        thread={thread}
        projectName={project?.name}
        projectColor={project?.color}
        projectTooltip={projectPath}
        projectRunner={projectRunner}
        renderProjectMenu={renderProjectMenu}
        gitStatus={gitStatus}
        onDiffClick={() => (isMobile ? openTool('changes') : setDiffOpen(true))}
        sharedBranch
        prBadgeTestId="prompt-powerline-pr"
        data-testid="prompt-powerline"
      />
      {diffOpen && gitStatus && (
        <FooterUncommittedDialog
          thread={thread}
          projectPath={projectPath}
          gitStatus={gitStatus}
          onClose={() => setDiffOpen(false)}
        />
      )}
    </>
  );
}

/** The thread checkout's uncommitted changes, as the History graph's chip shows them. */
function FooterUncommittedDialog({
  thread,
  projectPath,
  gitStatus,
  onClose,
}: {
  thread: Thread;
  projectPath: string | undefined;
  gitStatus: GitStatusInfo;
  onClose: () => void;
}) {
  return (
    <Suspense fallback={null}>
      <BranchUncommittedDialog
        stats={{
          branch: resolveThreadBranch(thread) ?? '',
          worktreePath: thread.worktreePath ?? projectPath ?? '',
          isCurrent: true,
          filesChanged: gitStatus.dirtyFileCount,
          linesAdded: gitStatus.linesAdded,
          linesDeleted: gitStatus.linesDeleted,
        }}
        effectiveThreadId={thread.id}
        projectModeId={null}
        onClose={onClose}
      />
    </Suspense>
  );
}

/** A new thread's runtime: the sandbox switch where the project has one, else the mode select. */
function RuntimeChoice(props: PromptFooterBarProps) {
  if (props.sandboxToggle) {
    return (
      <RuntimeSwitch
        modes={props.runtimeModes}
        runtime={props.runtime}
        onRuntimeChange={props.onRuntimeChange}
        toggle={props.sandboxToggle}
      />
    );
  }
  return (
    <ModeSelect value={props.runtime} onChange={props.onRuntimeChange} modes={props.runtimeModes} />
  );
}

/** The thread will run in a sandbox, which works on the project's repository. */
function SandboxGithubNotice({ toggle }: { toggle?: SandboxToggle | null }) {
  if (!toggle?.enabled) return null;
  return <GithubConnectNotice projectId={toggle.projectId} className="mx-2 mt-1.5" />;
}

/** A new thread's footer: where it runs, what its agent may use, and the GitHub access a sandbox lacks. */
function NewThreadFooter(props: PromptFooterBarProps) {
  const hasRuntimeChoice = !!props.sandboxToggle || props.runtimeModes.length > 1;
  if (!hasRuntimeChoice && !props.onToolPolicyChange) return null;
  return (
    <>
      <SandboxGithubNotice toggle={props.sandboxToggle} />
      <div className="mt-1.5 flex min-h-6 items-center gap-2 px-2">
        <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {hasRuntimeChoice && <RuntimeChoice {...props} />}
          {props.onToolPolicyChange && (
            <ToolPolicySelect
              value={props.toolPolicy ?? 'default'}
              onChange={props.onToolPolicyChange}
              context={{ provider: props.provider, runtime: props.runtime }}
            />
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Bottom bar, OUTSIDE the bordered prompt box: a new thread's runtime choice
 * and tool policy,
 * or a follow-up's powerline (the thread's own project and branch, never the
 * global selection's) and a factory thread's run. The context ring is in the
 * toolbar, beside the attach button. Skipped entirely when it would be empty,
 * so the box stays tight against whatever follows (MCP list).
 */
export function PromptFooterBar(props: PromptFooterBarProps) {
  if (props.isNewThread) return <NewThreadFooter {...props} />;
  if (!props.activeThread) return null;
  return <FollowUpFooter thread={props.activeThread} />;
}
