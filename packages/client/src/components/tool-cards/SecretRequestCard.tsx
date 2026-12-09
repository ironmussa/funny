/**
 * The card for a `funny_request_secret` call (openspec agent-secret-requests):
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
import type { SecretRequestView } from '@funny/shared/contracts/secret-requests';
import { Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { answerSecretRequest, declineSecretRequest } from '@/data/secret-requests/actions';
import { useSecretRequest } from '@/data/secret-requests/hooks';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useThreadId } from '@/stores/thread-context';

import { refusalOf, secretRequestIdOf } from './secret-request-output';

type CardState = SecretRequestView['state'] | 'waiting';

/** The badge on the right of the header: what happened to the request. */
function StateBadge({ state }: { state: CardState }) {
  const { t } = useTranslation();
  if (state === 'pending' || state === 'waiting') return null;
  const done = state === 'saved' || state === 'delivered' || state === 'removed';
  return (
    <span
      className={cn(
        'ml-auto shrink-0 rounded px-1.5 py-0.5 text-xs font-medium',
        done ? 'bg-status-success/10 text-status-success/80' : 'bg-muted text-muted-foreground',
      )}
    >
      {done ? t('tools.answered', 'Answered') : t(`secretRequest.badge.${state}`, state)}
    </span>
  );
}

function Frame({
  id,
  state,
  name,
  displayTime,
  children,
}: {
  id: string;
  state: CardState;
  /** The variable asked for, when the request is known. */
  name?: string;
  displayTime?: string | null;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="border-border max-w-full overflow-hidden rounded-lg border text-sm"
      data-testid={`secret-request-card-${id}`}
      data-state={state}
    >
      <div className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs">
        {state === 'waiting' ? (
          <Spinner size="xs" tone="muted" />
        ) : (
          <KeyRound
            className={cn(
              'icon-xs shrink-0',
              state === 'pending' ? 'text-status-warning' : 'text-muted-foreground',
            )}
          />
        )}
        <span className="text-foreground shrink-0 font-medium">
          {t('secretRequest.label', 'Secret')}
        </span>
        {name && (
          <span className="text-muted-foreground min-w-0 truncate font-mono text-sm">{name}</span>
        )}
        {displayTime && (
          <span className="text-muted-foreground text-2xs shrink-0 tabular-nums">
            {displayTime}
          </span>
        )}
        <StateBadge state={state} />
      </div>
      {children && <div className="border-border/40 space-y-2 border-t px-3 py-2">{children}</div>}
    </div>
  );
}

const OUTCOME_TEXT = {
  pendingOwner: 'The agent waits for your answer.',
  pendingOther: "Waiting for the thread owner's answer.",
  doneFile: 'Answered: the agent reads it from a file for 24 hours.',
  doneSecret: 'Answered: saved as a project secret.',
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
          size="sm"
          textSize="xs"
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
      <div className="flex items-center justify-end gap-1 pt-1">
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
          <Lock />
          {t('secretRequest.save', 'Save securely')}
        </Button>
      </div>
    </form>
  );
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
  const requestId = secretRequestIdOf(output);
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
    <Frame id={request.id} state={request.state} name={request.name} displayTime={displayTime}>
      <p
        className="text-foreground text-xs leading-relaxed break-words"
        data-testid={`secret-request-reason-${request.id}`}
      >
        {request.reason}
      </p>
      {request.canAnswer ? (
        <AnswerForm threadId={threadId} request={request} />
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
