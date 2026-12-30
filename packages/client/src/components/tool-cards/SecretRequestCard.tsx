/**
 * The card for a `funny_request_secret` or `funny_delete_secret` call (openspec
 * agent-secret-requests). A deletion asks for no value: the owner approves or
 * declines it. For a secret asked for:
 * the agent asked the thread's owner for a secret. The owner types the value
 * here, never in the chat; it goes straight to the server and is cleared from
 * the form as soon as it is sent. Everyone else who sees the thread sees what
 * was asked and what happened to it, with no input.
 *
 * Laid out like the question card (`AskQuestionCard`): a one-line header with
 * the state on the right, then the body under a divider.
 *
 * Everything shown comes from the server's request row (`secretRequests.get`):
 * the tool's output only names the request.
 */
import { SECRET_DELETION, type SecretRequestView } from '@funny/shared/contracts/secret-requests';
import { Eye, EyeOff, KeyRound, Trash2 } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  EventCard,
  EventCardActions,
  EventCardBadge,
  EventCardBar,
  EventCardBody,
  EventCardEnd,
  EventCardIcon,
} from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import {
  answerSecretRequest,
  approveSecretDeletion,
  declineSecretRequest,
} from '@/data/secret-requests/actions';
import { useSecretRequest } from '@/data/secret-requests/hooks';
import { toastError } from '@/lib/toast-error';
import { whilePending } from '@/lib/while-pending';
import { useThreadId } from '@/stores/thread-context';

import { refusalOf, requestIdOf } from './request-output';

type CardState = SecretRequestView['state'] | 'waiting';

/** The badge on the right of the header: what happened to the request. */
function StateBadge({ state, deletion }: { state: CardState; deletion: boolean }) {
  const { t } = useTranslation();
  if (state === 'pending' || state === 'waiting') return null;
  const done = state === 'saved' || state === 'delivered' || state === 'removed';
  const doneText = deletion
    ? t('secretRequest.badge.deleted', 'Deleted')
    : t('tools.answered', 'Answered');
  return (
    <EventCardBadge done={done}>
      {done ? doneText : t(`secretRequest.badge.${state}`, state)}
    </EventCardBadge>
  );
}

function Frame({
  id,
  state,
  name,
  deletion = false,
  displayTime,
  children,
}: {
  id: string;
  state: CardState;
  /** The variable asked for, when the request is known. */
  name?: string;
  /** The request asks to delete the secret, not for its value. */
  deletion?: boolean;
  displayTime?: string | null;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <EventCard
      tone={state === 'pending' ? 'warning' : 'default'}
      padding="none"
      data-testid={`secret-request-card-${id}`}
      data-state={state}
    >
      <EventCardBar>
        {state === 'waiting' ? (
          <Spinner size="sm" tone="muted" />
        ) : (
          <EventCardIcon
            icon={deletion ? Trash2 : KeyRound}
            tone={state === 'pending' ? 'warning' : 'default'}
          />
        )}
        <span className="text-foreground shrink-0 font-medium">
          {deletion
            ? t('secretRequest.deleteLabel', 'Delete secret')
            : t('secretRequest.label', 'Secret')}
        </span>
        {name && <span className="text-muted-foreground min-w-0 truncate font-mono">{name}</span>}
        <EventCardEnd>
          <StateBadge state={state} deletion={deletion} />
          {displayTime && <span className="tabular-nums">{displayTime}</span>}
        </EventCardEnd>
      </EventCardBar>
      {children && <EventCardBody className="space-y-2">{children}</EventCardBody>}
    </EventCard>
  );
}

const OUTCOME_TEXT = {
  pendingOwner: 'The agent waits for your answer.',
  pendingOther: "Waiting for the thread owner's answer.",
  doneFile: 'Answered: the agent reads it from a file for 24 hours.',
  doneSecret: 'Answered: saved as a project secret.',
  doneDeleted: 'Deleted from the project.',
  declined: 'Declined.',
  expired: 'Expired without an answer.',
  cancelled: 'Cancelled.',
} as const;

type OutcomeKey = keyof typeof OUTCOME_TEXT;

