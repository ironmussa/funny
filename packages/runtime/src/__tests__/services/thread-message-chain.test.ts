/** How deep the chain of thread messages behind a turn is (openspec thread-message-steer). */
import { describe, expect, test } from 'bun:test';

import {
  deepenTurnChain,
  startTurnChain,
  turnChainDepth,
} from '../../services/thread-message-chain.js';

const from = (chainDepth: number) => ({ id: 'm', fromThreadId: 'a', fromTitle: 'A', chainDepth });

describe('the chain of a redirected turn', () => {
  test('is as deep as the deeper of the turn and the message', () => {
    startTurnChain('t', null);
    deepenTurnChain('t', from(2));
    expect(turnChainDepth('t')).toBe(2);
    deepenTurnChain('t', from(1));
    expect(turnChainDepth('t')).toBe(2);
    startTurnChain('t', null);
    expect(turnChainDepth('t')).toBe(0);
  });
});
