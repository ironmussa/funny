import type { TFunction } from 'i18next';
import { useEffect, useRef, useState } from 'react';

import { toast } from '@/components/ui/toast';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { api } from '@/lib/api';
import { toastError } from '@/lib/toast-error';

import type { ViewState } from './clone-view-state';

interface DeviceFlowDeps {
  t: TFunction;
  loadGhUser: () => Promise<void>;
  setView: (view: ViewState) => void;
}

/** GitHub's device flow: shows the user code and polls until it is approved. */
export function useDeviceFlow({ t, loadGhUser, setView }: DeviceFlowDeps) {
  const [userCode, setUserCode] = useState('');
  const [verificationUri, setVerificationUri] = useState('');
  const [codeCopied, copyCode] = useCopyToClipboard();
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
  };

  // Cleanup poll timer on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  const startPolling = (code: string, interval: number) => {
    stopPolling();

    pollTimerRef.current = setInterval(
      async () => {
        const result = await api.githubPoll(code);
        if (result.isErr()) return;

        const data = result.value;
        if (data.status === 'success') {
          stopPolling();
          await loadGhUser();
          setView('repos');
          toast.success(t('github.connected', { login: '' }));
        } else if (data.status === 'expired' || data.status === 'denied') {
          stopPolling();
          toast.error(t(`github.deviceFlow.${data.status}`));
          setView('connect');
        } else if (data.interval) {
          // slow_down: increase interval
          stopPolling();
          startPolling(code, data.interval);
        }
      },
      (interval + 1) * 1000,
    );
  };

  const startDeviceFlow = async () => {
    const result = await api.githubStartDevice();
    if (result.isErr()) {
      toastError(result.error, 'cloneRepo');
      return;
    }

    const data = result.value;
    setUserCode(data.user_code);
    setVerificationUri(data.verification_uri);
    setView('device-flow');
    startPolling(data.device_code, data.interval);
  };

  return {
    userCode,
    verificationUri,
    codeCopied,
    copyCode: () => copyCode(userCode),
    startDeviceFlow,
    cancel: () => {
      stopPolling();
      setView('connect');
    },
  };
}
