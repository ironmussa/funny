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
import { memo, useCallback, useState } from 'react';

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
  const thread = useStoreValue(
    application.navigationState,
    useCallback((navigation) => selectThreadRecord(navigation, threadId), [threadId]),
  );
  const [content, setContent] = useState('');
  // The composer's model and mode: the thread's own until the user picks one,
  // kept per thread (the same controls follow another thread in the single view).
  const [choice, setChoice] = useState<{
    threadId: string;
    model?: AgentModel;
    permissionMode?: PermissionMode;
    effort?: EffortLevel;
  }>({ threadId });
  const chosen = choice.threadId === threadId ? choice : { threadId };
  const selectedModel = chosen.model ?? thread?.model;
  const selectedMode = chosen.permissionMode ?? thread?.permissionMode ?? 'autoEdit';
  // The thinking level starts from the thread's last message, as the web composer's does.
  const lastEffort = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectLastUserEffort(workspace, threadId), [threadId]),
  );
  const effortOptions = composerEffortOptions(thread?.provider, selectedModel);
  const selectedEffort = composerEffort(
    thread?.provider,
    selectedModel,
    chosen.effort ?? lastEffort,
  );
  const modelOptions = composerModelOptions(thread?.provider, selectedModel);
  const agent: PromptAgentSettings = {
    provider: thread?.provider,
    model: selectedModel,
    permissionMode: selectedMode,
    effort: selectedEffort,
  };
  const [pending, setPending] = useState(false);
  const canSteer = !viewerShareLevel || viewerShareLevel === 'steer';
  const active = ['setting_up', 'pending', 'running'].includes(run?.status ?? '');
  const waitingRunId = run?.status === 'waiting' && run.runId ? run.runId : null;
  const waiting = waitingRunId !== null;
  const lifecycle = !canSteer
    ? 'read-only'
    : pending
      ? 'pending'
      : active
        ? 'running'
        : waiting
          ? 'waiting'
          : 'idle';
  const submit = async (submittedContent = content) => {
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
      if (ok) {
        setContent((current) => (current === submittedContent ? '' : current));
      }
    });
  };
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
      <PromptComposer lifecycle={lifecycle}>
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
          <ComposerContext style={{ flexShrink: 1, minWidth: 0, gap: 4 }}>
            {selectedModel && modelOptions.length > 0 ? (
              <ComposerSelect
                testId="prompt-model"
                prefix={composerProviderLabel(thread?.provider) ?? undefined}
                value={selectedModel}
                items={modelOptions}
                disabled={!canSteer}
                onValueChange={(value) => {
                  const model = modelOptions.find((option) => option.value === value)?.value;
                  if (model) setChoice({ ...chosen, model });
                }}
              />
            ) : null}
            {selectedEffort && effortOptions.length > 0 ? (
              <ComposerSelect
                testId="prompt-effort"
                value={selectedEffort}
                items={effortOptions}
                disabled={!canSteer}
                onValueChange={(value) => {
                  if (isEffortLevel(value)) setChoice({ ...chosen, effort: value });
                }}
              />
            ) : null}
            <ComposerSelect
              testId="prompt-mode"
              value={selectedMode}
              items={composerModeOptions()}
              disabled={!canSteer}
              onValueChange={(value) => {
                if (isPermissionMode(value)) setChoice({ ...chosen, permissionMode: value });
              }}
            />
            {waiting ? (
              <ComposerChip testId="prompt-waiting" parts={[{ text: 'Waiting', muted: true }]} />
            ) : null}
          </ComposerContext>
          <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {active && !content.trim() ? (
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
                onPress={() => void submit()}
                disabled={!canSteer || pending || !content.trim()}
              />
            )}
          </div>
        </ComposerActions>
      </PromptComposer>
    </div>
  );
});
