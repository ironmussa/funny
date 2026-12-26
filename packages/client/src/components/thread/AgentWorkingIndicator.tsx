import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import { D4CAnimation } from '../D4CAnimation';
import { TOOL_CARD_TONE } from '../tool-cards/ToolCardHeaderParts';
import { formatDuration } from './format-duration';

/** Start of the run in ms: the turn's user message, else when the indicator mounted. */
function runStart(startedAt: string | null | undefined, fallback: number) {
  const parsed = startedAt ? new Date(startedAt).getTime() : NaN;
  return Number.isFinite(parsed) && parsed <= Date.now() ? parsed : fallback;
}

/** Milliseconds since `startedAt` (else since mount), updated every second. */
export function useElapsedMs(startedAt?: string | null): number {
  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.max(0, now - runStart(startedAt, mountedAt));
}

/** The label and the live time: "Preparing… (12s)", or "Agent is working for 12s" without a label. */
function WorkingText({ label, startedAt }: { label?: ReactNode; startedAt?: string | null }) {
  const { t } = useTranslation();
  const duration = formatDuration(useElapsedMs(startedAt), t);
  if (label === undefined) {
    return (
      <span className="tabular-nums" data-testid="agent-working-elapsed">
        {t('thread.agentWorking', { duration })}
      </span>
    );
  }
  return (
    <>
      <span>{label}</span>
      <span className="tabular-nums" data-testid="agent-working-elapsed">
        ({duration})
      </span>
    </>
  );
}

/**
 * The "agent is busy" line under the latest user message: animation, label and
 * live time since the turn started, in the text size, weight and gray of the tool cards' titles.
 * Shared by the thread preparation view ("Preparing…") and the live stream
 * ("Agent is working for 12s") so both look and sit the same.
 */
export function AgentWorkingIndicator({
  label,
  startedAt,
  compact = false,
  className,
  'data-testid': testId = 'agent-working-indicator',
}: {
  /** What it is doing; left out, the line says how long the agent has worked. */
  label?: ReactNode;
  /** ISO timestamp of the user message that started the turn. */
  startedAt?: string | null;
  compact?: boolean;
  className?: string;
  'data-testid'?: string;
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className={cn(
        'flex items-center gap-2.5 py-1 text-sm font-medium',
        TOOL_CARD_TONE,
        className,
      )}
    >
      <D4CAnimation size={compact ? 'sm' : undefined} />
      <WorkingText label={label} startedAt={startedAt} />
    </div>
  );
}
