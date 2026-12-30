import { AlertTriangle, Clock, type LucideIcon, ShieldQuestion, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useAsyncHighlight } from '@/hooks/use-async-highlight';
import { opensOnScreenKeyboard } from '@/hooks/use-mobile';
import { CONTINUE_PROMPT } from '@/lib/render-items';
import { CODE_FONT_SIZE_PX, CODE_LINE_HEIGHT_PX, useSettingsStore } from '@/stores/settings-store';

import {
  EventCard,
  EventCardActions,
  EventCardBar,
  EventCardBody,
  EventCardEnd,
  EventCardIcon,
  EventCardTitle,
} from './EventCard';

function CardTitle({
  icon,
  tone,
  children,
}: {
  icon: LucideIcon;
  tone: 'warning' | 'error';
  children: ReactNode;
}) {
  return (
    <EventCardBar>
      <EventCardIcon icon={icon} tone={tone} />
      <EventCardTitle className="min-w-0">{children}</EventCardTitle>
    </EventCardBar>
  );
}

export function WaitingActions({ onSend }: { onSend: (text: string) => void }) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!opensOnScreenKeyboard()) inputRef.current?.focus();
  }, []);

  const handleSubmitInput = () => {
    const text = input.trim();
    if (!text) return;
    onSend(text);
    setInput('');
  };

  return (
    <EventCard tone="warning" padding="none">
      <CardTitle icon={Clock} tone="warning">
        {t('thread.waitingForResponse')}
      </CardTitle>
      <EventCardBody className="space-y-2">
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            data-testid="waiting-response-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmitInput();
              }
            }}
            placeholder={t('thread.waitingInputPlaceholder')}
            className="flex-1"
            size="xs"
          />
          <Button
            variant="secondary"
            size="xs"
            data-testid="waiting-send"
            onClick={handleSubmitInput}
            disabled={!input.trim()}
          >
            {t('thread.send')}
          </Button>
        </div>
        <EventCardActions>
          <Button
            variant="ghost"
            size="xs"
            data-testid="waiting-reject"
            onClick={() => onSend('No, do not proceed with that action.')}
          >
            {t('thread.reject')}
          </Button>
          <Button size="xs" data-testid="waiting-accept" onClick={() => onSend(CONTINUE_PROMPT)}>
            {t('thread.acceptContinue')}
          </Button>
        </EventCardActions>
      </EventCardBody>
    </EventCard>
  );
}

/**
 * A run that ended on a provider error (rate limit / API error) and is still
 * recorded as `waiting` — threads persisted before such runs ended as
 * `failed`. Nothing is waiting for input, so offer only a retry.
 */
export function ProviderErrorCard({ onSend }: { onSend: (text: string) => void }) {
  const { t } = useTranslation();

  return (
    <EventCard tone="error" padding="none" data-testid="provider-error-card">
      <EventCardBar className="flex-wrap">
        <EventCardIcon icon={X} tone="error" />
        <EventCardTitle className="min-w-0">
          {t('thread.providerErrorWaiting', 'The provider returned an error. Retry when ready.')}
        </EventCardTitle>
        <EventCardEnd>
          <Button
            size="xs"
            data-testid="provider-error-retry"
            onClick={() => onSend(CONTINUE_PROMPT)}
          >
            {t('common.retry')}
          </Button>
        </EventCardEnd>
      </EventCardBar>
    </EventCard>
  );
}

/**
 * Codex SDK can report a permission-like failure but its one-shot transport
 * has no live request to resume. Deliberately offer no approve/deny or generic
 * Continue controls: those controls would make a promise this transport
 * cannot honor.
 */
export function CodexSdkApprovalUnavailableCard() {
  const { t } = useTranslation();

  return (
    <EventCard padding="none" data-testid="codex-sdk-approval-unavailable">
      <CardTitle icon={AlertTriangle} tone="warning">
        {t(
          'thread.codexSdkApprovalUnavailableTitle',
          'Codex needs an approval that this runner cannot answer interactively.',
        )}
      </CardTitle>
      <EventCardBody className="text-muted-foreground">
        {t(
          'thread.codexSdkApprovalUnavailableBody',
          'Start a new run with a suitable permission mode.',
        )}
      </EventCardBody>
    </EventCard>
  );
}

/**
 * The server persisted the request, but the runner that owned its ACP
 * continuation disconnected. Retrying an old decision cannot resume this run.
 */
export function PermissionContinuationLostCard() {
  const { t } = useTranslation();

  return (
    <EventCard padding="none" data-testid="permission-continuation-lost">
      <CardTitle icon={AlertTriangle} tone="warning">
        {t('thread.permissionContinuationLostTitle', 'The approval request could not be resumed.')}
      </CardTitle>
      <EventCardBody className="text-muted-foreground">
        {t(
          'thread.permissionContinuationLostBody',
          'The runner disconnected while this approval was pending. Start a new run to continue.',
        )}
      </EventCardBody>
    </EventCard>
  );
}

