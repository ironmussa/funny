import type { PhonePairing, PhonePairingOverview } from '@funny/shared/phone-connect';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/loading-state';

import {
  NoDiscovery,
  PairingStatus,
  PhoneSteps,
  SlowCausesLater,
  StartFailed,
} from './PairingStatus';
import { QrCode } from './QrCode';
import type { PhonePairingSession } from './use-phone-pairing';

const ENDED = new Set(['expired', 'failed', 'cancelled']);

type QrSession = Pick<PhonePairingSession, 'pairing' | 'qr' | 'startError' | 'start'>;

function UseCodeButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      className="self-start"
      onClick={onClick}
      data-testid="connect-phone-use-code"
    >
      {t('devicePanel.phone.useCode')}
    </Button>
  );
}

/** The code to scan, while it is good. */
function ScanCode({
  qr,
  host,
  slowAfterMs,
}: {
  qr: string | null;
  host: string | null;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3">
      <PhoneSteps>{t('devicePanel.phone.qrSteps')}</PhoneSteps>
      <div className="flex flex-col items-center gap-2">
        {qr && <QrCode text={qr} label={t('devicePanel.phone.qrAlt')} testId="connect-phone-qr" />}
        <p className="text-muted-foreground text-xs">{t('devicePanel.phone.qrWaiting')}</p>
      </div>
      {host && <SlowCausesLater host={host} afterMs={slowAfterMs} />}
    </div>
  );
}

/** The pairing that was started: its code, its progress, or how to make another one. */
function StartedPairing({
  pairing,
  session,
  host,
  onUseCode,
  slowAfterMs,
}: {
  pairing: PhonePairing;
  session: QrSession;
  host: string | null;
  onUseCode: () => void;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  if (pairing.state === 'waiting') {
    return <ScanCode key={pairing.id} qr={session.qr} host={host} slowAfterMs={slowAfterMs} />;
  }
  if (!ENDED.has(pairing.state)) return <PairingStatus pairing={pairing} />;
  return (
    <div className="flex flex-col gap-3">
      <PairingStatus pairing={pairing} />
      <div className="flex gap-2">
        <Button
          onClick={() => session.start({ method: 'qr' })}
          data-testid="connect-phone-new-code"
        >
          {t('devicePanel.phone.newCode')}
        </Button>
        {pairing.state === 'failed' && <UseCodeButton onClick={onUseCode} />}
      </div>
    </div>
  );
}

/** What the QR tab shows, without starting anything. */
export function QrPairingView({
  overview,
  session,
  onUseCode,
  slowAfterMs,
}: {
  overview: PhonePairingOverview | null;
  session: QrSession;
  onUseCode: () => void;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const { pairing, startError, start } = session;
  if (startError) {
    return (
      <div className="flex flex-col gap-3">
        <StartFailed message={startError} />
        <Button
          className="self-start"
          onClick={() => start({ method: 'qr' })}
          data-testid="connect-phone-retry"
        >
          {t('devicePanel.phone.retry')}
        </Button>
      </div>
    );
  }
  if (overview && !overview.discovery) {
    return (
      <div className="flex flex-col gap-3">
        <NoDiscovery host={overview.host} />
        <UseCodeButton onClick={onUseCode} />
      </div>
    );
  }
  if (!pairing) {
    return (
      <LoadingState
        fill={false}
        label={t('devicePanel.phone.qrLoading')}
        testId="connect-phone-qr-loading"
      />
    );
  }
  return (
    <StartedPairing
      pairing={pairing}
      session={session}
      host={overview?.host ?? null}
      onUseCode={onUseCode}
      slowAfterMs={slowAfterMs}
    />
  );
}

/** Pairing by QR code: a code is made when the tab opens and dropped when it closes. */
export function QrPairing({
  overview,
  session,
  onUseCode,
  slowAfterMs,
}: {
  overview: PhonePairingOverview | null;
  session: PhonePairingSession;
  onUseCode: () => void;
  slowAfterMs?: number;
}) {
  const { start, cancel } = session;
  const discovery = overview?.discovery ?? false;
  useEffect(() => {
    if (!discovery) return;
    start({ method: 'qr' });
    return cancel;
  }, [discovery, start, cancel]);
  return (
    <QrPairingView
      overview={overview}
      session={session}
      onUseCode={onUseCode}
      slowAfterMs={slowAfterMs}
    />
  );
}
