import { useEffect, useRef } from 'react';

import { deviceApi } from '@/lib/api/device';
import { createClientLogger } from '@/lib/client-logger';
import { requestDeviceStream, showDeviceStream } from '@/lib/realtime/device-stream';
import { canDecodeStreamVideo } from '@/lib/realtime/stream-video';
import { useDeviceStreamStore } from '@/stores/device-stream-store';
import { useStreamQuality } from '@/stores/stream-quality-store';

const log = createClientLogger('device-stream');
/** Under the runner's 20 s keepalive; each renewal also notices a turned screen. */
const RENEW_MS = 5_000;

interface Size {
  width: number;
  height: number;
}

/** The live video of a device, as the panel shows it. */
export interface DeviceStreamView {
  /** The video's size once a frame is on the canvas; null while the panel shows captures. */
  video: Size | null;
  /** The device screen's size in its own pixels, for mapping taps. */
  device: Size | null;
}

/**
 * Keep the live video of `serial` running while the panel shows it live, in a
 * browser that decodes video. Unmounting, pausing or another device stops it;
 * a hidden tab stops renewing it, so the runner ends it, and asks for it again
 * when the tab is back.
 */
export function useDeviceStream(serial: string, live: boolean): DeviceStreamView {
  const video = useDeviceStreamStore((state) => state.video);
  const device = useDeviceStreamStore((state) => state.device);
  const quality = useStreamQuality('device');
  const active = live && canDecodeStreamVideo();

  useEffect(() => {
    if (!active) return;
    showDeviceStream(serial);
    requestDeviceStream(true);
    const timer = setInterval(() => {
      if (!document.hidden) requestDeviceStream(false);
    }, RENEW_MS);
    const onVisibility = () => {
      if (!document.hidden) requestDeviceStream(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      showDeviceStream(null);
      void deviceApi.stream('stop', serial).match(
        () => {},
        (error) => log.warn('device stream stop failed', { serial, error: error.message }),
      );
    };
  }, [serial, active]);

  // Another quality: the runner starts the recorder again with it, and the
  // video goes on from the new recorder's keyframe.
  const sentQuality = useRef(quality);
  useEffect(() => {
    const changed = sentQuality.current !== quality;
    sentQuality.current = quality;
    if (active && changed) requestDeviceStream(false);
  }, [active, quality]);

  return { video, device };
}
