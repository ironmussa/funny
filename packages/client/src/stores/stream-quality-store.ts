import {
  DEFAULT_STREAM_QUALITY,
  parseStreamQuality,
  type StreamQuality,
} from '@funny/shared/stream-quality';
import { create } from 'zustand';

import { metric } from '@/lib/telemetry';

/** The live pictures a panel shows: the browser's page, the desktop's screen, an Android device's. */
export type StreamSource = 'browser' | 'desktop' | 'device';

/**
 * The picture quality the user chose for each live stream, saved on this
 * device. One choice per stream: a phone on a slow connection may want the
 * desktop at Data saver and the browser at Auto. Each panel sends its level to
 * the runner, which decides what it means (`runtime/services/stream-profiles.ts`).
 */
interface StreamQualityState {
  quality: Record<StreamSource, StreamQuality>;
  setQuality: (source: StreamSource, quality: StreamQuality) => void;
}

/** The browser's key is the one its panel used before the choice was shared. */
const STORAGE_KEYS: Record<StreamSource, string> = {
  browser: 'browser_panel_stream_quality',
  desktop: 'desktop_panel_stream_quality',
  device: 'device_panel_stream_quality',
};

function readQuality(source: StreamSource): StreamQuality {
  try {
    return parseStreamQuality(localStorage.getItem(STORAGE_KEYS[source])) ?? DEFAULT_STREAM_QUALITY;
  } catch {
    // localStorage unavailable
    return DEFAULT_STREAM_QUALITY;
  }
}

export const useStreamQualityStore = create<StreamQualityState>()((set) => ({
  quality: {
    browser: readQuality('browser'),
    desktop: readQuality('desktop'),
    device: readQuality('device'),
  },
  setQuality: (source, quality) => {
    try {
      localStorage.setItem(STORAGE_KEYS[source], quality);
    } catch {
      // localStorage unavailable
    }
    set((state) => ({ quality: { ...state.quality, [source]: quality } }));
    metric('stream.quality_changed', 1, {
      unit: '1',
      type: 'sum',
      attributes: { source, quality },
    });
  },
}));

/** The level the user chose for a stream. */
export function useStreamQuality(source: StreamSource): StreamQuality {
  return useStreamQualityStore((state) => state.quality[source]);
}
