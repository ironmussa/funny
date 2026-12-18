import type { JsonObject } from '../json.js';
/**
 * Test fixtures (openspec board-artifacts): one block of each kind a board
 * holds, which the server's tests accept and the client's tests draw with the
 * canvas, so an upgrade of one Whiteboard package without the other fails CI.
 * Imported by tests only.
 */
import type { BoardBlockType } from './artifacts.js';

export const ACCEPTED_BOARD_BLOCKS: Record<BoardBlockType, JsonObject> = {
  markdown: { type: 'markdown', markdown: '# Title\n\nSome **text** with `code`.' },
  code: { type: 'code', text: 'const a = 1;', language: 'ts' },
  divider: { type: 'divider' },
  sequence: {
    type: 'sequence',
    title: 'Login',
    actors: { b: 'Browser', s: 'Server' },
    steps: [
      { from: 'b', to: 's', label: 'POST /login', explanation: 'Sends the form.' },
      { from: 's', to: 'b', label: 'cookie', style: 'return', code: { text: 'Set-Cookie' } },
    ],
  },
  flow_diagram: {
    type: 'flow_diagram',
    title: 'Pick a runner',
    nodes: [
      { key: 'a', label: 'Request', kind: 'terminal' },
      { key: 'b', label: 'Online?', kind: 'decision' },
    ],
    edges: [{ from: 'a', to: 'b', label: 'check' }],
  },
  callout: {
    type: 'callout',
    tone: 'info',
    children: [{ type: 'markdown', markdown: 'Inside a callout.' }],
  },
  section: {
    type: 'section',
    title: 'A section',
    children: [{ type: 'markdown', markdown: 'Inside a section.' }],
  },
};
