import type { WSAgentActivityData } from '@funny/shared';
import type { TFunction } from 'i18next';

import { getToolLabel } from '@/components/tool-cards/format-utils';

import { formatDuration } from './format-duration';

/** A block's size so far: "840 B", "8.4 KB" (characters, close to bytes for code and prose). */
export function formatActivitySize(chars: number): string {
  if (chars < 1024) return `${chars} B`;
  return `${(chars / 1024).toFixed(1)} KB`;
}

/** What the agent is producing now, worded for the working indicator. */
export function agentActivityLabel(activity: WSAgentActivityData, t: TFunction): string {
  if (activity.phase === 'retrying') {
    const counts = {
      attempt: activity.attempt ?? 0,
      max: activity.maxRetries ?? 0,
      delay: formatDuration(activity.retryDelayMs ?? 0, t),
    };
    return activity.errorStatus === undefined
      ? t('thread.activity.retrying', counts)
      : t('thread.activity.retryingStatus', { ...counts, status: activity.errorStatus });
  }
  const label =
    activity.phase === 'tool_input'
      ? t('thread.activity.tool_input', { tool: getToolLabel(activity.toolName ?? '', t) })
      : t(`thread.activity.${activity.phase}`);
  return activity.chars ? `${label} · ${formatActivitySize(activity.chars)}` : label;
}
