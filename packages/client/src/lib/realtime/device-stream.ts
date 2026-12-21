import type { WSDeviceStreamFrameData, WSDeviceStreamStateData } from '@funny/shared';

import { deviceApi } from '@/lib/api/device';
import { createClientLogger } from '@/lib/client-logger';
import { createWebCodecsStreamVideo } from '@/lib/realtime/stream-video';
import { useDeviceStreamStore } from '@/stores/device-stream-store';
import { useStreamQualityStore } from '@/stores/stream-quality-store';

/**
 * The Device panel's live video: the device's own H.264 stream
 * (`device-session:stream`, one access unit per event), decoded with WebCodecs
 * and drawn on the panel's canvas, in place of one capture per frame.
 *
 * A device's recorder sends a keyframe when it starts and then only every ten
 * seconds of motion. So whenever the decoder waits for one (the panel just
 * opened, a frame was lost, the decoder failed), the runner is asked for a
 * fresh start, which brings a keyframe at once.
 */

const log = createClientLogger('device-stream');
/** A start takes a moment to bring its keyframe: do not ask again before this. */
const KEYFRAME_ASK_MS = 2_000;

let lastKeyframeAsk = 0;

/**
 * Start or renew the video of the device this tab shows, at the quality the
 * user chose (another quality makes the runner start the recorder again).
 * `fresh` asks the runner for a keyframe, at most once per KEYFRAME_ASK_MS.
 */
export function requestDeviceStream(fresh: boolean): void {
  const { serial, unavailable } = useDeviceStreamStore.getState();
  if (!serial || unavailable) return;
  if (fresh) {
    const now = Date.now();
    if (now - lastKeyframeAsk < KEYFRAME_ASK_MS) return;
    lastKeyframeAsk = now;
  }
  const quality = useStreamQualityStore.getState().quality.device;
  void deviceApi.stream('start', serial, { quality, fresh }).match(
    (answer) => {
      const store = useDeviceStreamStore.getState();
      // The panel moved to another device while the runner answered.
      if (store.serial !== serial) return;
      if (answer.state === 'unavailable') {
        log.info('device stream unavailable', { serial, reason: answer.reason });
        store.markUnavailable();
        return;
      }
      if (answer.deviceWidth && answer.deviceHeight) {
        store.applyDevice({ width: answer.deviceWidth, height: answer.deviceHeight });
      }
    },
    (error) => log.warn('device stream start failed', { serial, error: error.message }),
  );
}

/** The decoder of this tab's live device video. */
export const deviceStreamVideo = createWebCodecsStreamVideo({
  onSize: (size) => useDeviceStreamStore.getState().applyVideo(size),
  onKeyNeeded: () => requestDeviceStream(true),
});

/** Show a device's video from now on (null: none). The next start may ask for its keyframe at once. */
export function showDeviceStream(serial: string | null): void {
  deviceStreamVideo.reset();
  lastKeyframeAsk = 0;
  if (serial) useDeviceStreamStore.getState().begin(serial);
  else useDeviceStreamStore.getState().end();
}

/** A video frame arrived from the server. */
export function pushDeviceStreamFrame(data: WSDeviceStreamFrameData): void {
  // Another tab's device, or the frames still on their way after this tab stopped.
  if (data.serial !== useDeviceStreamStore.getState().serial) return;
  deviceStreamVideo.push(data);
}

/** The runner says the video stopped or cannot be made. */
export function applyDeviceStreamState(data: WSDeviceStreamStateData): void {
  const store = useDeviceStreamStore.getState();
  if (data.serial !== store.serial) return;
  if (data.state === 'unavailable') {
    log.info('device stream unavailable', { serial: data.serial, reason: data.reason });
    deviceStreamVideo.reset();
    store.markUnavailable();
    return;
  }
  if (data.state !== 'stopped') return;
  // Stopped by another tab, or lapsed while this tab was hidden: back to
  // single captures until the video is running again.
  deviceStreamVideo.reset();
  store.clearVideo();
  if (!document.hidden) requestDeviceStream(false);
}
