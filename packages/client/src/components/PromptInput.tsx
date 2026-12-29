import type { ImageAttachment, FollowUpMode, ThreadMode } from '@funny/shared';
import { memo, useCallback } from 'react';

import { openTool } from '@/components/workbench/workbench-controller';
import {
  usePromptInputState,
  type PromptSelection,
  type SubmitFn,
  type ThreadOverride,
} from '@/hooks/use-prompt-input-state';

import { PromptInputUI } from './PromptInputUI';

interface PromptInputProps {
  onSubmit: SubmitFn;
  onStop?: () => void;
  loading?: boolean;
  running?: boolean;
  /** What a message sent while the agent runs does (`useFollowUpMode`). */
  followUpMode?: FollowUpMode;
  placeholder?: string;
  isNewThread?: boolean;
  isScratch?: boolean;
  /** New-thread context bar content (project / repo / branch), rendered at the top of the input. */
  newThreadContextBar?: React.ReactNode;
  showBacklog?: boolean;
  projectId?: string;
  /** Mode of a thread that exists and has not started: the worktree switch shows it, locked. */
  fixedThreadMode?: ThreadMode;
  /** Mode a new thread starts in, when it is not the project's default. */
  defaultThreadMode?: 'local' | 'worktree';
  initialPrompt?: string;
  initialImages?: ImageAttachment[];
  /** Imperative ref — PromptInput writes setPrompt into it so the parent can restore text */
  setPromptRef?: React.RefObject<((text: string) => void) | null>;
  /** Imperative ref — PromptInput keeps the currently selected provider/model/mode/effort in it */
  selectionRef?: React.RefObject<PromptSelection | null>;
  /** Called when the editor content changes — reports whether it has content and the current text */
  onContentChange?: (hasContent: boolean, text: string) => void;
  /** Called when the worktree mode toggle changes */
  onWorktreeModeChange?: (enabled: boolean) => void;
  /** Called when the selected model's provider changes */
  onProviderChange?: (provider: string) => void;
  /** Override thread data (for live columns where the thread is not the activeThread) */
  threadOverride?: ThreadOverride;
}

export const PromptInput = memo(function PromptInput({
  onSubmit,
  onStop,
  loading = false,
  running = false,
  followUpMode,
  placeholder,
  isNewThread = false,
  isScratch = false,
  newThreadContextBar,
  showBacklog = false,
  projectId: propProjectId,
  fixedThreadMode,
  defaultThreadMode,
  initialPrompt: initialPromptProp,
  initialImages: initialImagesProp,
  setPromptRef,
  selectionRef,
  onContentChange,
  onWorktreeModeChange,
  onProviderChange,
  threadOverride,
}: PromptInputProps) {
  const state = usePromptInputState({
    onSubmit,
    onContentChange,
    onWorktreeModeChange,
    selectionRef,
    loading,
    running,
    isNewThread,
    propProjectId,
    fixedThreadMode,
    defaultThreadMode,
    initialPromptProp,
    threadOverride,
    onProviderChange,
  });

  const handleOpenReview = useCallback(() => {
    openTool('changes');
  }, []);

  return (
    <>
      <PromptInputUI
        onSubmit={state.wrappedOnSubmit}
        onStop={onStop}
        loading={loading}
        running={running}
        queuedCount={state.queuedCount}
        followUpMode={followUpMode}
        queuedMessages={state.queuedMessages}
        queueLoading={state.queueLoading}
        onQueueEditSave={state.handleQueueEditSave}
        onQueueDelete={state.handleQueueDelete}
        unifiedModel={state.unifiedModel}
        onUnifiedModelChange={state.setUnifiedModel}
        modelGroups={state.unifiedModelGroups}
        mode={state.mode}
        onModeChange={state.setMode}
        modes={state.modes}
        isNewThread={isNewThread}
        isScratch={isScratch}
        newThreadContextBar={newThreadContextBar}
        threadId={state.effectiveThreadId}
        projectId={state.effectiveProjectId ?? undefined}
        createWorktree={state.createWorktree}
        onCreateWorktreeChange={state.setCreateWorktree}
        worktreeModeFixed={fixedThreadMode !== undefined}
        runtime={state.runtime}
        onRuntimeChange={state.setRuntime}
        runtimeModes={state.runtimeModes}
        toolPolicy={state.toolPolicy}
        onToolPolicyChange={isNewThread ? state.setToolPolicy : undefined}
        sandboxToggle={state.sandboxToggle}
        selectedBranch={state.selectedBranch}
        followUpBranches={state.followUpBranches}
        followUpRemoteBranches={state.followUpRemoteBranches}
        followUpDefaultBranch={state.followUpDefaultBranch}
        followUpSelectedBranch={state.followUpSelectedBranch}
        onFollowUpSelectedBranchChange={state.handleFollowUpBranchChange}
        activeThreadBranch={state.activeThreadBranch ?? state.followUpCurrentBranch ?? undefined}
        activeThread={state.activeThread ?? undefined}
        onOpenReview={handleOpenReview}
        showBacklog={showBacklog}
        sendToBacklog={state.sendToBacklog}
        onSendToBacklogChange={state.setSendToBacklog}
        hasDictation={state.hasAssemblyaiKey}
        isRecording={state.isRecording}
        isTranscribing={state.isTranscribing}
        onToggleRecording={state.toggleRecording}
        onStopRecording={state.stopRecording}
        placeholder={placeholder}
        editorCwd={state.threadCwd}
        loadSkills={state.ensureSlashSkills}
        slashSkills={state.slashSkills}
        slashSkillsLoading={state.slashSkillsLoading}
        sdkSlashCommands={state.sdkSlashCommands}
        workflows={state.workflowSuggestions}
        workflowsLoading={state.workflowSuggestionsLoading}
        commandProvider={state.slashCommandProvider}
        setPromptRef={setPromptRef}
        editorRef={state.editorRef}
        editorContainerRef={state.editorContainerRef}
        messageHistory={state.messageHistory}
        initialPrompt={initialPromptProp}
        initialImages={initialImagesProp}
        attachmentsRef={state.attachmentsRef}
        onEditorChange={state.handleEditorChange}
        onEditorPaste={state.handleEditorPaste}
        onCheckoutPreflight={state.handleCheckoutPreflight}
        effort={state.effort}
        onEffortChange={state.setEffort}
        contextPct={state.contextPct}
        contextUsedTokens={state.activeThreadContextTokens}
        contextMaxTokens={state.contextMaxTokens}
        contextBreakdown={state.contextBreakdown}
        onCompact={state.effectiveThreadId ? state.handleCompact : undefined}
      />

      {state.branchSwitchDialog}
    </>
  );
});
