/**
 * SandboxErrorCard — a sandbox / provider failure in the thread's timeline
 * (change thread-sandboxes): what failed, the provider's message, and what the
 * user can do about it. Posted by the server as a `sandbox:error` event.
 */

import type { ThreadEvent } from '@funny/shared';
import { X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { GithubConnectNotice } from '@/components/github-connect/GithubConnectNotice';
import { useMinuteTick } from '@/hooks/use-minute-tick';
import { useThreadById } from '@/lib/thread-selectors';
import { timeAgo } from '@/lib/thread-utils';
import { getThreadRoute } from '@/lib/thread-variant';
import { buildPath } from '@/lib/url';
import { useAuthStore } from '@/stores/auth-store';

import { EventCard, EventCardBar, EventCardBody, EventCardIcon } from './EventCard';

interface SandboxErrorData {
  kind?: string;
  phase?: 'setup' | 'start' | 'wake' | 'github' | 'backup';
  message?: string;
  hint?: string;
}

const TITLES: Record<NonNullable<SandboxErrorData['phase']>, string> = {
  setup: 'The sandbox could not be prepared',
  start: 'The agent could not start in the sandbox',
  wake: 'The sandbox could not be resumed',
  github: 'GitHub is not available in this sandbox',
  backup: 'The work could not be copied to GitHub',
};

/** True for a string value. */
function isString(value: ThreadEvent['data']): value is string {
  return typeof value === 'string';
}

function parseData(data: ThreadEvent['data']): SandboxErrorData {
  if (!isString(data)) {
    // SAFETY: only sandbox:error events reach this card, and the server writes
    // their data as SandboxErrorEventData (thread-sandboxes/sandbox-events.ts),
    // a superset of SandboxErrorData. A live event may carry it already parsed.
    return (data ?? {}) as SandboxErrorData;
  }
  try {
    // SAFETY: same invariant as above, for data stored as a JSON string.
    return JSON.parse(data) as SandboxErrorData;
  } catch {
    return {};
  }
}

/** Failures the thread's owner can end by connecting GitHub; the others say what to do in their hint. */
const CONNECTABLE = new Set(['not-configured', 'not-installed', 'not-reachable', 'no-access']);

/** The owner's next step to give this thread GitHub access. Nobody else can take it. */
function ConnectForThread({ threadId }: { threadId: string }) {
  const thread = useThreadById(threadId);
  const isOwner = useAuthStore((s) => !!s.user && s.user.id === thread?.userId);
  const { t } = useTranslation();
  if (!thread?.projectId || !isOwner) return null;
  return (
    <GithubConnectNotice
      projectId={thread.projectId}
      returnTo={buildPath(getThreadRoute(thread))}
      className="mt-2"
      ready={
        <p className="text-foreground" data-testid="sandbox-error-github-ready">
          {t(
            'githubConnect.threadReady',
            'GitHub is connected now. Your next message runs with access to the repository.',
          )}
        </p>
      }
    />
  );
}

export const SandboxErrorCard = memo(function SandboxErrorCard({ event }: { event: ThreadEvent }) {
  const { t } = useTranslation();
  const now = useMinuteTick();
  const data = parseData(event.data);

  return (
    <EventCard tone="error" padding="none" data-testid={`sandbox-error-card-${event.id}`}>
      <EventCardBar>
        <EventCardIcon icon={X} tone="error" />
        <span className="text-foreground font-medium">
          {TITLES[data.phase ?? 'setup'] ?? TITLES.setup}
        </span>
        {event.createdAt && (
          <span className="thread-timestamp text-muted-foreground ml-auto">
            {timeAgo(event.createdAt, t, now)}
          </span>
        )}
      </EventCardBar>
      {(data.message || data.hint) && (
        <EventCardBody className="space-y-1">
          {data.message && <p className="text-foreground whitespace-pre-wrap">{data.message}</p>}
          {data.hint && <p className="text-muted-foreground whitespace-pre-wrap">{data.hint}</p>}
          {data.phase === 'github' && CONNECTABLE.has(data.kind ?? '') && (
            <ConnectForThread threadId={event.threadId} />
          )}
        </EventCardBody>
      )}
    </EventCard>
  );
});
