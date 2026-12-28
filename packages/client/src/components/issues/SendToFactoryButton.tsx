import type { TFunction } from 'i18next';
import { Factory } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { IssueFactory } from '@/components/issues/IssueFactoryControls';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** Why "Send to factory" is off, or null: no factory yet, or nothing open to send. */
export function sendOffReason(
  t: TFunction,
  factory: IssueFactory,
  sendable: number[],
): string | null {
  if (factory.unavailable) return t('factory.settingsUnavailable');
  if (!factory.settings) {
    return t('factory.notConfigured', 'Set up the issue factory in the project settings first.');
  }
  return sendable.length === 0
    ? t('factory.nothingToSend', 'Only open issues can go to the factory.')
    : null;
}

/** "Send to factory", with how many of the selection can go and why it is off. */
export function SendToFactoryButton({
  sendOff,
  sendableCount,
  selectedCount,
  onSend,
  variant,
  testId,
}: {
  sendOff: string | null;
  sendableCount: number;
  selectedCount: number;
  onSend: () => void;
  variant?: 'default' | 'outline';
  testId: string;
}) {
  const { t } = useTranslation();
  const partial = sendableCount > 0 && sendableCount < selectedCount;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events: the span keeps the tooltip. */}
        <span>
          <Button
            size="xs"
            variant={variant}
            onClick={onSend}
            disabled={sendOff !== null}
            data-testid={testId}
          >
            <Factory className="icon-xs" />
            {t('factory.send', 'Send to factory')}
            {partial ? ` (${sendableCount})` : ''}
          </Button>
        </span>
      </TooltipTrigger>
      {sendOff && <TooltipContent side="bottom">{sendOff}</TooltipContent>}
    </Tooltip>
  );
}
