import type { KnownPhone, PhoneHelperState } from '@funny/shared/phone-connect';
import { ScanText } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { deviceApi } from '@/lib/api/device';

/** Until the user answered, or the app is on the phone, the panel says it in the open. */
const NOTICE_STATES: readonly PhoneHelperState[] = ['unasked', 'installing', 'failed'];

type HelperPhone = KnownPhone & { helper: PhoneHelperState };

/** What the user is told about the helper app of a phone, with their possible answers. */
function HelperQuestion({ phone, onAnswered }: { phone: HelperPhone; onAnswered: () => void }) {
  const { t } = useTranslation();
  const [sending, setSending] = useState(false);
  const { helper } = phone;

  const answer = async (keep: boolean) => {
    setSending(true);
    const res = await deviceApi.setPhoneHelper(phone.id, keep);
    setSending(false);
    if (res.isErr()) toast.error(res.error.message);
    onAnswered();
  };

  return (
    <div className="flex flex-col gap-1.5 text-xs" data-testid={`device-phone-helper-${helper}`}>
      <p className="text-muted-foreground flex items-start gap-1.5" role="status">
        {helper === 'installing' && <Spinner size="xs" className="mt-0.5 shrink-0" />}
        <span>{t(`devicePanel.phone.helper.${helper}`)}</span>
      </p>
      {helper !== 'installing' && (
        <div className="flex gap-1.5">
          {helper !== 'kept' && (
            <Button
              size="xs"
              disabled={sending}
              onClick={() => void answer(true)}
              data-testid="device-phone-helper-install"
            >
              {t('devicePanel.phone.helper.install')}
            </Button>
          )}
          {helper !== 'declined' && (
            <Button
              size="xs"
              variant="outline"
              disabled={sending}
              onClick={() => void answer(false)}
              data-testid="device-phone-helper-remove"
            >
              {t(`devicePanel.phone.helper.${helper === 'kept' ? 'remove' : 'notNow'}`)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const withHelper = (phone: KnownPhone | undefined): HelperPhone | null =>
  phone?.helper ? { ...phone, helper: phone.helper } : null;

/** Asks once per phone whether funny may keep its screen reader on it. */
export function PhoneHelperNotice({
  phone,
  onAnswered,
}: {
  phone: KnownPhone | undefined;
  onAnswered: () => void;
}) {
  const asked = withHelper(phone);
  if (!asked || !NOTICE_STATES.includes(asked.helper)) return null;
  return (
    <div className="border-border shrink-0 border-b px-2 py-1.5">
      <HelperQuestion phone={asked} onAnswered={onAnswered} />
    </div>
  );
}

/** The answer the user gave, to change it later. */
export function PhoneHelperMenu({
  phone,
  onAnswered,
}: {
  phone: KnownPhone | undefined;
  onAnswered: () => void;
}) {
  const { t } = useTranslation();
  const answered = withHelper(phone);
  if (!answered || NOTICE_STATES.includes(answered.helper)) return null;
  const label = t('devicePanel.phone.helper.title');
  return (
    <Popover>
      <WithTooltip label={label}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            data-testid="device-phone-helper-menu"
          >
            <ScanText className="icon-xs" />
          </Button>
        </PopoverTrigger>
      </WithTooltip>
      <PopoverContent align="end" className="w-72">
        <HelperQuestion phone={answered} onAnswered={onAnswered} />
      </PopoverContent>
    </Popover>
  );
}
