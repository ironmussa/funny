import { log } from '../lib/logger.js';
import { ensurePrivateDirectory } from '../lib/private-directory.js';
import { tmpAssetsPathFor } from './thread-context.js';

/** The user's previewable-assets folder, created and private, or undefined when it cannot be trusted. */
export function usableAssetsDir(userId: string): string | undefined {
  return ensurePrivateDirectory(tmpAssetsPathFor(userId)).match(
    (dir) => dir,
    (reason) => {
      log.warn('Per-user assets folder not used', { namespace: 'media', userId, reason });
      return undefined;
    },
  );
}
