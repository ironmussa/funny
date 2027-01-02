import type {
  Job,
  WSStartupData,
  PendingPermissionRequest,
  PermissionApprovalCapability,
  PermissionDecision,
  PermissionRecoveryReason,
  WaitingReason,
} from '@funny/shared';
import type { TFunction } from 'i18next';
import { Clock } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

import type { PromptSelection } from '@/hooks/prompt-input-types';
import { CONTINUE_PROMPT } from '@/lib/render-items';
import { cn } from '@/lib/utils';
import { useAgentActivity } from '@/stores/agent-activity-store';
import { type AgentStartupStep, useAgentStartup } from '@/stores/agent-startup-store';
import { useTurnOpen } from '@/stores/open-turn-store';
import { useRunnerStatusStore } from '@/stores/runner-status-store';

import { ThreadRunRecovery, useRecoveryContinues } from '../automation-recovery/RunRecoveryCard';
import { TOOL_CARD_TONE } from '../tool-cards/ToolCardHeaderParts';
import { agentActivityLabel } from './agent-activity-label';
import { AgentResultCard, AgentInterruptedCard, AgentStoppedCard } from './AgentStatusCards';
import { AgentWorkingIndicator, useElapsedMs } from './AgentWorkingIndicator';
import { useRunningThreadJobs } from './CommandWaiting';
import { formatDuration } from './format-duration';
import { useTurnOutcome } from './use-turn-outcome';
import {
  CodexSdkApprovalUnavailableCard,
  PermissionContinuationLostCard,
  WaitingActions,
  PermissionApprovalCard,
  ProviderErrorCard,
} from './WaitingCards';

interface MessageStreamStatusTailProps {
  status: string;
  completedAt?: string | null;
  /** Timestamp of the latest user message — start of the run being summarized. */
  turnStartedAt?: string | null;
  /** Latest user message id — its turn's hover reveals the completion card. */
  turnId?: string;
  copyThreadId?: string;
  waitingReason?: WaitingReason;
  pendingPermission?: { toolName: string; toolInput?: string };
  pendingPermissionRequest?: PendingPermissionRequest;
  permissionApprovalCapability?: PermissionApprovalCapability;
  permissionRecoveryReason?: PermissionRecoveryReason;
  isRunning: boolean;
  isExternal: boolean;
  compact: boolean;
  resultInfo?: {
    status: 'completed' | 'failed';
    cost: number;
    duration: number;
    error?: string;
  };
  model: string;
  permissionMode: string;
  effort?: string;
  promptSelectionRef?: RefObject<PromptSelection | null>;
  t: TFunction;
  onSend: (
    prompt: string,
    opts: { provider?: string; model: string; mode: string; effort?: string },
  ) => void;
  onPermissionApprove: () => void;
  onPermissionAlwaysAllow: () => void;
  onPermissionDeny: () => void;
  onPermissionDecision?: (requestId: string, decision: PermissionDecision) => Promise<void> | void;
}

/** A hook has to run this long before the label says how long it has run. */
const HOOK_WAIT_SHOWN_MS = 1000;

/**
 * What the agent's start is doing, worded for the working indicator. With
 * `hookWaitMs`, how long the oldest hook still running has run: the SDK names
 * no hook, so the label says how long, never which one.
 */
function startupLabel(step: WSStartupData, t: TFunction, hookWaitMs?: number): string {
  if (step.phase !== 'hooks') return t(`thread.startup.${step.phase}`);
  return hooksLabel(step, t, hookWaitMs);
}

/** The hooks step: how many ran, and how long the oldest still running has run. */
function hooksLabel(step: WSStartupData, t: TFunction, hookWaitMs?: number): string {
  const counts = {
    event: step.hookEvent ?? '',
    done: step.hooksDone ?? 0,
    total: step.hooksTotal ?? 0,
  };
  if (hookWaitMs === undefined || hookWaitMs < HOOK_WAIT_SHOWN_MS) {
    return t('thread.startup.hooks', counts);
  }
  return t('thread.startup.hooksRunning', { ...counts, duration: formatDuration(hookWaitMs, t) });
}

