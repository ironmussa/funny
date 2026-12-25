import type {
  ContextBreakdown,
  FollowUpMode,
  ImageAttachment,
  QueuedMessage,
  Thread,
} from '@funny/shared';
import { DEFAULT_FOLLOW_UP_MODE, followUpNeverCutsTurn } from '@funny/shared/models';
import type { ToolPolicyId } from '@funny/shared/tool-policy';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ContextUsageRing } from '@/components/thread/ContextUsageRing';
import { useCodexCommands } from '@/hooks/use-codex-commands';
import type { SandboxToggle } from '@/hooks/use-prompt-model-state';
import { toLightboxImages } from '@/lib/image-attachment-url';
import { useThreadById } from '@/lib/thread-selectors';

import { ImageLightbox } from './ImageLightbox';
import type { PromptEditorHandle, PromptSlashResource } from './prompt-editor/PromptEditor';
import { PromptEditor } from './prompt-editor/PromptEditor';
import { ImagePreviews, TextFilePreviews } from './prompt-input/AttachmentPreviews';
import {
  CompactConfirmDialog,
  PromptBox,
  PromptContextBar,
  PromptInputFrame,
  ProviderSetupPrompt,
} from './prompt-input/PromptChrome';
import { PromptFooterBar, type RuntimeMode } from './prompt-input/PromptFooterBar';
import { PromptToolbar } from './prompt-input/PromptToolbar';
import { QueueIndicator } from './prompt-input/QueueIndicator';
import { SharedTemplateNotice } from './prompt-input/SharedTemplateNotice';
import { TemplateVariableInputs } from './prompt-input/TemplateVariableInputs';
import { useMessageHistory } from './prompt-input/use-message-history';
import {
  usePromptAttachments,
  type PromptAttachmentsHandle,
} from './prompt-input/use-prompt-attachments';
import { usePromptDrop } from './prompt-input/use-prompt-drop';
import {
  useLightbox,
  usePromptDialogs,
  usePromptEditorBindings,
  useSelectorHandlers,
} from './prompt-input/use-prompt-editor-bindings';
import { usePromptSubmit, type PromptOnSubmit } from './prompt-input/use-prompt-submit';
import { usePromptTemplate } from './prompt-input/use-prompt-template';
import { useQueueEditing } from './prompt-input/use-queue-editing';
import type { ModelSelectGroup } from './PromptSelectors';
export { ModelSelect, type ModelSelectGroup } from './PromptSelectors';

// ── Props ────────────────────────────────────────────────────────

export interface PromptInputUIProps {
  // ── Submission ──
  onSubmit: PromptOnSubmit;
  onStop?: () => void;
  loading?: boolean;
  running?: boolean;

  // ── Queue ──
  queuedCount?: number;
  /** What a message sent while the agent runs does. */
  followUpMode?: FollowUpMode;
  queuedMessages?: QueuedMessage[];
  queueLoading?: boolean;
  onQueueEditSave?: (messageId: string, content: string) => void;
  onQueueDelete?: (messageId: string) => void;

  // ── Mode / Model selectors ──
  unifiedModel: string;
  onUnifiedModelChange: (v: string) => void;
  modelGroups: ModelSelectGroup[];
  mode: string;
  onModeChange: (v: string) => void;
  modes: { value: string; label: string }[];

  // ── Thread context ──
  isNewThread?: boolean;
  /** Scratch threads can't use worktrees — hides the worktree toggle. */
  isScratch?: boolean;
  /**
   * New-thread context bar content (project / repo / branch picker), rendered at
   * the top of the prompt input — next to the worktree switch. Built by the
   * caller so the prompt input stays agnostic of repo/branch data sources.
   */
  newThreadContextBar?: React.ReactNode;
  /** Thread ID (set for follow-up messages). Required to upload files larger than the inline tier. */
  threadId?: string;
  projectId?: string;
  createWorktree?: boolean;
  onCreateWorktreeChange?: (v: boolean) => void;
  /** The worktree switch shows the mode of a thread that exists and cannot be changed. */
  worktreeModeFixed?: boolean;
  /** Runtime of the new thread: `local`, `remote` or `sandbox` (the project's sandbox). */
  runtime?: string;
  onRuntimeChange?: (v: string) => void;
  /** The project's sandbox on/off toggle (change project-sandboxes). */
  sandboxToggle?: SandboxToggle | null;
  /** Runtime choices; the selector shows when there is more than one. */
  runtimeModes?: RuntimeMode[];
  /** A new thread's tool policy (openspec `agent-tool-policy`); the selector shows with its setter. */
  toolPolicy?: ToolPolicyId;
  onToolPolicyChange?: (policy: ToolPolicyId) => void;

