import { isIosDevice } from '@funny/shared/ios-device';
import { type PhonePairing, phoneTransport } from '@funny/shared/phone-connect';
import { CircleCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type ConnectedDeviceDTO, deviceApi, type DeviceStatusDTO } from '@/lib/api/device';
import { setVisibleInterval } from '@/lib/visible-interval';

import { CodePairing } from './CodePairing';
import { QrPairing } from './QrPairing';
import { UsbConnect } from './UsbConnect';
import { keepSame, usePhonePairing } from './use-phone-pairing';

const STATUS_POLL_MS = 2_000;

type ConnectTab = 'qr' | 'code' | 'usb';

/** A phone that came online while the dialog was open. */
interface NewPhone {
  serial: string;
  name: string;
}

const usbPhones = (status: DeviceStatusDTO): ConnectedDeviceDTO[] =>
  status.devices.filter(
    ({ serial, state, isEmulator }) =>
      // The dialog is about Android phones: Xcode pairs an iPhone.
      state === 'device' && !isEmulator && !isIosDevice(serial) && phoneTransport(serial) === 'usb',
  );

const nameOf = ({ model, serial }: { model?: string; serial: string }) =>
  model?.replaceAll('_', ' ') || serial;

/**
 * The runner's devices while the dialog is open. A phone plugged in and
 * allowed meanwhile is told to `onNew`, whatever the tab shown.
 */
function useUsbPhones(
  watching: boolean,
  onNew: (phone: NewPhone) => void,
  threadId: string | undefined,
) {
  const [status, setStatus] = useState<DeviceStatusDTO | null>(null);
  /** The phones that were connected when the dialog opened. */
  const before = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!watching) return;
    const controller = new AbortController();
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      const res = await deviceApi.status(controller.signal, threadId);
      inFlight = false;
      if (controller.signal.aborted || res.isErr()) return;
      setStatus((prev) => keepSame(prev, res.value));
      const phones = usbPhones(res.value);
      if (before.current === null) before.current = new Set(phones.map(({ serial }) => serial));
      const added = phones.find(({ serial }) => !before.current?.has(serial));
      if (added) onNew({ serial: added.serial, name: nameOf(added) });
    };
    void poll();
    const stop = setVisibleInterval(() => void poll(), STATUS_POLL_MS);
    return () => {
      controller.abort();
      stop();
    };
  }, [watching, onNew, threadId]);
  return status;
}

function Connected({ name, onDone }: { name: string; onDone: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-4" data-testid="connect-phone-connected">
      <CircleCheck className="text-status-success size-8" />
      <p className="text-sm">{t('devicePanel.phone.connected', { name })}</p>
      <Button onClick={onDone} data-testid="connect-phone-done">
        {t('devicePanel.phone.done')}
      </Button>
    </div>
  );
}

/** The three ways to connect, one at a time. */
function ConnectWays({
  followed: { overview, session },
  status,
  slowAfterMs,
}: {
  followed: ReturnType<typeof usePhonePairing>;
  status: DeviceStatusDTO | null;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<ConnectTab>('qr');
  return (
    <Tabs value={tab} onValueChange={(value: ConnectTab) => setTab(value)}>
      <TabsList className="w-full">
        <TabsTrigger value="qr" className="flex-1" data-testid="connect-phone-tab-qr">
          {t('devicePanel.phone.tabQr')}
        </TabsTrigger>
        <TabsTrigger value="code" className="flex-1" data-testid="connect-phone-tab-code">
          {t('devicePanel.phone.tabCode')}
        </TabsTrigger>
        <TabsTrigger value="usb" className="flex-1" data-testid="connect-phone-tab-usb">
          {t('devicePanel.phone.tabUsb')}
        </TabsTrigger>
      </TabsList>
      {/* Only the shown tab is mounted: a panel stays a moment after it is left, and a QR
          code made there would take the place of the pairing the next tab starts. */}
      <TabsContent value={tab} className="mt-4">
        {tab === 'qr' && (
          <QrPairing
            overview={overview}
            session={session}
            onUseCode={() => setTab('code')}
            slowAfterMs={slowAfterMs}
          />
        )}
        {tab === 'code' && (
          <CodePairing overview={overview} session={session} slowAfterMs={slowAfterMs} />
        )}
        {tab === 'usb' && (
          <UsbConnect
            host={overview?.host ?? null}
            problems={status?.phoneProblems ?? []}
            connectedNames={status ? usbPhones(status).map(nameOf) : []}
            unreadable={overview?.usbUnreadable}
            slowAfterMs={slowAfterMs}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}

/** The phone a pairing connected. */
function pairedPhone(pairing: PhonePairing | null): NewPhone | null {
  if (pairing?.state !== 'connected' || !pairing.serial) return null;
  const { serial, model } = pairing;
  return { serial, name: nameOf({ serial, model }) };
}

/** Mounted while the dialog is open, so closing it ends the pairing and every poll. */
function ConnectPhone({
  onConnected,
  onClose,
  slowAfterMs,
  threadId,
}: {
  onConnected: (serial: string) => void;
  onClose: () => void;
  threadId?: string;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const [phone, setPhone] = useState<NewPhone | null>(null);
  const followed = usePhonePairing(phone === null, threadId);
  const status = useUsbPhones(phone === null, setPhone, threadId);
  // Kept here: the pairing is forgotten when its tab unmounts.
  const paired = pairedPhone(followed.session.pairing);
  if (paired && !phone) setPhone(paired);
  const serial = phone?.serial;
  useEffect(() => {
    if (serial) onConnected(serial);
  }, [serial, onConnected]);

  if (phone) return <Connected name={phone.name} onDone={onClose} />;
  return (
    <>
      <ConnectWays followed={followed} status={status} slowAfterMs={slowAfterMs} />
      <p className="text-muted-foreground text-xs" data-testid="connect-phone-agents-notice">
        {t('devicePanel.phone.agentsNotice')}
      </p>
    </>
  );
}

/**
 * Connects a physical Android phone to the user's runner (openspec
 * `device-connect-phone`): over Wi-Fi with a QR code or the phone's six-digit
 * code, or by USB. `onConnected` gets the serial once the phone can be used.
 */
export function ConnectPhoneDialog({
  open,
  onOpenChange,
  onConnected,
  slowAfterMs,
  threadId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: (serial: string) => void;
  /** How long to look for a phone before the likely causes show. */
  slowAfterMs?: number;
  /** The thread it was opened from: the phone is connected to that thread's runner. */
  threadId?: string;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent data-testid="connect-phone-dialog">
        <DialogHeader>
          <DialogTitle>{t('devicePanel.phone.connectTitle')}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('devicePanel.phone.agentsNotice')}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <ConnectPhone
            onConnected={onConnected}
            onClose={() => onOpenChange(false)}
            slowAfterMs={slowAfterMs}
            threadId={threadId}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
