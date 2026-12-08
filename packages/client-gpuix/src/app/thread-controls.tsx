/** Permission card and composer controls of the selected thread. */

import type { PromptAgentSettings } from '@funny/client-core';
import {
  ComposerActionButton,
  ComposerActions,
  ComposerChip,
  ComposerContext,
  ComposerSelect,
  PromptComposer,
  PromptEditorSurface,
} from '@funny/gpuix-ui/composer';
import { Icon } from '@funny/gpuix-ui/icon';
import { eventValue, Textarea } from '@funny/gpuix-ui/input';
import { PermissionCard as UiPermissionCard } from '@funny/gpuix-ui/status-card';
import type { AgentModel, EffortLevel, PermissionMode } from '@funny/shared';
import { whilePending } from '@funny/shared/while-pending';
import { type ComponentProps, memo, useCallback, useState } from 'react';

import type { NativeApplicationServices } from '../application';
import {
  composerEffort,
  composerEffortOptions,
  composerModelOptions,
  composerModeOptions,
  composerProviderLabel,
  isEffortLevel,
  isPermissionMode,
} from '../composer-labels';
import {
  selectLastUserEffort,
  selectThreadPermission,
  selectThreadRecord,
  selectThreadRun,
  selectThreadViewerShareLevel,
} from '../thread-render-selectors';
import { NativeButton, useNativeColors, useStoreValue } from './hooks';

export const PermissionCard = memo(function PermissionCard({
  threadId,
  application,
}: {
  threadId: string;
  application: NativeApplicationServices;
}) {
  const colors = useNativeColors();
  const permission = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectThreadPermission(workspace, threadId), [threadId]),
  );
  const [pending, setPending] = useState(false);
  if (!permission) return null;
  const respond = async (decision: 'allow_once' | 'deny') => {
    if (pending || permission.status !== 'active') return;
    await whilePending(setPending, async () => {
      await application.commands.respondPermission({
        threadId,
        runId: permission.runId,
        requestId: permission.requestId,
        decision,
      });
    });
  };
  return (
    <UiPermissionCard
      testId={`permission-${permission.requestId}`}
      title={permission.status === 'active' ? 'Permission required' : 'Permission resolved'}
      detail={`${permission.toolName} · run ${permission.runId} · request ${permission.requestId}`}
      status={permission.status}
      tone="warning"
    >
      {permission.toolInput ? <code code={permission.toolInput} language="json" /> : null}
      <text style={{ color: colors.muted }}>
        Allowing this request may execute a tool with access to the current project environment.
      </text>
      <div style={{ display: 'flex', flexDirection: 'row', gap: 8 }}>
        <NativeButton
          onPress={() => {
            void respond('allow_once');
          }}
          disabled={pending || permission.status !== 'active'}
        >
          <text>Allow once</text>
        </NativeButton>
        <NativeButton
          onPress={() => {
            void respond('deny');
          }}
          disabled={pending || permission.status !== 'active'}
        >
          <text>Deny</text>
        </NativeButton>
      </div>
    </UiPermissionCard>
  );
});

type ComposerLifecycle = ComponentProps<typeof PromptComposer>['lifecycle'];

/** What the composer's selectors may change; the rest comes from the thread. */
interface ComposerChoice {
  threadId: string;
  model?: AgentModel;
  permissionMode?: PermissionMode;
  effort?: EffortLevel;
}

interface ComposerAgent {
  agent: PromptAgentSettings & { permissionMode: PermissionMode };
  modelOptions: ReturnType<typeof composerModelOptions>;
  effortOptions: ReturnType<typeof composerEffortOptions>;
  choose(patch: Omit<ComposerChoice, 'threadId'>): void;
}

/**
 * The composer's model, mode and thinking level: the thread's own until the
 * user picks one, kept per thread (the same controls follow another thread in
 * the single view). The thinking level starts from the thread's last message,
 * as the web composer's does.
 */
