import {
  type DiscoveredPhone,
  isPhoneAddress,
  type PhonePairingOverview,
  type PhonePairingStart,
  phonePairingStartSchema,
} from '@funny/shared/phone-connect';
import { type FormEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

import {
  NoDiscovery,
  PairingStatus,
  PhoneSteps,
  SlowCausesLater,
  StartFailed,
} from './PairingStatus';
import { isPairingActive, type PhonePairingSession } from './use-phone-pairing';

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function AddressField({
  label,
  value,
  onChange,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  // Judged once the field is left: a half-typed address is not a mistake yet.
  const [left, setLeft] = useState(false);
  const invalid = left && value.trim() !== '' && !isPhoneAddress(value.trim());
  return (
    <Field label={label}>
      {(id) => (
        <>
          <Input
            id={id}
            mono
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder="192.168.1.5:37123"
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.value)}
            onBlur={() => setLeft(true)}
            data-testid={testId}
          />
          {invalid && (
            <p className="text-destructive text-xs" data-testid={`${testId}-invalid`}>
              {t('devicePanel.phone.addressInvalid')}
            </p>
          )}
        </>
      )}
    </Field>
  );
}

/** The phones that show a code now; one of them is always picked. */
function FoundPhones({
  phones,
  picked,
  onPick,
}: {
  phones: readonly DiscoveredPhone[];
  picked: string;
  onPick: (address: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <RadioGroup
      value={picked}
      onValueChange={(value) => onPick(String(value))}
      aria-label={t('devicePanel.phone.pickPhone')}
      data-testid="connect-phone-found"
    >
      {phones.map(({ name, address }) => (
        <label key={address} className="flex min-w-0 items-center gap-2 text-sm">
          <RadioGroupItem value={address} data-testid={`connect-phone-found-${address}`} />
          <span className="truncate font-mono">{name}</span>
          <span className="text-muted-foreground shrink-0 font-mono text-xs">{address}</span>
        </label>
      ))}
    </RadioGroup>
  );
}

/** The form's fields, and the pairing they ask for (null while something is missing). */
function useCodeForm(overview: PhonePairingOverview | null) {
  const [wantsAddress, setWantsAddress] = useState(false);
  const [pickedAddress, setPickedAddress] = useState<string | null>(null);
  const [typedAddress, setTypedAddress] = useState('');
  const [connectAddress, setConnectAddress] = useState('');
  const [code, setCode] = useState('');

  const phones = overview?.phones ?? [];
  const typing = wantsAddress || !overview?.discovery;
  const picked = phones.find((phone) => phone.address === pickedAddress) ?? phones[0];

  const request = (): PhonePairingStart | null => {
    const body = typing
      ? { address: typedAddress, connectAddress: connectAddress.trim() || undefined }
      : { address: picked?.address };
    const parsed = phonePairingStartSchema.safeParse({ method: 'code', code, ...body });
    return parsed.success ? parsed.data : null;
  };

  return {
    phones,
    typing,
    picked,
    pick: setPickedAddress,
    wantsAddress,
    toggleTyping: () => setWantsAddress((v) => !v),
    typedAddress,
    setTypedAddress,
    connectAddress,
    setConnectAddress,
    code,
    setCode,
    request: request(),
  };
}

type CodeForm = ReturnType<typeof useCodeForm>;

/** Which phone: the addresses it shows, one that was found, or the search for one. */
function PhoneTarget({
  form,
  host,
  searching,
  slowAfterMs,
}: {
  form: CodeForm;
  host: string;
  /** No pairing goes on, so a phone that is not found is worth explaining. */
  searching: boolean;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  if (form.typing) {
    return (
      <>
        <AddressField
          label={t('devicePanel.phone.address')}
          value={form.typedAddress}
          onChange={form.setTypedAddress}
          testId="connect-phone-address"
        />
        <AddressField
          label={t('devicePanel.phone.connectAddress')}
          value={form.connectAddress}
          onChange={form.setConnectAddress}
          testId="connect-phone-connect-address"
        />
      </>
    );
  }
  if (form.picked) {
    return <FoundPhones phones={form.phones} picked={form.picked.address} onPick={form.pick} />;
  }
  return (
    <>
      <LoadingState
        fill={false}
        layout="inline"
        label={t('devicePanel.phone.codeSearching')}
        testId="connect-phone-searching"
      />
      {searching && <SlowCausesLater host={host} afterMs={slowAfterMs} />}
    </>
  );
}

/** Pairing with the six digits the phone shows: a phone that was found, or a typed address. */
export function CodePairing({
  overview,
  session,
  slowAfterMs,
}: {
  overview: PhonePairingOverview | null;
  session: PhonePairingSession;
  slowAfterMs?: number;
}) {
  const { t } = useTranslation();
  const form = useCodeForm(overview);
  const { pairing, startError, start, cancel } = session;
  // Leaving the tab ends what it started.
  useEffect(() => cancel, [cancel]);
  const active = isPairingActive(pairing);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!form.request || active) return;
    start(form.request);
    // The phone shows another one for the next try.
    form.setCode('');
  };

  if (!overview) return <LoadingState fill={false} label={t('devicePanel.phone.codeSearching')} />;
  return (
    <form className="flex flex-col gap-3" onSubmit={handleSubmit} data-testid="connect-phone-code">
      <PhoneSteps>{t('devicePanel.phone.codeSteps')}</PhoneSteps>
      {!overview.discovery && <NoDiscovery host={overview.host} />}
      <PhoneTarget form={form} host={overview.host} searching={!active} slowAfterMs={slowAfterMs} />
      {overview.discovery && (
        <Button
          type="button"
          variant="link"
          size="inline"
          className="self-start"
          onClick={form.toggleTyping}
          data-testid="connect-phone-type-address"
        >
          {t(form.wantsAddress ? 'devicePanel.phone.pickFound' : 'devicePanel.phone.typeAddress')}
        </Button>
      )}
      <Field label={t('devicePanel.phone.code')}>
        {(id) => (
          <div className="flex gap-2">
            <Input
              id={id}
              mono
              value={form.code}
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              className="max-w-32"
              onChange={(event) => form.setCode(event.target.value.replace(/\D/g, ''))}
              data-testid="connect-phone-code-input"
            />
            <Button
              type="submit"
              disabled={!form.request || active}
              data-testid="connect-phone-pair"
            >
              {t('devicePanel.phone.pair')}
            </Button>
          </div>
        )}
      </Field>
      {startError ? <StartFailed message={startError} /> : <PairingStatus pairing={pairing} />}
    </form>
  );
}
