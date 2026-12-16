export const INSTANCE_ID_ARG_PREFIX = '--funny-instance-id=';

export interface WebContentsLike {
  readonly id: number;
}

export interface IpcSenderFrameLike {
  readonly url: string;
}

export interface IpcEventLike {
  readonly sender: WebContentsLike;
  readonly senderFrame?: IpcSenderFrameLike | null;
}

function tryParseOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin === 'null' ? null : parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Verify that an IPC invocation came from the main client WebContents
 * currently showing the configured funny server origin.
 */
export function isAuthorizedClientSender(
  event: IpcEventLike,
  clientWebContents: WebContentsLike | null,
  allowedOrigin: string,
): boolean {
  if (!clientWebContents || event.sender !== clientWebContents) {
    return false;
  }
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) {
    return false;
  }
  return tryParseOrigin(frameUrl) === allowedOrigin;
}

/**
 * Verify that a recovery-channel IPC invocation came from the main client
 * WebContents showing either the configured server origin or the in-app
 * recovery screen (when recovery mode is active).
 */
export function isAuthorizedRecoverySender(
  event: IpcEventLike,
  clientWebContents: WebContentsLike | null,
  allowedOrigin: string,
  recoveryActive: boolean,
): boolean {
  if (!clientWebContents || event.sender !== clientWebContents) {
    return false;
  }
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) {
    return false;
  }
  if (tryParseOrigin(frameUrl) === allowedOrigin) {
    return true;
  }
  return recoveryActive && frameUrl.startsWith('data:text/html');
}

/**
 * Return true when a navigation target should be opened in the OS browser
 * instead of navigating the funny client window away from its configured origin.
 */
export function shouldOpenExternally(targetUrl: string, allowedOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  return parsed.origin !== allowedOrigin;
}

const ALLOWED_CLIENT_PERMISSIONS = new Set([
  'local-fonts',
  'clipboard-sanitized-write',
  'clipboard-read',
  'notifications',
]);

/** What a `media` request asks for (Electron's `MediaAccessPermissionRequest`). */
export interface PermissionRequestDetails {
  mediaTypes?: readonly string[];
}

/**
 * Microphone only: voice dictation in the prompt input. A request that also
 * asks for the camera (or names no media type) is refused.
 */
function isMicrophoneOnly(details: PermissionRequestDetails | undefined): boolean {
  const types = details?.mediaTypes ?? [];
  return types.length > 0 && types.every((type) => type === 'audio');
}

/**
 * Grant only safe client-UI permissions (`local-fonts`, clipboard, notifications,
 * the microphone) and only to the configured client window origin.
 */
export function isPermissionAllowed(
  permission: string,
  requestingOrigin: string,
  allowedOrigin: string,
  details?: PermissionRequestDetails,
): boolean {
  const known =
    ALLOWED_CLIENT_PERMISSIONS.has(permission) ||
    (permission === 'media' && isMicrophoneOnly(details));
  if (!known) {
    return false;
  }
  return tryParseOrigin(requestingOrigin) === allowedOrigin;
}

export function extractInstanceIdFromArgv(argv: readonly string[]): string {
  for (const arg of argv) {
    if (arg.startsWith(INSTANCE_ID_ARG_PREFIX)) {
      const value = arg.slice(INSTANCE_ID_ARG_PREFIX.length).trim();
      if (value) return value;
    }
  }
  return '';
}