/** The start step's label, counting the oldest running hook's time every second. */
function StartupStepLabel({ step, t }: { step: AgentStartupStep; t: TFunction }) {
  const since = step.hookRunningSince;
  const elapsed = useElapsedMs(since === undefined ? null : new Date(since).toISOString());
  return <>{startupLabel(step, t, since === undefined ? undefined : elapsed)}</>;
}

/** When the oldest of these jobs started (ISO strings sort by time). */
function oldestStart(jobs: readonly Job[]): string | undefined {
  return jobs.map((job) => job.startedAt).sort()[0];
}

/** The working indicator's label: reconnecting, what the model produces, the start step, or none (just working). */
function useWorkingLabel(isRunning: boolean, copyThreadId: string | undefined, t: TFunction) {
  // The runner dropped mid-turn: it resumes the turn on its own once it is back.
  const runnerOffline = useRunnerStatusStore((s) => s.status === 'offline');
  // Until the agent's first answer, the step its start is on (agent:startup).
  const startup = useAgentStartup(isRunning ? copyThreadId : undefined);
  // What the model is producing now (agent:activity), between its messages.
  const activity = useAgentActivity(isRunning ? copyThreadId : undefined);
  if (runnerOffline) return t('thread.reconnectingRunner');
  if (activity) return agentActivityLabel(activity, t);
  if (startup) return <StartupStepLabel step={startup} t={t} />;
  return undefined;
}

function RunningExternally({ t }: { t: TFunction }) {
  return (
    <StatusBlock className={cn('flex items-center gap-2.5 py-1 text-sm', TOOL_CARD_TONE)}>
      <div className="flex items-center gap-1">
        <span className="bg-muted-foreground/60 inline-block size-1.5 rounded-full" />
        <span className="bg-muted-foreground/60 inline-block size-1.5 rounded-full" />
        <span className="bg-muted-foreground/60 inline-block size-1.5 rounded-full" />
      </div>
      <span>{t('thread.runningExternally', 'Running externally...')}</span>
    </StatusBlock>
  );
}

type EndedStatusProps = Pick<
  MessageStreamStatusTailProps,
  | 'status'
  | 'isRunning'
  | 'compact'
  | 'resultInfo'
  | 'completedAt'
  | 'turnStartedAt'
  | 'turnId'
  | 'copyThreadId'
> & { waitsForJob: boolean; sendContinue: () => void };

type EndedResultProps = Pick<
  EndedStatusProps,
  'compact' | 'completedAt' | 'turnStartedAt' | 'turnId' | 'copyThreadId' | 'sendContinue'
> & { resultInfo: NonNullable<EndedStatusProps['resultInfo']> };

/** The card of a turn that ran to its end, completed or failed. */
function EndedResult({
  resultInfo,
  compact,
  completedAt,
  turnStartedAt,
  turnId,
  copyThreadId,
  sendContinue,
}: EndedResultProps) {
  // The thread's row says that it failed, not why: the reason is the one its
  // last turn recorded, or the live one until that arrives.
  const recordedError = useTurnOutcome(copyThreadId, turnId)?.error;
  const failed = resultInfo.status === 'failed';
  return (
    <StatusBlock sectionId={turnId}>
      {/* A completed line sits 4px under what it closes, as in the list
          (`TurnEndBar`), whatever gap the stack puts between its blocks. */}
      <div className={cn(resultInfo.status === 'completed' && (compact ? '-mt-1' : '-mt-3'))}>
        <AgentResultCard
          status={resultInfo.status}
          revealForSection={turnId}
          startedAt={turnStartedAt}
          completedAt={completedAt}
          copyThreadId={copyThreadId}
          cost={resultInfo.cost}
          duration={resultInfo.duration}
          error={failed ? (recordedError ?? resultInfo.error) : undefined}
          onContinue={failed ? sendContinue : undefined}
        />
      </div>
    </StatusBlock>
  );
}