/** Which outcome sentence a request in this state reads. */
function outcomeKey(request: SecretRequestView): OutcomeKey {
  const { state } = request;
  if (state === 'pending') return request.canAnswer ? 'pendingOwner' : 'pendingOther';
  if (state === 'declined' || state === 'expired' || state === 'cancelled') return state;
  if (request.delivery === SECRET_DELETION) return 'doneDeleted';
  return request.delivery === 'file' ? 'doneFile' : 'doneSecret';
}

function useOutcomeText(request: SecretRequestView): string {
  const { t } = useTranslation();
  const key = outcomeKey(request);
  return t(`secretRequest.${key}`, OUTCOME_TEXT[key]);
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  testId: string;
}) {
  return (
    <label className="text-muted-foreground flex items-center justify-between gap-3 text-xs">
      {label}
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        data-testid={testId}
      />
    </label>
  );
}

function AnswerForm({ threadId, request }: { threadId: string; request: SecretRequestView }) {
  const { t } = useTranslation();
  const formId = useId();
  const [value, setValue] = useState('');
  // Masked by default; the owner may show it to check what they pasted.
  const [revealed, setRevealed] = useState(false);
  const [shared, setShared] = useState(false);
  const [allowInSandbox, setAllowInSandbox] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!value || busy) return;
    const result = await whilePending(setBusy, () =>
      answerSecretRequest({
        id: threadId,
        requestId: request.id,
        value,
        ...(request.delivery === 'secret' && { shared, allowInSandbox }),
      }),
    );
    if (result.isErr()) {
      toastError(result.error, 'secretRequest');
      return;
    }
    // The value leaves the page with the request; nothing keeps it.
    setValue('');
  };

  const decline = async () => {
    const result = await whilePending(setBusy, () => declineSecretRequest(threadId, request.id));
    if (result.isErr()) toastError(result.error, 'secretRequest');
    setValue('');
  };

  return (
    <form id={formId} className="space-y-2" onSubmit={submit} autoComplete="off">
      <div className="flex items-center gap-1.5">
        <Input
          // A CSS-masked text field would still expose the value to screen readers.
          type={revealed ? 'text' : 'password'}
          value={value}
          disabled={busy}
          autoComplete="off"
          aria-label={t('secretRequest.valueLabel', 'Value of {{name}}', { name: request.name })}
          placeholder={t('secretRequest.valuePlaceholder', 'Paste the value')}
          onChange={(e) => setValue(e.target.value)}
          data-testid={`secret-request-value-${request.id}`}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-pressed={revealed}
          aria-label={
            revealed
              ? t('projectSecrets.hideValue', 'Hide value')
              : t('projectSecrets.showValue', 'Show value')
          }
          onClick={() => setRevealed((current) => !current)}
          data-testid={`secret-request-reveal-${request.id}`}
        >
          {revealed ? <EyeOff className="icon-sm" /> : <Eye className="icon-sm" />}
        </Button>
      </div>
      {request.delivery === 'secret' && request.canShare && (
        <SwitchRow
          label={t(
            'secretRequest.shared',
            'Share with the project (every member with edit access)',
          )}
          checked={shared}
          disabled={busy}
          onChange={setShared}
          testId={`secret-request-shared-${request.id}`}
        />
      )}
      {request.delivery === 'secret' && request.sandbox && (
        <SwitchRow
          label={t('secretRequest.sandbox', 'Available in sandboxes')}
          checked={allowInSandbox}
          disabled={busy}
          onChange={setAllowInSandbox}
          testId={`secret-request-sandbox-${request.id}`}
        />
      )}
      {request.replacesPersonal && !shared && (
        <p
          className="text-status-warning text-xs"
          data-testid={`secret-request-replaces-${request.id}`}
        >
          {t(
            'secretRequest.replaces',
            'You already have a personal secret named {{name}}: saving replaces its value.',
            { name: request.name },
          )}
        </p>
      )}
      <p className="text-muted-foreground text-xs leading-relaxed">
        {request.delivery === 'file'
          ? t(
              'secretRequest.fileHelp',
              'It never appears in the chat. The agent reads it from a private file for 24 hours, and can see what its commands print.',
            )
          : t(
              'secretRequest.secretHelp',
              'It never appears in the chat. The agent gets it as an environment variable, and can see what its commands print.',
            )}
      </p>
      <EventCardActions>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={decline}
          data-testid={`secret-request-decline-${request.id}`}
        >
          {t('secretRequest.decline', 'Decline')}
        </Button>
        <Button
          type="submit"
          size="xs"
          disabled={busy || !value}
          data-testid={`secret-request-save-${request.id}`}
        >
          {t('secretRequest.save', 'Save securely')}
        </Button>
      </EventCardActions>
    </form>
  );
}

