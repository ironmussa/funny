import { AUTO_CONTINUE_MESSAGE_AUTHOR, type RunnerPromptAuthor } from '@funny/shared';
import { Play, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { CONVERSATION_DIVIDER_LABEL, ConversationDivider } from './ConversationDivider';

function formatClock(timestamp?: string): string | null {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** The divider's text, and the text of its tooltip, by who went on with the turn. */
const MARKER_TEXT = {
  resumed: ['thread.autoResumed', 'thread.autoResumedTooltip'],
  turnLimit: ['thread.autoContinued', 'thread.autoContinuedTooltip'],
  user: ['thread.userContinued', 'thread.userContinuedTooltip'],
} as const;

/**
 * Where the runner resumed a turn its own restart interrupted. Technically it
 * is a user message (the prompt the runner sent), but the user did not write
 * it, so it shows as a quiet divider instead of a user card. So does the
 * user's own Continue (`byUser`), which says nothing but to go on.
 */
export function AutoResumeMarker({
  author,
  byUser = false,
  timestamp,
  'data-testid': testId,
}: {
  /** Which runner prompt: a resume after a restart, or a continuation past the turn limit. */
  author?: RunnerPromptAuthor;
  /** The user asked to go on (`isContinuePrompt`), not the runner. */
  byUser?: boolean;
  timestamp?: string;
  'data-testid'?: string;
}) {
  const { t } = useTranslation();
  const clock = formatClock(timestamp);
  const runnerKind = author === AUTO_CONTINUE_MESSAGE_AUTHOR ? 'turnLimit' : 'resumed';
  const [label, tooltip] = MARKER_TEXT[byUser ? 'user' : runnerKind];
  const Icon = byUser ? Play : RotateCw;
  return (
    <ConversationDivider data-testid={testId}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={CONVERSATION_DIVIDER_LABEL}>
            <Icon className="size-3" aria-hidden />
            <span>{t(label)}</span>
            {clock && <span className="tabular-nums">· {clock}</span>}
          </span>
        </TooltipTrigger>
        <TooltipContent>{t(tooltip)}</TooltipContent>
      </Tooltip>
    </ConversationDivider>
  );
}