/** How the last turn ended: its result, or the interrupted / stopped card. */
function EndedStatus({
  status,
  isRunning,
  compact,
  resultInfo,
  completedAt,
  turnStartedAt,
  turnId,
  copyThreadId,
  waitsForJob,
  sendContinue,
}: EndedStatusProps) {
  const recoveryContinues = useRecoveryContinues(copyThreadId);
  return (
    <>
      {resultInfo &&
        !isRunning &&
        !waitsForJob &&
        status !== 'stopped' &&
        status !== 'interrupted' && (
          <EndedResult
            resultInfo={resultInfo}
            compact={compact}
            completedAt={completedAt}
            turnStartedAt={turnStartedAt}
            turnId={turnId}
            copyThreadId={copyThreadId}
            sendContinue={sendContinue}
          />
        )}

      {status === 'interrupted' && (
        <StatusBlock>
          <AgentInterruptedCard
            onContinue={recoveryContinues ? undefined : sendContinue}
            startedAt={turnStartedAt}
            completedAt={completedAt}
            copyThreadId={copyThreadId}
          />
        </StatusBlock>
      )}

      {status === 'stopped' && (
        <StatusBlock>
          <AgentStoppedCard
            onContinue={sendContinue}
            startedAt={turnStartedAt}
            completedAt={completedAt}
            copyThreadId={copyThreadId}
          />
        </StatusBlock>
      )}
    </>
  );
}

/**
 * Prefer the composer's live selection over the thread's last-used model/mode
 * when continuing or retrying, so switching models in PromptInput after a
 * limit or error takes effect immediately.
 */
function resolveSendOpts(
  promptSelectionRef: RefObject<PromptSelection | null> | undefined,
  fallback: { model: string; mode: string; effort?: string },
) {
  const selected = promptSelectionRef?.current;
  if (selected) {
    return {
      provider: selected.provider,
      model: selected.model,
      mode: selected.mode,
      effort: selected.effort,
    };
  }
  return fallback;
}

export function MessageStreamStatusTail(props: MessageStreamStatusTailProps) {
  const {
    status,
    isRunning,
    isExternal,
    compact,
    turnStartedAt,
    copyThreadId,
    model,
    permissionMode,
    effort,
    promptSelectionRef,
    t,
    onSend,
  } = props;
  const sendContinue = () =>
    onSend(
      CONTINUE_PROMPT,
      resolveSendOpts(promptSelectionRef, { model, mode: permissionMode, effort }),
    );
  // A turn that ended with a background job running is not the end of the run:
  // the thread is still working (it waits for the command, and a follow-up waits
  // with it), so it shows the agent working instead of the result; the command's card is
  // pinned above the composer (`ThreadCommandsDock`).
  // The runner stores such a thread as `running` (openspec
  // `thread-running-while-command-holds`), like a thread whose turn is still
  // open; while a turn is open the working line is the only one
  // (`open-turn-store`).
  const waitingJobs = useRunningThreadJobs(copyThreadId);
  const turnOpen = useTurnOpen(copyThreadId);
  const waitsForJob = waitingJobs.length > 0 && !(isRunning && turnOpen);
  // Waiting on commands, the work started with the oldest of them, not with the
  // latest user message (which may be long before, or after, the command).
  const workingSince = waitsForJob ? oldestStart(waitingJobs) : turnStartedAt;
  const workingLabel = useWorkingLabel(isRunning, copyThreadId, t);

  return (
    <>
      {isRunning && !isExternal && (
        <AgentWorkingIndicator label={workingLabel} startedAt={workingSince} compact={compact} />
      )}

      {isRunning && isExternal && <RunningExternally t={t} />}

      {status === 'waiting' && <WaitingStatus {...props} />}

      <EndedStatus {...props} waitsForJob={waitsForJob} sendContinue={sendContinue} />

      {!isRunning && !waitsForJob && status !== 'waiting' && (
        <ThreadRunRecovery
          threadId={copyThreadId}
          onContinue={status === 'interrupted' ? sendContinue : undefined}
        />
      )}
    </>
  );
}

type WaitingStatusProps = Pick<
  MessageStreamStatusTailProps,
  | 'waitingReason'
  | 'pendingPermission'
  | 'pendingPermissionRequest'
  | 'permissionApprovalCapability'
  | 'permissionRecoveryReason'
  | 't'
  | 'onSend'
  | 'model'
  | 'permissionMode'
  | 'promptSelectionRef'
  | 'onPermissionDecision'
  | 'onPermissionApprove'
  | 'onPermissionAlwaysAllow'
  | 'onPermissionDeny'