/** The owner approves or declines deleting the secret; nothing goes before that. */
function DeletionActions({ threadId, request }: { threadId: string; request: SecretRequestView }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const answerWith = async (send: typeof approveSecretDeletion) => {
    const result = await whilePending(setBusy, () => send(threadId, request.id));
    if (result.isErr()) toastError(result.error, 'secretRequest');
  };

  return (
    <div className="space-y-2">
      <p
        className="text-status-warning text-xs leading-relaxed"
        data-testid={`secret-request-delete-help-${request.id}`}
      >
        {request.shared
          ? t(
              'secretRequest.deleteSharedHelp',
              'This secret is shared: every member of the project loses it. Its value cannot be recovered.',
            )
          : t(
              'secretRequest.deletePersonalHelp',
              'This is your personal secret. Its value cannot be recovered.',
            )}
      </p>
      <EventCardActions>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => answerWith(declineSecretRequest)}
          data-testid={`secret-request-decline-${request.id}`}
        >
          {t('secretRequest.decline', 'Decline')}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="destructive"
          disabled={busy}
          onClick={() => answerWith(approveSecretDeletion)}
          data-testid={`secret-request-delete-${request.id}`}
        >
          {t('secretRequest.delete', 'Delete secret')}
        </Button>
      </EventCardActions>
    </div>
  );
}

/** What the owner does about a waiting request. */
function OwnerActions({ threadId, request }: { threadId: string; request: SecretRequestView }) {
  const Actions = request.delivery === SECRET_DELETION ? DeletionActions : AnswerForm;
  return <Actions threadId={threadId} request={request} />;
}

export function SecretRequestCard({
  output,
  displayTime,
}: {
  output?: string;
  displayTime?: string | null;
}) {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const requestId = requestIdOf(output, 'secret_request');
  const { request, failed } = useSecretRequest(threadId ?? undefined, requestId ?? undefined);

  if (!output) {
    return (
      <Frame id="asking" state="waiting" displayTime={displayTime}>
        <p className="text-muted-foreground text-xs">
          {t('secretRequest.asking', 'Asking for a secret…')}
        </p>
      </Frame>
    );
  }
  if (!requestId) {
    return (
      <Frame id="refused" state="cancelled" displayTime={displayTime}>
        <p className="text-foreground text-xs font-medium">
          {t('secretRequest.refused', 'Secret request refused')}
        </p>
        <p className="text-muted-foreground text-xs break-words">{refusalOf(output) ?? output}</p>
      </Frame>
    );
  }
  if (!request || !threadId) {
    return (
      <Frame id={requestId} state="waiting" displayTime={displayTime}>
        <p className="text-muted-foreground text-xs">
          {failed
            ? t('secretRequest.unreadable', 'This secret request could not be read.')
            : t('secretRequest.loading', 'Loading the secret request…')}
        </p>
      </Frame>
    );
  }
  return (
    <Frame
      id={request.id}
      state={request.state}
      name={request.name}
      deletion={request.delivery === SECRET_DELETION}
      displayTime={displayTime}
    >
      <p
        className="text-foreground text-xs leading-relaxed break-words"
        data-testid={`secret-request-reason-${request.id}`}
      >
        {request.reason}
      </p>
      {request.canAnswer ? (
        <OwnerActions threadId={threadId} request={request} />
      ) : (
        <p
          className="text-muted-foreground text-xs"
          data-testid={`secret-request-outcome-${request.id}`}
        >
          <OutcomeText request={request} />
        </p>
      )}
    </Frame>
  );
}

function OutcomeText({ request }: { request: SecretRequestView }) {
  return <>{useOutcomeText(request)}</>;
}