  // ── Branch ──
  selectedBranch?: string;
  followUpBranches?: string[];
  followUpRemoteBranches?: string[];
  followUpDefaultBranch?: string | null;
  followUpSelectedBranch?: string;
  onFollowUpSelectedBranchChange?: (v: string) => void;
  activeThreadBranch?: string | null;

  // ── Git context display ──
  /** The open thread (follow-up only). */
  activeThread?: Thread;
  /** Opens the review pane (the Codex `/review` command). */
  onOpenReview?: () => void;

  // ── Backlog ──
  showBacklog?: boolean;
  sendToBacklog?: boolean;
  onSendToBacklogChange?: (v: boolean) => void;

  // ── Dictation ──
  hasDictation?: boolean;
  isRecording?: boolean;
  isTranscribing?: boolean;
  onToggleRecording?: () => void;
  onStopRecording?: () => void;

  // ── Editor ──
  placeholder?: string;
  editorCwd?: string;
  /** Resolves the slash skills for the submit path (leading slash-command thread mode). */
  loadSkills?: () => Promise<PromptSlashResource[]>;
  /** Resolved slash skills for the editor's `/` menu (single source of truth). */
  slashSkills?: readonly PromptSlashResource[];
  /** True while {@link slashSkills} is (re)loading. */
  slashSkillsLoading?: boolean;
  /** SDK-reported slash commands for the active thread (names without leading slash) */
  sdkSlashCommands?: string[];
  /** Workflows available in the active project, shown by the `>>` menu. */
  workflows?: readonly { name: string; description?: string; source?: string }[];
  /** True while workflows are being loaded for the `>>` menu. */
  workflowsLoading?: boolean;
  /** Effective provider for the slash menu (gates Claude-specific built-in labels) */
  commandProvider?: string;
  /** Imperative ref — writes setPrompt into it so the parent can restore text */
  setPromptRef?: React.RefObject<((text: string) => void) | null>;
  editorRef?: React.RefObject<PromptEditorHandle | null>;
  /** Ref to the editor container div — used by the parent for PTT focus detection */
  editorContainerRef?: React.RefObject<HTMLDivElement | null>;
  /** User messages available for ↑/↓ navigation in this thread. */
  messageHistory?: readonly string[];
  initialPrompt?: string;
  initialImages?: ImageAttachment[];
  /** Filled with a handle so the parent's draft persistence can save/restore attachments. */
  attachmentsRef?: React.RefObject<PromptAttachmentsHandle | null>;

  // ── Draft persistence callbacks ──
  onEditorChange?: () => void;
  onEditorPaste?: (e: ClipboardEvent) => void;

  // ── Checkout preflight (new thread local mode) ──
  onCheckoutPreflight?: (branch: string) => Promise<boolean>;

  // ── Effort (Claude-specific) ──
  effort?: string;
  onEffortChange?: (v: string) => void;

  // ── Default template (from project settings) ──
  defaultTemplateId?: string;

  // ── Context window usage (% of total context used) ──
  contextPct?: number;
  contextUsedTokens?: number;
  contextMaxTokens?: number;
  /** Per-category breakdown shown in the context ring's hover card. */
  contextBreakdown?: ContextBreakdown;
  onCompact?: () => void;
}

/**
 * The context usage ring in the toolbar, beside the attach button (follow-up
 * only; nothing until the thread has a usage figure). It reads the thread's row
 * live: its provider and profile change with the follow-ups, and the passed
 * thread is a load-time snapshot, kept for a row not in the collection.
 */