>;

function WaitingStatus(props: WaitingStatusProps) {
  const {
    waitingReason,
    permissionRecoveryReason,
    t,
    onSend,
    model,
    permissionMode,
    promptSelectionRef,
  } = props;
  const sendWithMode = (text: string) =>
    onSend(text, resolveSendOpts(promptSelectionRef, { model, mode: permissionMode }));
  return (
    <>
      {waitingReason === 'question' && (
        <StatusBlock className="text-status-warning/80 flex items-center gap-2 text-xs">
          <Clock className="text-status-warning size-3.5" />
          {t('thread.waitingForResponse')}
        </StatusBlock>
      )}

      {permissionRecoveryReason === 'runner_lost' && (
        <StatusBlock>
          <PermissionContinuationLostCard />
        </StatusBlock>
      )}
      {waitingReason === 'permission' && <WaitingPermissions {...props} />}

      {waitingReason === 'provider_error' && permissionRecoveryReason !== 'runner_lost' && (
        <StatusBlock>
          <ProviderErrorCard onSend={sendWithMode} />
        </StatusBlock>
      )}

      {!waitingReason && (
        <StatusBlock>
          <WaitingActions onSend={sendWithMode} />
        </StatusBlock>
      )}
    </>
  );
}

function StatusBlock({
  className,
  sectionId,
  children,
}: {
  className?: string;
  /** Marks the block as part of a turn so hovering it keeps that turn's bar shown. */
  sectionId?: string;
  children: ReactNode;
}) {
  return (
    <div className={className} data-turn-section={sectionId}>
      {children}
    </div>
  );
}

function StructuredApproval({
  request,
  onDecision,
}: {
  request: PendingPermissionRequest;
  onDecision: MessageStreamStatusTailProps['onPermissionDecision'];
}) {
  return (
    <StatusBlock>
      <PermissionApprovalCard
        toolName={request.toolName}
        toolInput={request.toolInput}
        onApprove={() => onDecision?.(request.requestId, 'allow_once')}
        onAlwaysAllow={
          request.canAlwaysAllow ? () => onDecision?.(request.requestId, 'allow_always') : undefined
        }
        onDeny={request.canDeny ? () => onDecision?.(request.requestId, 'deny') : undefined}
      />
    </StatusBlock>
  );
}

function WaitingPermissions({
  pendingPermission,
  pendingPermissionRequest,
  permissionApprovalCapability,
  permissionRecoveryReason,
  onPermissionDecision,
  onPermissionApprove,
  onPermissionAlwaysAllow,
  onPermissionDeny,
}: Pick<
  WaitingStatusProps,
  | 'pendingPermission'
  | 'pendingPermissionRequest'
  | 'permissionApprovalCapability'
  | 'permissionRecoveryReason'
  | 'onPermissionDecision'
  | 'onPermissionApprove'
  | 'onPermissionAlwaysAllow'
  | 'onPermissionDeny'
>) {
  return (
    <>
      {pendingPermissionRequest && permissionApprovalCapability?.kind === 'structured' && (
        <StructuredApproval request={pendingPermissionRequest} onDecision={onPermissionDecision} />
      )}

      {approvalUnavailable(permissionRecoveryReason, permissionApprovalCapability) && (
        <StatusBlock>
          <CodexSdkApprovalUnavailableCard />
        </StatusBlock>
      )}

      {pendingPermission &&
        permissionApprovalCapability?.kind !== 'unavailable' &&
        !pendingPermissionRequest && (
          <StatusBlock>
            <PermissionApprovalCard
              toolName={pendingPermission.toolName}
              toolInput={pendingPermission.toolInput}
              onApprove={onPermissionApprove}
              onAlwaysAllow={onPermissionAlwaysAllow}
              onDeny={onPermissionDeny}
            />
          </StatusBlock>
        )}
    </>
  );
}

function approvalUnavailable(
  recovery: PermissionRecoveryReason | undefined,
  capability: PermissionApprovalCapability | undefined,
) {
  return recovery !== 'runner_lost' && capability?.kind === 'unavailable';
}
