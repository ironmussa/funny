/**
 * The card for a `funny_request_secret` call (openspec agent-secret-requests):
 * the agent asked the thread's owner for a secret. The owner types the value
 * here, never in the chat; it goes straight to the server and is cleared from
 * the form as soon as it is sent. Everyone else who sees the thread sees what
 * was asked and what happened to it, with no input.
 *
 * Everything shown comes from the server's request row (`secretRequests.get`):
 * the tool's output only names the request.
 */
import type { SecretRequestView } from '@funny/shared/contracts/secret-requests';
import { Check, CircleSlash, Clock, KeyRound, Loader2 } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { answerSecretRequest, declineSecretRequest } from '@/data/secret-requests/actions';
import { useSecretRequest } from '@/data/secret-requests/hooks';
import { toastError } from '@/lib/toast-error';
import { cn } from '@/lib/utils';
import { whilePending } from '@/lib/while-pending';
import { useThreadId } from '@/stores/thread-context';

import { parseMcpResult } from './mcp-tool';

/** The request id the tool printed (`secret_request: <id>`), or null. */
export function secretRequestIdOf(output: string | undefined): string | null {
  if (!output) return null;
  const result = parseMcpResult(output);
  const text = result
    ? result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n')
    : output;
  const match = text.match(/^secret_request: ([A-Za-z0-9_-]+)$/m);
  return match ? match[1] : null;
}

/** The refusal the tool printed when no request was made. */
function refusalOf(output: string | undefined): string | null {
  const result = parseMcpResult(output);
  if (!result?.isError) return null;
  return result.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n');
}

function StateIcon({ state }: { state: SecretRequestView['state'] | 'waiting' }) {
  if (state === 'pending') return <KeyRound className="text-status-warning icon-sm shrink-0" />;
  if (state === 'waiting')
    return <Loader2 className="text-muted-foreground icon-sm animate-spin" />;
  if (state === 'saved' || state === 'delivered' || state === 'removed') {
    return <Check className="text-status-success icon-sm shrink-0" />;
  }
  if (state === 'declined')
    return <CircleSlash className="text-muted-foreground icon-sm shrink-0" />;
  return <Clock className="text-muted-foreground icon-sm shrink-0" />;
}

function Frame({
  id,
  state,
  title,
  children,
}: {
  id: string;
  state: SecretRequestView['state'] | 'waiting';
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'space-y-2 rounded-lg border px-3 py-2.5 text-xs',
        state === 'pending' ? 'border-status-warning/40 bg-status-warning/5' : 'bg-card',
      )}
      data-testid={`secret-request-card-${id}`}
      data-state={state}
    >
      <div className="flex items-center gap-2">
        <StateIcon state={state} />
        <span className="text-foreground min-w-0 flex-1 text-sm font-medium break-words">
          {title}
        </span>
      </div>
      {children}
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

function AnswerForm({ threadId, request }: { threadId: string; request: SecretRequestView }) {
  const { t } = useTranslation();
  const formId = useId();
  const [value, setValue] = useState('');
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
      <Input
        type="password"
        value={value}
        disabled={busy}
        autoComplete="off"
        aria-label={t('secretRequest.valueLabel', 'Value of {{name}}', { name: request.name })}
        placeholder={t('secretRequest.valuePlaceholder', 'Paste the value')}
        onChange={(e) => setValue(e.target.value)}
        data-testid={`secret-request-value-${request.id}`}
      />
      {request.delivery === 'secret' && request.canShare && (
        <label className="text-muted-foreground flex items-center justify-between gap-3">
          {t('secretRequest.shared', 'Share with the project (every member with edit access)')}
          <Switch
            checked={shared}
            disabled={busy}
            onCheckedChange={setShared}
            data-testid={`secret-request-shared-${request.id}`}
          />
        </label>
      )}
      {request.delivery === 'secret' && request.sandbox && (
        <label className="text-muted-foreground flex items-center justify-between gap-3">
          {t('secretRequest.sandbox', 'Available in sandboxes')}
          <Switch
            checked={allowInSandbox}
            disabled={busy}
            onCheckedChange={setAllowInSandbox}
            data-testid={`secret-request-sandbox-${request.id}`}
          />
        </label>
      )}
      {request.replacesPersonal && !shared && (
        <p className="text-status-warning" data-testid={`secret-request-replaces-${request.id}`}>
          {t(
            'secretRequest.replaces',
            'You already have a personal secret named {{name}}: saving replaces its value.',
            { name: request.name },
          )}
        </p>
      )}
      <p className="text-muted-foreground">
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
      <div className="flex items-center justify-end gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={decline}
          data-testid={`secret-request-decline-${request.id}`}
        >
          {t('secretRequest.decline', 'Decline')}
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={busy || !value}
          data-testid={`secret-request-save-${request.id}`}
        >
          {t('secretRequest.save', 'Save securely')}
        </Button>
      </div>
    </form>
  );
}

export function SecretRequestCard({ output }: { output?: string }) {
  const { t } = useTranslation();
  const threadId = useThreadId();
  const requestId = secretRequestIdOf(output);
  const { request, failed } = useSecretRequest(threadId ?? undefined, requestId ?? undefined);

  if (!output) {
    return (
      <Frame
        id="asking"
        state="waiting"
        title={t('secretRequest.asking', 'Asking for a secret…')}
      />
    );
  }
  if (!requestId) {
    return (
      <Frame
        id="refused"
        state="cancelled"
        title={t('secretRequest.refused', 'Secret request refused')}
      >
        <p className="text-muted-foreground break-words">{refusalOf(output) ?? output}</p>
      </Frame>
    );
  }
  if (!request || !threadId) {
    return (
      <Frame
        id={requestId}
        state="waiting"
        title={
          failed
            ? t('secretRequest.unreadable', 'This secret request could not be read.')
            : t('secretRequest.loading', 'Loading the secret request…')
        }
      />
    );
  }
  return (
    <Frame
      id={request.id}
      state={request.state}
      title={
        <>
          {t('secretRequest.title', 'The agent asks for')}{' '}
          <span className="bg-muted rounded px-1 py-px font-mono">{request.name}</span>
        </>
      }
    >
      <p
        className="text-foreground break-words"
        data-testid={`secret-request-reason-${request.id}`}
      >
        {request.reason}
      </p>
      {request.canAnswer ? (
        <AnswerForm threadId={threadId} request={request} />
      ) : (
        <p className="text-muted-foreground" data-testid={`secret-request-outcome-${request.id}`}>
          <OutcomeText request={request} />
        </p>
      )}
    </Frame>
  );
}

function OutcomeText({ request }: { request: SecretRequestView }) {
  return <>{useOutcomeText(request)}</>;
}