function useComposerAgent(application: NativeApplicationServices, threadId: string): ComposerAgent {
  const thread = useStoreValue(
    application.navigationState,
    useCallback((navigation) => selectThreadRecord(navigation, threadId), [threadId]),
  );
  const [choice, setChoice] = useState<ComposerChoice>({ threadId });
  const lastEffort = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectLastUserEffort(workspace, threadId), [threadId]),
  );
  const chosen = choice.threadId === threadId ? choice : { threadId };
  const provider = thread?.provider;
  const model = chosen.model ?? thread?.model;
  return {
    agent: {
      provider,
      model,
      permissionMode: chosen.permissionMode ?? thread?.permissionMode ?? 'autoEdit',
      effort: composerEffort(provider, model, chosen.effort ?? lastEffort),
    },
    modelOptions: composerModelOptions(provider, model),
    effortOptions: composerEffortOptions(provider, model),
    choose: (patch) => setChoice({ ...chosen, ...patch }),
  };
}

/** The run's state as the composer reads it: running, or waiting for an answer. */
function composerRunState(run: ReturnType<typeof selectThreadRun>) {
  const active = ['setting_up', 'pending', 'running'].includes(run?.status ?? '');
  const waitingRunId = run?.status === 'waiting' && run.runId ? run.runId : null;
  return { active, waitingRunId };
}

function composerLifecycle(state: {
  canSteer: boolean;
  pending: boolean;
  active: boolean;
  waiting: boolean;
}): ComposerLifecycle {
  if (!state.canSteer) return 'read-only';
  if (state.pending) return 'pending';
  if (state.active) return 'running';
  if (state.waiting) return 'waiting';
  return 'idle';
}

/** Sends the composer's text: a new prompt, or the answer that resumes a waiting run. */
function usePromptSubmit({
  agent,
  application,
  canSteer,
  onSent,
  threadId,
  waitingRunId,
}: {
  agent: PromptAgentSettings;
  application: NativeApplicationServices;
  canSteer: boolean;
  onSent(submittedContent: string): void;
  threadId: string;
  waitingRunId: string | null;
}) {
  const [pending, setPending] = useState(false);
  const submit = async (submittedContent: string) => {
    const trimmed = submittedContent.trim();
    if (!trimmed || pending || !canSteer) return;
    await whilePending(setPending, async () => {
      const ok = waitingRunId
        ? await application.commands.resumeRun({
            threadId,
            runId: waitingRunId,
            content: trimmed,
            agent,
          })
        : await application.commands.submitPrompt({
            threadId,
            content: trimmed,
            agent,
            optimisticMessage: {
              id: `native-${crypto.randomUUID()}`,
              threadId,
              role: 'user',
              content: trimmed,
              timestamp: new Date().toISOString(),
            },
          });
      if (ok) onSent(submittedContent);
    });
  };
  return { pending, submit };
}

/** The model, thinking level and mode selectors, and the "Waiting" chip. */
function ComposerAgentSelects({
  canSteer,
  composer,
  waiting,
}: {
  canSteer: boolean;
  composer: ComposerAgent;
  waiting: boolean;
}) {
  const { agent, choose, effortOptions, modelOptions } = composer;
  return (
    <ComposerContext style={{ flexShrink: 1, minWidth: 0, gap: 4 }}>
      {agent.model && modelOptions.length > 0 ? (
        <ComposerSelect
          testId="prompt-model"
          prefix={composerProviderLabel(agent.provider) ?? undefined}
          value={agent.model}
          items={modelOptions}
          disabled={!canSteer}
          onValueChange={(value) => {
            const model = modelOptions.find((option) => option.value === value)?.value;
            if (model) choose({ model });
          }}
        />
      ) : null}
      {agent.effort && effortOptions.length > 0 ? (
        <ComposerSelect
          testId="prompt-effort"
          value={agent.effort}
          items={effortOptions}
          disabled={!canSteer}
          onValueChange={(value) => {
            if (isEffortLevel(value)) choose({ effort: value });
          }}
        />
      ) : null}
      <ComposerSelect
        testId="prompt-mode"
        value={agent.permissionMode}
        items={composerModeOptions()}
        disabled={!canSteer}
        onValueChange={(value) => {
          if (isPermissionMode(value)) choose({ permissionMode: value });
        }}
      />
      {waiting ? (
        <ComposerChip testId="prompt-waiting" parts={[{ text: 'Waiting', muted: true }]} />
      ) : null}
    </ComposerContext>
  );
}

