import type { PhoneProblem } from '@funny/shared/phone-connect';
import { useTranslation } from 'react-i18next';

import { PhoneProblems } from '@/components/device-panel/PhoneProblems';
import { LoadingState } from '@/components/ui/loading-state';

import { UsbSlowCausesLater, UsbUnreadable } from './PairingStatus';

/** The steps by cable; a phone that is plugged in shows up, with its problem when it has one. */
export function UsbConnect({
  host,
  problems,
  connectedNames,
  unreadable = false,
  slowAfterMs,
}: {
  host: string | null;
  problems: readonly PhoneProblem[];
  /** The phones that were already connected by cable. */
  connectedNames: readonly string[];
  /** Something is plugged in that the computer cannot read. */
  unreadable?: boolean;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const usbProblems = problems.filter(({ transport }) => transport === 'usb');
  return (
    <div className="flex flex-col gap-3 text-sm" data-testid="connect-phone-usb">
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          {t('devicePanel.phone.usbStep1')}
          <p className="text-muted-foreground text-xs">{t('devicePanel.phone.devOptions')}</p>
        </li>
        <li>
          {host ? t('devicePanel.phone.usbStep2', { host }) : t('devicePanel.phone.usbStep2NoHost')}
        </li>
        <li>{t('devicePanel.phone.usbStep3')}</li>
      </ol>
      <p className="text-muted-foreground text-xs">{t('devicePanel.phone.usbBrands')}</p>
      {connectedNames.length > 0 && (
        <p className="text-xs" data-testid="connect-phone-usb-connected">
          {t('devicePanel.phone.alreadyConnected', { names: connectedNames.join(', ') })}
        </p>
      )}
      {usbProblems.length > 0 ? (
        <PhoneProblems problems={usbProblems} />
      ) : (
        <>
          <LoadingState
            fill={false}
            layout="inline"
            label={t('devicePanel.phone.usbWaiting')}
            testId="connect-phone-usb-waiting"
          />
          {unreadable ? <UsbUnreadable /> : <UsbSlowCausesLater afterMs={slowAfterMs} />}
        </>
      )}
    </div>
  );
}