function PromptContextRing(
  props: Pick<
    PromptInputUIProps,
    | 'activeThread'
    | 'contextPct'
    | 'contextUsedTokens'
    | 'contextMaxTokens'
    | 'contextBreakdown'
    | 'onCompact'
  > & { onRequestCompact: () => void },
) {
  const row = useThreadById(props.activeThread?.id) ?? props.activeThread;
  if (props.contextPct === undefined) return null;
  return (
    <ContextUsageRing
      pct={props.contextPct}
      usedTokens={props.contextUsedTokens}
      maxTokens={props.contextMaxTokens}
      breakdown={props.contextBreakdown}
      onCompact={props.onCompact ? props.onRequestCompact : undefined}
      disabled={!props.onCompact}
      threadId={row?.id}
      agentProfileId={row?.agentProfileId}
      agentProfileName={row?.agentProfileName}
      provider={row?.provider}
    />
  );
}

// ── Component ────────────────────────────────────────────────────

const EMPTY_QUEUED_MESSAGES: QueuedMessage[] = [];
const EMPTY_MESSAGE_HISTORY: readonly string[] = [];
const EMPTY_RUNTIME_MODES: RuntimeMode[] = [];

const PROP_DEFAULTS = {
  loading: false,
  running: false,
  queuedCount: 0,
  followUpMode: DEFAULT_FOLLOW_UP_MODE,
  queuedMessages: EMPTY_QUEUED_MESSAGES,
  queueLoading: false,
  isNewThread: false,
  isScratch: false,
  createWorktree: false,
  runtime: 'local',
  runtimeModes: EMPTY_RUNTIME_MODES,
  selectedBranch: '',
  followUpSelectedBranch: '',
  showBacklog: false,
  sendToBacklog: false,
  hasDictation: false,
  isRecording: false,
  isTranscribing: false,
  messageHistory: EMPTY_MESSAGE_HISTORY,
};

type ResolvedProps = Omit<PromptInputUIProps, keyof typeof PROP_DEFAULTS> & typeof PROP_DEFAULTS;

/** Applies {@link PROP_DEFAULTS} for every prop that is `undefined` (destructuring-default semantics). */
function withDefaults(props: PromptInputUIProps): ResolvedProps {
  const resolved = new Map<string, unknown>(Object.entries(props));
  for (const [key, value] of Object.entries(PROP_DEFAULTS)) {
    if (resolved.get(key) === undefined) resolved.set(key, value);
  }
  // SAFETY: resolved copies every prop and then fills each PROP_DEFAULTS key left undefined
  // with its default, which is the ResolvedProps shape.
  return Object.fromEntries(resolved) as ResolvedProps;
}

/** What the runner does with the message: some turns are never cut, whatever the mode. */
function deliveredAs(mode: FollowUpMode, provider: string, effort: string | undefined) {
  return followUpNeverCutsTurn(provider, effort) ? 'queue' : mode;
}

/** The composer's text while the agent runs: what sending a message will do. */
const RUNNING_PLACEHOLDER: Record<FollowUpMode, string> = {
  queue: 'thread.typeToQueue',
  interrupt: 'thread.typeToInterrupt',
  steer: 'thread.typeToSteer',
};

function resolvePlaceholder(
  t: (key: string) => string,
  p: Pick<ResolvedProps, 'placeholder' | 'running'>,
  followUpMode: FollowUpMode,
): string {
  if (!p.running) return p.placeholder ?? t('thread.describeTaskDefault');
  return t(RUNNING_PLACEHOLDER[followUpMode]);
}

/** Which optional controls are visible / enabled. */
function newThreadVisibility(
  p: Pick<ResolvedProps, 'isNewThread' | 'isScratch' | 'showBacklog' | 'loading' | 'running'>,
  isDeepAgent: boolean,
  templateCount: number,
) {
  const deepAgentNew = p.isNewThread && isDeepAgent;
  return {
    contextBar: p.isNewThread && !p.isScratch,
    templateVars: deepAgentNew,
    templates: deepAgentNew && templateCount > 0,
    backlog: p.isNewThread && p.showBacklog,
    fileInputDisabled: p.loading || p.running,
  };
}

