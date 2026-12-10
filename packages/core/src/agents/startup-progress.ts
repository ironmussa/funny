import type { CLIStartupMessage } from './types.js';

/** The SDK message fields the start tracker reads. */
interface StartupSdkMessage {
  type: string;
  subtype?: string;
  hook_id?: string;
  hook_event?: string;
}

/**
 * Turns the Claude SDK's start messages into {@link CLIStartupMessage}s: each
 * start hook that begins or ends (`hook_started` / `hook_response`, per hook
 * event), then `requesting` once the session's `init` arrives. It goes quiet
 * at the process's first assistant message or result, so the hook messages of
 * later tool calls are not reported as a start. Creating it reports
 * `launching`; every step goes to `emit` and is also returned.
 *
 * A hooks step also says how long the oldest hook still running has run
 * (`hookWaitMs`). The SDK names no hook (every one is `SessionStart:startup`),
 * so the time is all it can tell about a hook that holds the start.
 */
export function createStartupTracker(
  emit: (msg: CLIStartupMessage) => void = () => {},
  now: () => number = Date.now,
) {
  let over = false;
  const started = new Map<string, Set<string>>();
  const finished = new Map<string, Set<string>>();
  /** hook id → when it started, while it runs. */
  const running = new Map<string, number>();

  const oldestRunningMs = (): number | undefined => {
    if (running.size === 0) return undefined;
    return Math.max(0, now() - Math.min(...running.values()));
  };

  const hooks = (event: string): CLIStartupMessage => {
    const msg: CLIStartupMessage = {
      type: 'startup',
      phase: 'hooks',
      hookEvent: event,
      hooksDone: finished.get(event)?.size ?? 0,
      hooksTotal: started.get(event)?.size ?? 0,
    };
    const waitMs = oldestRunningMs();
    if (waitMs !== undefined) msg.hookWaitMs = waitMs;
    return msg;
  };
  const add = (map: Map<string, Set<string>>, event: string, id: string) => {
    const ids = map.get(event) ?? new Set<string>();
    ids.add(id);
    map.set(event, ids);
  };

  /** A start hook beginning (`hook_started`) or ending (`hook_response`). */
  const hookStep = (msg: StartupSdkMessage): CLIStartupMessage | null => {
    const event = msg.hook_event;
    const id = msg.hook_id;
    if (!event || !id) return null;
    add(started, event, id);
    if (msg.subtype === 'hook_response') {
      add(finished, event, id);
      running.delete(id);
    } else if (!finished.get(event)?.has(id)) {
      running.set(id, now());
    }
    return hooks(event);
  };

  const step = (msg: StartupSdkMessage): CLIStartupMessage | null => {
    if (over) return null;
    if (msg.type === 'assistant' || msg.type === 'result') {
      over = true;
      return null;
    }
    if (msg.type !== 'system') return null;
    if (msg.subtype === 'hook_started' || msg.subtype === 'hook_response') return hookStep(msg);
    if (msg.subtype === 'init') return { type: 'startup', phase: 'requesting' };
    return null;
  };

  emit({ type: 'startup', phase: 'launching' });
  return {
    next(msg: StartupSdkMessage): CLIStartupMessage | null {
      const progress = step(msg);
      if (progress) emit(progress);
      return progress;
    },
  };
}