/** True for a string value. */
function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** The Bash command to highlight, when the request is a Bash command with input. */
function bashToHighlight(
  displayedInput: string | undefined,
  bashCommand: string | null,
): string | null {
  return displayedInput && bashCommand ? displayedInput : null;
}

export function PermissionApprovalCard({
  toolName,
  toolInput,
  onApprove,
  onAlwaysAllow,
  onDeny,
}: {
  toolName: string;
  toolInput?: string;
  onApprove: () => void | Promise<void>;
  onAlwaysAllow?: () => void | Promise<void>;
  onDeny?: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const fontSize = useSettingsStore((s) => s.fontSize);
  const [loading, setLoading] = useState<'approve' | 'always' | 'deny' | null>(null);
  const [showFullInput, setShowFullInput] = useState(false);

  const bashCommand = useMemo(() => {
    if (toolName !== 'Bash' || !toolInput) return null;
    try {
      const parsed: { command?: unknown } = JSON.parse(toolInput);
      return isString(parsed.command) ? parsed.command : null;
    } catch {
      return null;
    }
  }, [toolName, toolInput]);

  const rawInput = bashCommand ?? toolInput;
  const TRUNCATE_LIMIT = 400;
  const isLongInput = !!rawInput && rawInput.length > TRUNCATE_LIMIT;
  const displayedInput = rawInput
    ? showFullInput || !isLongInput
      ? rawInput
      : rawInput.slice(0, TRUNCATE_LIMIT) + '…'
    : undefined;

  const highlightedBash = useAsyncHighlight(bashToHighlight(displayedInput, bashCommand), 'bash');

  const handleApprove = async () => {
    setLoading('approve');
    try {
      await onApprove();
    } catch {
      // The request remains active after a failed submission (notably when a
      // permanent rule could not be saved), so restore its controls.
      setLoading(null);
    }
  };

  const handleAlwaysAllow = async () => {
    setLoading('always');
    try {
      await onAlwaysAllow?.();
    } catch {
      setLoading(null);
    }
  };

  const handleDeny = async () => {
    setLoading('deny');
    try {
      await onDeny?.();
    } catch {
      setLoading(null);
    }
  };

  return (
    <EventCard tone="warning" padding="none">
      <CardTitle icon={ShieldQuestion} tone="warning">
        {t('thread.permissionRequired')}
      </CardTitle>
      <EventCardBody className="space-y-2">
        <p className="text-foreground">{t('thread.permissionMessage', { tool: toolName })}</p>
        {displayedInput && (
          <div className="space-y-1">
            {bashCommand && highlightedBash ? (
              <ScrollArea variant="muted" className="max-h-32">
                <pre
                  data-testid="permission-card-tool-input"
                  style={{
                    '--permission-input-font-size': `${CODE_FONT_SIZE_PX[fontSize]}px`,
                    '--permission-input-line-height': `${CODE_LINE_HEIGHT_PX[fontSize]}px`,
                  }}
                  className="hljs p-2 font-mono text-[length:var(--permission-input-font-size)] leading-[var(--permission-input-line-height)] break-all whitespace-pre-wrap"
                  dangerouslySetInnerHTML={{ __html: highlightedBash }}
                />
              </ScrollArea>
            ) : (
              <ScrollArea variant="muted" className="max-h-32">
                <pre
                  data-testid="permission-card-tool-input"
                  style={{
                    '--permission-input-font-size': `${CODE_FONT_SIZE_PX[fontSize]}px`,
                    '--permission-input-line-height': `${CODE_LINE_HEIGHT_PX[fontSize]}px`,
                  }}
                  className="text-muted-foreground p-2 font-mono text-[length:var(--permission-input-font-size)] leading-[var(--permission-input-line-height)] break-all whitespace-pre-wrap"
                >
                  {displayedInput}
                </pre>
              </ScrollArea>
            )}
            {isLongInput && (
              <button
                data-testid="permission-card-tool-input-toggle"
                onClick={() => setShowFullInput((v) => !v)}
                className="text-muted-foreground hover:text-foreground text-xs underline"
              >
                {showFullInput ? t('common.showLess') : t('common.showMore')}
              </button>
            )}
          </div>
        )}
        <EventCardActions>
          {onDeny && (
            <Button
              variant="ghost"
              size="xs"
              data-testid="permission-deny"
              onClick={handleDeny}
              disabled={!!loading}
              loading={loading === 'deny'}
            >
              {t('thread.denyPermission')}
            </Button>
          )}
          {onAlwaysAllow && (
            <Button
              variant="outline"
              size="xs"
              data-testid="permission-approve-always"
              onClick={handleAlwaysAllow}
              disabled={!!loading}
              loading={loading === 'always'}
            >
              {t('thread.alwaysAllow')}
            </Button>
          )}
          <Button
            size="xs"
            data-testid="permission-approve-once"
            onClick={handleApprove}
            disabled={!!loading}
            loading={loading === 'approve'}
          >
            {t('thread.approveJustOnce')}
          </Button>
        </EventCardActions>
      </EventCardBody>
    </EventCard>
  );
}
