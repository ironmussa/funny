import type { BrowserDownloadEvent as DownloadEvent } from '@funny/core/chrome';
/**
 * Route a host's download events to the session they belong to (openspec
 * `browser-downloads`). A download begins in a frame; the main frame's id is
 * the tab's target id, so it belongs to the session whose tab (or a background
 * tab it left behind) has that id. Later progress events carry only the guid.
 */
import type { WSBrowserSessionDownloadData, WSEvent } from '@funny/shared';

import { metric } from '../../lib/telemetry.js';
import { wsBroker } from '../ws-broker.js';
import {
  DOWNLOAD_BYTE_CAP,
  type DownloadRecord,
  discardDownload,
  downloadsDirFor,
  finalizeDownload,
} from './downloads.js';
import { hostKindOf, sessionTargetIds, type BrowserSession } from './session-record.js';

export interface DownloadRoutingDeps {
  /** The user's open sessions. */
  sessionsOf(userId: string): Iterable<BrowserSession>;
  /** The user's downloads folder (where the host saves files under their guid). */
  dirOf(userId: string): string;
  /** Cancel a download on the user's host. */
  cancel(userId: string, guid: string): void;
  /** A session's download changed: tell the panel. */
  onChange(session: BrowserSession, record: DownloadRecord): void;
}

/** A read-only thread's session (D7): it downloads nothing. */
function isReadOnlySession(session: BrowserSession): boolean {
  return session.backend.session.readOnly;
}

function ownsTarget(session: BrowserSession, targetId: string | undefined): boolean {
  if (!targetId) return false;
  return sessionTargetIds(session).includes(targetId);
}

export class DownloadRouter {
  /** Which session each download belongs to: `${userId}:${guid}` → session id. */
  private owners = new Map<string, string>();

  constructor(private readonly deps: DownloadRoutingDeps) {}

  handle(userId: string, event: DownloadEvent): void {
    const key = `${userId}:${event.guid}`;
    if (event.kind === 'begin') {
      const sessions = [...this.deps.sessionsOf(userId)];
      // A download from a subframe, or of a tab no session tracks, goes to the
      // user's only session when there is one; otherwise nobody is told.
      const owner =
        sessions.find((s) => ownsTarget(s, event.frameId)) ??
        (sessions.length === 1 ? sessions[0] : undefined);
      if (!owner) return;
      this.owners.set(key, owner.sessionId);
      let record = owner.downloads.begin({
        id: event.guid,
        name: event.suggestedFilename,
        url: event.url,
      });
      if (isReadOnlySession(owner)) {
        // A read-only thread's click downloads too (an action policy stops only
        // agent-browser's `download` command): refuse it here, before it lands.
        this.deps.cancel(userId, event.guid);
        record =
          owner.downloads.update(event.guid, {
            outcome: 'canceled',
            reason: 'read-only threads cannot download files',
          }) ?? record;
      }
      this.deps.onChange(owner, record);
      return;
    }

    const sessionId = this.owners.get(key);
    const session = [...this.deps.sessionsOf(userId)].find((s) => s.sessionId === sessionId);
    if (!session) {
      if (event.state !== 'inProgress') this.owners.delete(key);
      return;
    }
    const record = this.progress(userId, session, event);
    if (record) this.deps.onChange(session, record);
    if (event.state !== 'inProgress') this.owners.delete(key);
  }

  private progress(
    userId: string,
    session: BrowserSession,
    event: Extract<DownloadEvent, { kind: 'progress' }>,
  ): DownloadRecord | undefined {
    const { downloads } = session;
    const current = downloads.get(event.guid);
    if (!current) return undefined;
    const dir = this.deps.dirOf(userId);
    if (current.outcome === 'canceled') {
      // The host may finish it all the same (the cancel failed, or came too
      // late): what was refused is not kept, however it ended.
      if (event.state !== 'inProgress') discardDownload(dir, event.guid);
      return undefined;
    }
    if (event.state === 'completed') {
      const path = finalizeDownload(dir, event.guid, current.name);
      return path
        ? downloads.update(event.guid, { outcome: 'completed', bytes: event.receivedBytes, path })
        : downloads.update(event.guid, { outcome: 'failed', reason: 'the file is gone' });
    }
    if (event.state === 'canceled') {
      discardDownload(dir, event.guid);
      return downloads.update(event.guid, { outcome: 'canceled', bytes: event.receivedBytes });
    }
    const others = downloads.totalBytes() - current.bytes;
    if (others + event.receivedBytes > DOWNLOAD_BYTE_CAP) {
      this.deps.cancel(userId, event.guid);
      return downloads.update(event.guid, {
        outcome: 'canceled',
        reason: 'the session went over its download limit',
      });
    }
    downloads.update(event.guid, { bytes: event.receivedBytes });
    return undefined;
  }
}

/** The session manager's router: the user's folder on this runner, a metric per finished download. */
export function sessionDownloadRouter(
  sessions: ReadonlyMap<string, BrowserSession>,
  hosts: { cancelDownload(userId: string, guid: string): void },
): DownloadRouter {
  return new DownloadRouter({
    sessionsOf: (userId) => [...sessions.values()].filter((s) => s.userId === userId),
    dirOf: (userId) => downloadsDirFor(userId),
    cancel: (userId, guid) => hosts.cancelDownload(userId, guid),
    onChange: (session, record) => {
      wsBroker.emitToUser(session.userId, downloadEventOf(session, record));
      if (record.outcome === 'in-progress') return;
      metric('browser_session.downloads', 1, {
        unit: '1',
        type: 'sum',
        attributes: { outcome: record.outcome, host: hostKindOf(session) },
      });
    },
  });
}

/** The panel's event for a session download: no path (the file stays on the runner). */
export function downloadEventOf(
  session: Pick<BrowserSession, 'sessionId' | 'threadId'>,
  record: DownloadRecord,
): Extract<WSEvent, { type: 'browser-session:download' }> {
  const data: WSBrowserSessionDownloadData = {
    sessionId: session.sessionId,
    id: record.id,
    name: record.name,
    bytes: record.bytes,
    outcome: record.outcome,
    startedAt: record.startedAt,
  };
  if (session.threadId) data.threadId = session.threadId;
  if (record.reason) data.reason = record.reason;
  if (record.endedAt !== undefined) data.endedAt = record.endedAt;
  return { type: 'browser-session:download', threadId: '', data };
}
