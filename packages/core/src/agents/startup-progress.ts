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
 */
export function createStartupTracker(emit: (msg: CLIStartupMessage) => void = () => {}) {
  let over = false;
  const started = new Map<string, Set<string>>();
  const finished = new Map<string, Set<string>>();

  const hooks = (event: string): CLIStartupMessage => ({
    type: 'startup',
    phase: 'hooks',
    hookEvent: event,
    hooksDone: finished.get(event)?.size ?? 0,
    hooksTotal: started.get(event)?.size ?? 0,
  });
  const add = (map: Map<string, Set<string>>, event: string, id: string) => {
    const ids = map.get(event) ?? new Set<string>();
    ids.add(id);
    map.set(event, ids);
  };

  const step = (msg: StartupSdkMessage): CLIStartupMessage | null => {
    if (over) return null;
    if (msg.type === 'assistant' || msg.type === 'result') {
      over = true;
      return null;
    }
    if (msg.type !== 'system') return null;
    const event = msg.hook_event;
    const id = msg.hook_id;
    if (msg.subtype === 'hook_started' && event && id) {
      add(started, event, id);
      return hooks(event);
    }
    if (msg.subtype === 'hook_response' && event && id) {
      add(started, event, id);
      add(finished, event, id);
      return hooks(event);
    }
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