/** Stop while the agent runs and nothing is typed; send (or answer and resume) otherwise. */
function ComposerPrimaryAction({
  application,
  canSend,
  showStop,
  threadId,
  waiting,
  onSubmit,
}: {
  application: NativeApplicationServices;
  canSend: boolean;
  showStop: boolean;
  threadId: string;
  waiting: boolean;
  onSubmit(): void;
}) {
  const colors = useNativeColors();
  return (
    <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      {showStop ? (
        <ComposerActionButton
          testId="run-stop"
          label="Stop agent"
          tone="stop"
          icon={<Icon name="stop" size={14} color={colors.text} />}
          onPress={() => void application.commands.stopRun(threadId)}
          disabled={application.commands.isStopPending(threadId)}
        />
      ) : (
        <ComposerActionButton
          testId="prompt-submit"
          label={waiting ? 'Respond and resume' : 'Send message'}
          icon={<Icon name="send" size={14} color={colors.background} />}
          onPress={onSubmit}
          disabled={!canSend}
        />
      )}
    </div>
  );
}

export const ThreadControls = memo(function ThreadControls({
  threadId,
  application,
}: {
  threadId: string;
  application: NativeApplicationServices;
}) {
  const colors = useNativeColors();
  const run = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectThreadRun(workspace, threadId), [threadId]),
  );
  const viewerShareLevel = useStoreValue(
    application.navigationState,
    useCallback((navigation) => selectThreadViewerShareLevel(navigation, threadId), [threadId]),
  );
  const [content, setContent] = useState('');
  const composer = useComposerAgent(application, threadId);
  const canSteer = !viewerShareLevel || viewerShareLevel === 'steer';
  const { active, waitingRunId } = composerRunState(run);
  const waiting = waitingRunId !== null;
  const { pending, submit } = usePromptSubmit({
    agent: composer.agent,
    application,
    canSteer,
    onSent: (submittedContent) =>
      setContent((current) => (current === submittedContent ? '' : current)),
    threadId,
    waitingRunId,
  });
  const hasContent = content.trim().length > 0;
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexShrink: 0,
        gap: 8,
        paddingTop: 8,
        paddingBottom: 16,
        paddingLeft: 16,
        paddingRight: 16,
        backgroundColor: colors.background,
      }}
    >
      <div style={{ width: '100%', maxWidth: 768, alignSelf: 'center' }}>
        <PermissionCard threadId={threadId} application={application} />
      </div>
      <PromptComposer lifecycle={composerLifecycle({ canSteer, pending, active, waiting })}>
        <PromptEditorSurface>
          <Textarea
            testId="thread-prompt"
            value={content}
            placeholder={canSteer ? 'Send a message…' : 'This shared thread is read-only'}
            readOnly={!canSteer}
            // The web editor: 14px text, at least 60px (3 lines) tall.
            minRows={3}
            maxRows={7}
            style={{
              backgroundColor: 'transparent',
              borderWidth: 0,
              padding: 0,
              fontSize: 14,
            }}
            onValueChange={setContent}
            onSubmit={(event) => void submit(eventValue(event))}
          />
        </PromptEditorSurface>
        <ComposerActions>
          <ComposerAgentSelects canSteer={canSteer} composer={composer} waiting={waiting} />
          <ComposerPrimaryAction
            application={application}
            canSend={canSteer && !pending && hasContent}
            showStop={active && !hasContent}
            threadId={threadId}
            waiting={waiting}
            onSubmit={() => void submit(content)}
          />
        </ComposerActions>
      </PromptComposer>
    </div>
  );
});
