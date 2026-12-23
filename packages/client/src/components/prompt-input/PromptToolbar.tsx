import type { AgentTemplate } from '@funny/shared';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelSelect, TemplateSelect, type ModelSelectGroup } from '@/components/PromptSelectors';
import { useIsMobile } from '@/hooks/use-mobile';
import { parseUnifiedModel } from '@/lib/providers';

import { permissionModeSection } from './permission-mode-section';
import { PromptOptionsMenu } from './PromptOptionsMenu';
import { BacklogToggle, DictationButton, SendOrStopButton } from './PromptToolbarButtons';
import { useAgentProfileSection } from './use-agent-profile-section';
import { usePromptComposing } from './use-prompt-engaged';

export interface PromptToolbarProps {
  isNewThread: boolean;
  // Model / mode / template selectors
  unifiedModel: string;
  effort?: string;
  onUnifiedModelChange: (v: string) => void;
  onEffortChange: (v: string) => void;
  modelGroups: ModelSelectGroup[];
  projectId?: string;
  showTemplates: boolean;
  templates: AgentTemplate[];
  selectedTemplateId?: string;
  onTemplateChange: (v: string | undefined) => void;
  mode: string;
  onModeChange: (v: string) => void;
  modes: { value: string; label: string }[];
  // Backlog
  showBacklog: boolean;
  sendToBacklog: boolean;
  onSendToBacklogChange?: (v: boolean) => void;
  /** The context usage ring, shown before the attach button (follow-up only). */
  contextRing?: ReactNode;
  // Attach / dictation / send
  onAttach: () => void;
  hasDictation: boolean;
  isRecording: boolean;
  isTranscribing: boolean;
  onToggleRecording?: () => void;
  loading: boolean;
  running: boolean;
  editorEmpty: boolean;
  isQueueMode: boolean;
  onStop?: () => void;
  onSend: () => void;
}

/**
 * Bottom toolbar inside the prompt box. On mobile the touch-sized selectors wrap, and an
 * existing thread shows its model selector only while the user writes, so the thread
 * keeps the screen while it is read. Attaching, the profile and the mode are in the "+"
 * menu beside dictation.
 */
export function PromptToolbar(props: PromptToolbarProps) {
  const { t } = useTranslation();
  const { loading, running } = props;
  const isMobile = useIsMobile();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const composing = usePromptComposing(toolbarRef, props.isNewThread);
  const showSelectors = props.isNewThread || !isMobile || composing;
  const profileSection = useAgentProfileSection(
    props.projectId,
    parseUnifiedModel(props.unifiedModel).provider,
  );
  const optionSections = [
    ...(profileSection ? [profileSection] : []),
    permissionModeSection(t, {
      value: props.mode,
      onChange: props.onModeChange,
      modes: props.modes,
    }),
  ];
  return (
    <div ref={toolbarRef} className="px-2 py-2.5">
      <div className="flex min-h-[48px] flex-wrap items-center gap-1 px-px md:h-9 md:min-h-0 md:flex-nowrap">
        <div
          data-testid="prompt-toolbar-selectors"
          className="no-scrollbar contents md:flex md:h-full md:min-w-0 md:flex-1 md:flex-nowrap md:items-center md:gap-1 md:overflow-x-auto md:px-px"
        >
          {showSelectors && (
            <ModelSelect
              value={props.unifiedModel}
              effort={props.effort}
              onChange={props.onUnifiedModelChange}
              onEffortChange={props.onEffortChange}
              groups={props.modelGroups}
              projectId={props.projectId}
            />
          )}
          {props.showTemplates && (
            <TemplateSelect
              value={props.selectedTemplateId}
              onChange={props.onTemplateChange}
              templates={props.templates}
            />
          )}
          {props.showBacklog && (
            <BacklogToggle
              sendToBacklog={props.sendToBacklog}
              onSendToBacklogChange={props.onSendToBacklogChange}
            />
          )}
        </div>
        {/* Context + attachment + dictation + send — always visible, pushed right */}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {props.contextRing}
          {/* The runner applies the project's profile on every start, follow-ups included. */}
          <PromptOptionsMenu
            sections={optionSections}
            onAttach={props.onAttach}
            attachDisabled={loading}
          />
          {props.hasDictation && (
            <DictationButton
              isRecording={props.isRecording}
              isTranscribing={props.isTranscribing}
              loading={loading}
              onToggleRecording={props.onToggleRecording}
            />
          )}
          <SendOrStopButton
            showStop={running && props.editorEmpty}
            loading={loading}
            queueLabel={running && props.isQueueMode}
            onStop={props.onStop}
            onSend={props.onSend}
          />
        </div>
      </div>
    </div>
  );
}
