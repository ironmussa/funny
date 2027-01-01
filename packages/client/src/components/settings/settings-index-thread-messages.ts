/**
 * The thread message part of the settings index (`settings-index.ts`, openspec
 * `settings-filter`): Preferences › General's limits on the messages threads
 * send each other (`ThreadMessageLimitsSetting`).
 * `scripts/fitness/check-settings-index.ts` reads this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

const KEYWORDS = ['thread', 'hilo', 'message', 'mensaje', 'mensagem', 'limit', 'límite', 'agent'];

export const THREAD_MESSAGE_ENTRIES = [
  {
    id: 'general.thread-message-chain',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.threadMessageChain',
    description: 'settings.threadMessageChainDesc',
    keywords: [...KEYWORDS, 'chain', 'cadena', 'ping-pong'],
  },
  {
    id: 'general.thread-message-per-hour',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.threadMessagePerHour',
    description: 'settings.threadMessagePerHourDesc',
    keywords: [...KEYWORDS, 'hour', 'hora'],
  },
  {
    id: 'general.thread-message-held',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.threadMessageHeld',
    description: 'settings.threadMessageHeldDesc',
    keywords: [...KEYWORDS, 'held', 'retenidos', 'approval'],
  },
  {
    id: 'general.thread-message-length',
    scope: 'preferences',
    page: 'general',
    kind: 'row',
    title: 'settings.threadMessageLength',
    description: 'settings.threadMessageLengthDesc',
    keywords: [...KEYWORDS, 'length', 'largo', 'characters'],
  },
] as const satisfies readonly SettingsIndexEntry[];
