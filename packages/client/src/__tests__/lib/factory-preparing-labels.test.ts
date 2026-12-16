import { describe, expect, test } from 'bun:test';

import i18next from 'i18next';

import { factoryRunReasonText, factoryRunStateLabel } from '@/lib/factory-run-labels';

/** An i18next with no resources: every text is its fallback, with its values filled in. */
const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: {}, initAsync: false });
const t = i18n.t.bind(i18n);

describe('a preparing run on the board (worktree-setup-queue)', () => {
  test('says its queue place, or that it waits for a slot', () => {
    expect(factoryRunReasonText(t, { kind: 'preparing-queued', queue: 'setup', position: 2 })).toBe(
      'Preparing the worktree (2nd in queue)',
    );
    expect(factoryRunReasonText(t, { kind: 'preparing' })).toBe('Preparing the worktree');
    expect(factoryRunReasonText(t, { kind: 'preparing-ready' })).toBe(
      'Worktree ready, waiting for a free slot',
    );
  });

  test('its state is Preparing', () => {
    expect(factoryRunStateLabel(t, 'preparing')).toBe('Preparing');
  });
});
