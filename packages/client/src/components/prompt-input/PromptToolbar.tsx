import type { AgentTemplate } from '@funny/shared';
import { Paperclip } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ModeSelect,
  ModelSelect,
  TemplateSelect,
  type ModelSelectGroup,
} from '@/components/PromptSelectors';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { parseUnifiedModel } from '@/lib/providers';

import { AgentProfileIndicator } from './AgentProfileIndicator';
import { BacklogToggle, DictationButton, SendOrStopButton } from './PromptToolbarButtons';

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
 * Bottom toolbar inside the prompt box. On mobile the touch-sized selectors wrap, and
 * an existing thread has no model or mode selector: they are picked when it is created.
 */
export function PromptToolbar(props: PromptToolbarProps) {
  const { t } = useTranslation();
  const { loading, running } = props;
  const isMobile = useIsMobile();
  const showModelAndMode = props.isNewThread || !isMobile;
  return (
    <div className="px-2 py-2.5">
      <div className="flex min-h-[48px] flex-wrap items-center gap-1 px-px md:h-9 md:min-h-0 md:flex-nowrap">
        <div
          data-testid="prompt-toolbar-selectors"
          className="no-scrollbar contents md:flex md:h-full md:min-w-0 md:flex-1 md:flex-nowrap md:items-center md:gap-1 md:overflow-x-auto md:px-px"
        >
          {showModelAndMode && (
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
          {/* The runner applies the project's profile on every start, follow-ups included. */}
          <AgentProfileIndicator
            projectId={props.projectId}
            provider={parseUnifiedModel(props.unifiedModel).provider}
          />
          {showModelAndMode && (
            <ModeSelect value={props.mode} onChange={props.onModeChange} modes={props.modes} />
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
          <Button
            data-testid="prompt-attach"
            onClick={props.onAttach}
            variant="muted"
            size="icon-sm"
            tabIndex={-1}
            aria-label={t('prompt.attach')}
            disabled={loading}
          >
            <Paperclip className="icon-base" />
          </Button>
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
