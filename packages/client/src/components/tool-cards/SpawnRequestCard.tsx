/**
 * The card of a `funny_spawn_thread` call that waits for the user (openspec
 * spawn-thread-on-another-runner): the project is on another of their runners,
 * so nothing starts there until they approve. It shows what they approve: the
 * project, the runner and the whole prompt, as plain text.
 *
 * Everything shown comes from the server's request row (`spawnRequests.get`),
 * never from the call's input: approving starts that row.
 */
import type { SpawnRequestState, SpawnRequestView } from '@funny/shared/contracts/spawn-requests';
import { MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EventCard,
  EventCardBadge,
  EventCardBar,
  EventCardBody,
} from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { answerSpawnRequest } from '@/data/spawn-requests/actions';
import { useSpawnRequest } from '@/data/spawn-requests/hooks';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useThreadId } from '@/stores/thread-context';

import { SpawnedThreadLink } from './SpawnedThreadLink';

const STATE_TEXT = {
  pending: 'Waiting',
  starting: 'Starting',
  started: 'Started',
  failed: 'Interrupted',
  declined: 'Declined',
  expired: 'Expired',
  cancelled: 'Cancelled',
} as const satisfies Record<SpawnRequestState, string>;

/** Where the thread would run, in one sentence. */
function WhereText({ request }: { request: SpawnRequestView }) {
  const { t } = useTranslation();
  const { projectName: project, runnerName: runner } = request;
  if (request.mode === 'sandbox') {
    return t('spawnRequest.whereSandbox', 'In {{project}}, in a new sandbox.', { project });
  }
  return runner
    ? t('spawnRequest.whereRunner', 'In {{project}}, on your runner {{runner}}.', {
        project,
        runner,
      })
    : t('spawnRequest.whereOther', 'In {{project}}, on another runner.', { project });
}

function AnswerButtons({ request }: { request: SpawnRequestView }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'approve' | 'decline' | null>(null);

  const answer = async (choice: 'approve' | 'decline') => {
    const result = await whilePending(
      (pending) => setBusy(pending ? choice : null),
      () => answerSpawnRequest(choice, request.threadId, request.id),
    );
    if (result.isErr()) toastError(result.error, 'spawnRequest');
  };

  return (
    <div className="flex items-center justify-end gap-1 pt-1">
      <Button
        size="xs"
        variant="ghost"
        disabled={busy !== null}
        onClick={() => answer('decline')}
        data-testid={`spawn-request-decline-${request.id}`}
      >
        {t('spawnRequest.decline', 'Decline')}
      </Button>
      <Button
        size="xs"
        loading={busy === 'approve'}
        disabled={busy !== null}
        onClick={() => answer('approve')}
        data-testid={`spawn-request-approve-${request.id}`}
      >
        {t('spawnRequest.approve', 'Start thread')}
      </Button>
    </div>
  );
}

function RequestBody({ request }: { request: SpawnRequestView }) {
  const { t } = useTranslation();
  return (
    <>
      {request.title && <p className="text-foreground font-medium break-words">{request.title}</p>}
      <p className="text-muted-foreground">
        <WhereText request={request} />
      </p>
      <pre
        className="bg-muted/50 max-h-64 overflow-auto rounded-md p-2 font-mono break-words whitespace-pre-wrap"
        data-testid={`spawn-request-prompt-${request.id}`}
      >
        {request.prompt}
      </pre>
      {request.canAnswer && (
        <>
          <p className="text-muted-foreground leading-relaxed">
            {t(
              'spawnRequest.help',
              'The agent will run this prompt on that machine. Read it before you approve.',
            )}
          </p>
          <AnswerButtons request={request} />
        </>
      )}
    </>
  );
}

export function SpawnRequestCard({
  requestId,
  displayTime,
}: {
  requestId: string;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const { request, failed } = useSpawnRequest(useThreadId() ?? '', requestId);
  const state = request?.state;

  return (
    <EventCard padding="none" data-testid={`spawn-request-card-${requestId}`} data-state={state}>
      <EventCardBar>
        <MessageSquarePlus
          className={cn(
            'icon-sm shrink-0',
            state === 'pending' ? 'text-status-warning' : 'text-muted-foreground',
          )}
        />
        <span className="text-foreground shrink-0 font-medium">
          {t('spawnRequest.label', 'New thread on another runner')}
        </span>
        {displayTime && (
          <span className="text-muted-foreground shrink-0 tabular-nums">{displayTime}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {request?.startedThreadId && (
            <SpawnedThreadLink threadId={request.startedThreadId} otherProject />
          )}
          {state && (
            <EventCardBadge done={state === 'started'}>
              {t(`spawnRequest.state.${state}`, STATE_TEXT[state])}
            </EventCardBadge>
          )}
        </span>
      </EventCardBar>
      <EventCardBody className="space-y-2">
        {request ? (
          <RequestBody request={request} />
        ) : (
          <p className="text-muted-foreground">
            {failed
              ? t('spawnRequest.unreadable', 'This request could not be read.')
              : t('spawnRequest.loading', 'Loading the request…')}
          </p>
        )}
      </EventCardBody>
    </EventCard>
  );
}
