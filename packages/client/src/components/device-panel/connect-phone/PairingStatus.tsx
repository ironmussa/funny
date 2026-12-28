import type { PhonePairing } from '@funny/shared/phone-connect';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { LoadingState } from '@/components/ui/loading-state';

/** How long the phone may stay unseen before the dialog says why that may be. */
const SLOW_AFTER_MS = 20_000;

/** The pairing's progress once a phone was found, or why it ended without one. */
export function PairingStatus({ pairing }: { pairing: PhonePairing | null }) {
  const { t } = useTranslation();
  if (!pairing) return null;
  const { state, failure } = pairing;
  if (state === 'pairing' || state === 'connecting') {
    return (
      <LoadingState
        fill={false}
        layout="inline"
        label={t(`devicePanel.phone.${state}`)}
        testId={`connect-phone-${state}`}
      />
    );
  }
  if (state === 'failed') {
    return (
      <Notice
        text={t(`devicePanel.phone.failure.${failure ?? 'unreachable'}`)}
        testId="connect-phone-failed"
      />
    );
  }
  if (state === 'expired' || state === 'cancelled') {
    return (
      <p className="text-muted-foreground text-sm" data-testid={`connect-phone-${state}`}>
        {t(`devicePanel.phone.${state}`)}
      </p>
    );
  }
  return null;
}

/** Likely causes, with what else can be tried below them. */
function CauseList({
  title,
  testId,
  other,
  children,
}: {
  title: string;
  testId: string;
  other?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="bg-muted/50 text-muted-foreground flex flex-col gap-1 rounded-md p-3 text-xs"
      data-testid={testId}
    >
      <span className="text-foreground font-medium">{title}</span>
      <ul className="list-disc space-y-0.5 pl-4">{children}</ul>
      {other && <span>{other}</span>}
    </div>
  );
}

/** The likely causes when no phone is found. */
function SlowCauses({ host }: { host: string }) {
  const { t } = useTranslation();
  return (
    <CauseList
      title={t('devicePanel.phone.slowTitle')}
      testId="connect-phone-slow"
      other={t('devicePanel.phone.slowOther')}
    >
      <li>{t('devicePanel.phone.slowNetwork', { host })}</li>
      <li>{t('devicePanel.phone.slowGuest')}</li>
      <li>{t('devicePanel.phone.slowVpn')}</li>
      <li>{t('devicePanel.phone.slowRemote', { host })}</li>
    </CauseList>
  );
}

/** Whether `afterMs` have passed since the component mounted. */
function useSlow(afterMs: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlow(true), afterMs);
    return () => window.clearTimeout(id);
  }, [afterMs]);
  return slow;
}

/** Shows the causes after a while; give it a `key` per search, so each one waits again. */
export function SlowCausesLater({
  host,
  afterMs = SLOW_AFTER_MS,
}: {
  host: string;
  afterMs?: number;
}) {
  return useSlow(afterMs) ? <SlowCauses host={host} /> : null;
}

/** By cable nothing has to be scanned first, so the causes show sooner. */
const USB_SLOW_AFTER_MS = 15_000;

/** Why no phone shows by USB, after a while. */
export function UsbSlowCausesLater({ afterMs = USB_SLOW_AFTER_MS }: { afterMs?: number }) {
  const { t } = useTranslation();
  if (!useSlow(afterMs)) return null;
  return (
    <CauseList
      title={t('devicePanel.phone.usbSlowTitle')}
      testId="connect-phone-usb-slow"
      other={t('devicePanel.phone.usbSlowOther')}
    >
      <li>{t('devicePanel.phone.usbSlowCable')}</li>
      <li>{t('devicePanel.phone.usbSlowPort')}</li>
      <li>{t('devicePanel.phone.usbSlowDebugging')}</li>
    </CauseList>
  );
}

/** Something is plugged in and the computer cannot read it. */
export function UsbUnreadable() {
  const { t } = useTranslation();
  return (
    <Notice text={t('devicePanel.phone.usbUnreadable')} testId="connect-phone-usb-unreadable" />
  );
}

/** A step of the instructions, with how to find Developer options below it. */
export function PhoneSteps({ children }: { children: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>{children}</p>
      <p className="text-muted-foreground text-xs">{t('devicePanel.phone.devOptions')}</p>
    </div>
  );
}

/** A warning of the dialog. */
function Notice({ text, testId }: { text: string; testId: string }) {
  return (
    <Alert variant="warning" data-testid={testId}>
      <AlertDescription size="xs">{text}</AlertDescription>
    </Alert>
  );
}

/** The runner refused to start a pairing. */
export function StartFailed({ message }: { message: string }) {
  const { t } = useTranslation();
  return (
    <Notice
      text={t('devicePanel.phone.startFailed', { message })}
      testId="connect-phone-start-failed"
    />
  );
}

/** The runner cannot find phones, so the address has to be typed. */
export function NoDiscovery({ host }: { host: string }) {
  const { t } = useTranslation();
  return (
    <Notice
      text={t('devicePanel.phone.noDiscovery', { host })}
      testId="connect-phone-no-discovery"
    />
  );
}
