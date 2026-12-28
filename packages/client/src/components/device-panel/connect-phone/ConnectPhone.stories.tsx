import type { PhonePairing, PhonePairingOverview } from '@funny/shared/phone-connect';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

import { CodePairing } from './CodePairing';
import { QrPairingView } from './QrPairing';
import { UsbConnect } from './UsbConnect';

const overview: PhonePairingOverview = {
  pairing: null,
  discovery: true,
  host: 'studio-pc',
  phones: [],
};
const qrPairing: PhonePairing = { id: 'p1', method: 'qr', state: 'waiting' };
const idle = {
  pairing: null,
  qr: null,
  startError: null,
  start: () => {},
  cancel: () => {},
};
const waiting = {
  ...idle,
  pairing: qrPairing,
  qr: 'WIFI:T:ADB;S:funny-0123456789ab;P:0123456789abcdef01234567;;',
};

/** The contents of the "Connect phone" dialog, one state each. */
const meta = {
  title: 'Components/ConnectPhone',
  component: QrPairingView,
  parameters: { layout: 'centered' },
  args: { overview, session: waiting, onUseCode: () => {} },
  decorators: [
    (Story, { parameters }) => (
      <div
        className={cn(
          'bg-card text-foreground w-lg max-w-full rounded-lg border p-6',
          parameters.themeClass,
        )}
      >
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof QrPairingView>;

export default meta;
type Story = StoryObj<typeof meta>;

const DARK = { themeClass: 'dark theme-one-dark' };
const qrIn = (pairing: Partial<PhonePairing>): ComponentProps<typeof QrPairingView>['session'] => ({
  ...waiting,
  pairing: { ...qrPairing, ...pairing },
});

export const Qr: Story = {};

export const QrDark: Story = { parameters: DARK };

export const QrNotFoundYet: Story = { args: { slowAfterMs: 0 } };

export const QrExpired: Story = { args: { session: qrIn({ state: 'expired' }) } };

export const QrConnecting: Story = { args: { session: qrIn({ state: 'connecting' }) } };

export const QrNotConnected: Story = {
  args: { session: qrIn({ state: 'failed', failure: 'not-connected' }) },
};

export const NoDiscovery: Story = {
  args: { overview: { ...overview, discovery: false }, session: idle },
};

const found = {
  ...overview,
  phones: [
    { name: 'adb-R58M12345AB-Ab1cd2', address: '192.168.1.5:37123' },
    { name: 'adb-2A281FDH200abc-Xy9zw8', address: '192.168.1.6:41999' },
  ],
};
const rejected = {
  ...idle,
  pairing: { id: 'p2', method: 'code', state: 'failed', failure: 'rejected' } as const,
};

export const CodeForAPhoneFound: Story = {
  render: () => <CodePairing overview={found} session={idle} />,
};

export const CodeRejectedDark: Story = {
  render: () => <CodePairing overview={found} session={rejected} />,
  parameters: DARK,
};

export const CodeWithTypedAddress: Story = {
  render: () => <CodePairing overview={{ ...overview, discovery: false }} session={idle} />,
};

export const Usb: Story = {
  render: () => <UsbConnect host="studio-pc" problems={[]} connectedNames={[]} />,
};

export const UsbNotFoundYet: Story = {
  render: () => <UsbConnect host="studio-pc" problems={[]} connectedNames={[]} slowAfterMs={0} />,
};

export const UsbUnreadableDark: Story = {
  render: () => <UsbConnect host="studio-pc" problems={[]} connectedNames={[]} unreadable />,
  parameters: DARK,
};

export const UsbPromptNotAcceptedDark: Story = {
  render: () => (
    <UsbConnect
      host="studio-pc"
      problems={[{ serial: 'R58M12345AB', transport: 'usb', problem: 'unauthorized' }]}
      connectedNames={['Pixel 8']}
    />
  ),
  parameters: DARK,
};