function splitUnifiedModel(unifiedModel: string) {
  const [provider, ...rest] = unifiedModel.split(':');
  return { provider, model: rest.join(':') };
}

export const PromptInputUI = memo(function PromptInputUI(rawProps: PromptInputUIProps) {
  const props = withDefaults(rawProps);
  const { isNewThread, loading, running, unifiedModel, mode, modes, onModeChange } = props;
  const { t } = useTranslation();

  const { compactConfirmOpen, setCompactConfirmOpen, needsProviderSetup, setNeedsProviderSetup } =
    usePromptDialogs();
  const lightbox = useLightbox();

  const {
    editorRef,
    editorContainerRef,
    promptBoxRef,
    editorEmpty,
    setEditorEmpty,
    handleEditorChange,
    handlePromptBoxClick,
  } = usePromptEditorBindings(props);

  // ── Provider/model from unified string ──
  const { provider, model } = useMemo(() => splitUnifiedModel(unifiedModel), [unifiedModel]);
  const followUpMode = deliveredAs(props.followUpMode, provider, props.effort);
  const isDeepAgent = provider === 'deepagent';

  const template = usePromptTemplate({
    defaultTemplateId: props.defaultTemplateId,
    isDeepAgent,
    isNewThread,
  });
  const visible = newThreadVisibility(props, isDeepAgent, template.templates.length);

  const executeCodexCommand = useCodexCommands({
    threadId: props.threadId,
    model,
    mode,
    effort: props.effort,
    running,
    modelGroups: props.modelGroups,
    modes,
    onModelChange: props.onUnifiedModelChange,
    onModeChange,
    onEffortChange: props.onEffortChange,
    onStop: props.onStop,
    onOpenReview: props.onOpenReview,
  });

  const attachments = usePromptAttachments({
    initialImages: props.initialImages,
    provider,
    threadId: props.threadId,
    projectId: props.projectId,
    t,
    handleRef: props.attachmentsRef,
  });
  const { images, attachedTextFiles } = attachments;
  const lightboxImages = useMemo(() => toLightboxImages(images), [images]);

  const handleSubmit = usePromptSubmit({
    ...props,
    activeThread: props.activeThread,
    t,
    editorRef,
    provider,
    model,
    executeCodexCommand,
    images,
    setImages: attachments.setImages,
    attachedTextFiles,
    setAttachedTextFiles: attachments.setAttachedTextFiles,
    setEditorEmpty: setEditorEmpty,
    setNeedsProviderSetup,
    isDeepAgent,
    selectedTemplateId: template.selectedTemplateId,
    templateVars: template.templateVars,
    templateVarValues: template.templateVarValues,
  });

  const handleHistoryNavigate = useMessageHistory({
    editorRef,
    threadId: props.threadId,
    messageHistory: props.messageHistory,
    onContentChange: handleEditorChange,
  });

  const selectors = useSelectorHandlers({ ...props, editorRef });

  const {
    fileInputRef,
    isDragging,
    endDrag,
    openFilePicker,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleFileSelect,
    handleEditorPaste,
  } = usePromptDrop({
    editorRef,
    loading,
    addFiles: attachments.addFiles,
    addFile: attachments.addFile,
    onEditorPaste: props.onEditorPaste,
  });

  const queue = useQueueEditing({
    t,
    onQueueEditSave: props.onQueueEditSave,
    onQueueDelete: props.onQueueDelete,
  });

  // ── Render ──
  return (
    <PromptInputFrame
      isNewThread={isNewThread}
      overlays={
        <>
          <ProviderSetupPrompt
            open={needsProviderSetup}
            provider={provider}
            modelGroups={props.modelGroups}
            projectId={props.projectId}
            onClose={() => setNeedsProviderSetup(false)}
          />
          <CompactConfirmDialog
            open={compactConfirmOpen}
            onOpenChange={setCompactConfirmOpen}
            onCompact={props.onCompact}
          />
        </>
      }
    >
      <ImageLightbox
        images={lightboxImages}
        initialIndex={lightbox.index}
        open={lightbox.open}
        onClose={lightbox.close}
      />

      <QueueIndicator
        queuedCount={props.queuedCount}
        queuedMessages={props.queuedMessages}
        queueLoading={props.queueLoading}
        queue={queue}
      />

      <PromptContextBar
        show={visible.contextBar}
        createWorktree={props.createWorktree}
        onCreateWorktreeChange={props.onCreateWorktreeChange}
        worktreeModeFixed={props.worktreeModeFixed}
      >
        {props.newThreadContextBar}
      </PromptContextBar>

      <PromptBox
        boxRef={promptBoxRef}
        isDragging={isDragging}
        onClick={handlePromptBoxClick}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <ImagePreviews
          images={images}
          loading={loading}
          onPreview={lightbox.openAt}
          onRemove={attachments.removeImage}
        />
        <TextFilePreviews
          files={attachedTextFiles}
          loading={loading}
          onRemove={attachments.removeTextFile}
        />

        {/* TipTap Editor */}
        <div ref={editorContainerRef} className="px-3 pt-2">
          <PromptEditor
            ref={editorRef}
            placeholder={resolvePlaceholder(t, props, followUpMode)}
            disabled={loading}
            onSubmit={handleSubmit}
            onCycleMode={selectors.handleCycleMode}
            onHistoryNavigate={handleHistoryNavigate}
            onChange={handleEditorChange}
            onPaste={handleEditorPaste}
            onFileMentionDrop={endDrag}
            cwd={props.editorCwd}
            slashSkills={props.slashSkills}
            slashSkillsLoading={props.slashSkillsLoading}
            sdkSlashCommands={props.sdkSlashCommands}
            workflows={props.workflows}
            workflowsLoading={props.workflowsLoading}
            commandProvider={props.commandProvider}
            containerRef={promptBoxRef}
          />
        </div>
        <SharedTemplateNotice show={visible.templates} template={template.selectedTemplate} />
        <TemplateVariableInputs
          show={visible.templateVars}
          variables={template.templateVars}
          values={template.templateVarValues}
          onChange={template.setTemplateVar}
        />
        <input
          ref={fileInputRef}
          data-testid="prompt-file-input"
          type="file"
          multiple
          className="hidden"
          onChange={handleFileSelect}
          disabled={visible.fileInputDisabled}
        />
        <PromptToolbar
          isNewThread={isNewThread}
          unifiedModel={unifiedModel}
          effort={props.effort}
          onUnifiedModelChange={selectors.handleUnifiedModelChange}
          onEffortChange={selectors.handleEffortChange}
          modelGroups={props.modelGroups}
          projectId={props.projectId}
          showTemplates={visible.templates}
          templates={template.templates}
          selectedTemplateId={template.selectedTemplateId}
          onTemplateChange={template.handleTemplateChange}
          mode={mode}
          onModeChange={onModeChange}
          modes={modes}
          showBacklog={visible.backlog}
          sendToBacklog={props.sendToBacklog}
          onSendToBacklogChange={props.onSendToBacklogChange}
          onAttach={openFilePicker}
          hasDictation={props.hasDictation}
          isRecording={props.isRecording}
          isTranscribing={props.isTranscribing}
          onToggleRecording={props.onToggleRecording}
          loading={loading}
          running={running}
          editorEmpty={editorEmpty && images.length === 0 && attachedTextFiles.length === 0}
          isQueueMode={followUpMode === 'queue'}
          onStop={props.onStop}
          onSend={handleSubmit}
          contextRing={
            <PromptContextRing {...props} onRequestCompact={() => setCompactConfirmOpen(true)} />
          }
        />
      </PromptBox>
      <PromptFooterBar
        {...props}
        provider={provider}
        onRuntimeChange={selectors.handleRuntimeChange}
      />
    </PromptInputFrame>
  );
});
