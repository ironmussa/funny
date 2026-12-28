import type { KnownPhone, PhoneReconnectAnswer } from '@funny/shared/phone-connect';
import { Wifi, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { deviceApi } from '@/lib/api/device';

type Problem = Exclude<PhoneReconnectAnswer['state'], 'connected'>;

function AwayPhone({
  phone,
  onConnected,
  onForgotten,
}: {
  phone: KnownPhone;
  onConnected: (serial: string) => void;
  onForgotten: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<'reconnect' | 'forget' | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const name = phone.model?.replaceAll('_', ' ') || phone.id;

  const reconnect = async () => {
    setBusy('reconnect');
    setProblem(null);
    const res = await deviceApi.reconnectPhone(phone.id);
    setBusy(null);
    if (res.isErr()) return void toast.error(res.error.message);
    if (res.value.state === 'connected') onConnected(res.value.serial);
    else setProblem(res.value.state);
  };
  const forget = async () => {
    setBusy('forget');
    const res = await deviceApi.forgetPhone(phone.id);
    setBusy(null);
    if (res.isErr()) return void toast.error(res.error.message);
    toast.success(t('devicePanel.phone.forgotten', { name }));
    onForgotten();
  };

  return (
    <li className="flex flex-col gap-0.5 text-xs" data-testid={`device-known-phone-${phone.id}`}>
      <div className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <WithTooltip label={t('devicePanel.phone.reconnect')}>
          <Button
            variant="ghost"
            size="icon-2xs"
            disabled={busy !== null}
            onClick={() => void reconnect()}
            aria-label={t('devicePanel.phone.reconnectName', { name })}
            data-testid={`device-known-phone-${phone.id}-reconnect`}
          >
            {busy === 'reconnect' ? <Spinner size="xs" /> : <Wifi className="icon-xs" />}
          </Button>
        </WithTooltip>
        <WithTooltip label={t('devicePanel.phone.forget')}>
          <Button
            variant="ghost"
            size="icon-2xs"
            disabled={busy !== null}
            onClick={() => void forget()}
            aria-label={t('devicePanel.phone.forgetName', { name })}
            data-testid={`device-known-phone-${phone.id}-forget`}
          >
            <X className="icon-xs" />
          </Button>
        </WithTooltip>
      </div>
      {problem && (
        <p
          className="text-muted-foreground"
          role="status"
          data-testid={`device-known-phone-${phone.id}-problem`}
        >
          {t(`devicePanel.phone.reconnectProblem.${problem}`)}
        </p>
      )}
    </li>
  );
}

/** The phones that were connected and are away now, each with a way back that needs no code. */
export function KnownPhones({
  phones,
  onConnected,
  onForgotten,
}: {
  phones: readonly KnownPhone[];
  onConnected: (serial: string) => void;
  onForgotten: () => void;
}) {
  const { t } = useTranslation();
  const away = phones.filter(({ connected }) => !connected);
  if (away.length === 0) return null;
  return (
    <div
      className="border-border flex max-h-40 shrink-0 flex-col gap-1 overflow-y-auto border-b px-2 py-1.5"
      data-testid="device-known-phones"
    >
      <span className="text-muted-foreground text-xs font-medium">
        {t('devicePanel.phone.known')}
      </span>
      <ul className="flex flex-col gap-0.5">
        {away.map((phone) => (
          <AwayPhone
            key={phone.id}
            phone={phone}
            onConnected={onConnected}
            onForgotten={onForgotten}
          />
        ))}
      </ul>
    </div>
  );
}
