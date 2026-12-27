/**
 * The factory's words for a run held by other issues are the same on every
 * surface: the card's label, its tooltip and the detail panel all say
 * "Waiting for #X" (it moves on by itself) or "Blocked by #X" (it needs a
 * person), and only a "Blocked by" is red. Once the card said "Same files as"
 * and "After" while its tooltip said "Waiting for", and the blocker's chip said
 * "Blocks" for a run that only waited its turn.
 */
import { describe, expect, test } from 'bun:test';

import i18next from 'i18next';

import { factoryRunGateChips } from '@/components/factory-board/run-gates';
import { buildFactoryRun } from '@/data/factory/testing';
import type { FactoryWaitReason } from '@/lib/api/factory';
import {
  factoryWaitReasonText,
  factoryWaitShortLabel,
  factoryWaitVerb,
} from '@/lib/factory-run-labels';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: {}, initAsync: false });
const t = i18n.t.bind(i18n);

type Kind = FactoryWaitReason['kind'];

/** Every kind, so a new one fails to compile here until it is given its words. */
const KINDS: Record<Kind, true> = {
  'blocker-not-sent': true,
  'blocker-in-progress': true,
  'blocker-waiting-merge': true,
  'blocker-failed': true,
  'blocker-other-repo': true,
  circular: true,
  'blockers-unreadable': true,
  'proof-not-configured': true,
  'paths-overlap': true,
  'paths-awaiting-approval': true,
  'no-free-slot': true,
  'lane-ambiguous': true,
  'lane-invalid': true,
  'blocker-on-other-branch': true,
  'base-incident': true,
  'base-missing': true,
  'account-limit': true,
  'account-usage': true,
  'ci-limit': true,
};

const VERB_TEXT = { waiting: 'Waiting for', blocked: 'Blocked by' } as const;

const issueKinds = (Object.keys(KINDS) as Kind[]).filter((kind) => factoryWaitVerb(kind));

function waitChip(kind: Kind) {
  const run = buildFactoryRun({ state: 'requested', waitReason: { kind, blockers: [604] } });
  return factoryRunGateChips(t, run).find((chip) => chip.id === 'wait');
}

describe('the words for a run held by other issues', () => {
  test.each(issueKinds)('%s: the label, its tooltip and the detail use one verb', (kind) => {
    const verb = VERB_TEXT[factoryWaitVerb(kind)!];
    const reason = { kind, blockers: [604] };
    expect(factoryWaitShortLabel(t, reason)).toStartWith(`${verb} #604`);
    expect(factoryWaitReasonText(t, reason)).toStartWith(`${verb} `);
    const chip = waitChip(kind);
    expect(chip?.label).toStartWith(`${verb} #604`);
    expect(chip?.detail).toStartWith(`${verb} `);
  });

  test.each(issueKinds)('%s: only a run that needs a person is red', (kind) => {
    expect(waitChip(kind)?.tone === 'fail').toBe(factoryWaitVerb(kind) === 'blocked');
  });

  test("a wait on GitHub's limits names them, and is not red: it starts by itself", () => {
    const waitReason: FactoryWaitReason = {
      kind: 'ci-limit',
      blockers: [],
      detail: 'actions-budget, artifact-quota',
    };
    expect(factoryWaitReasonText(t, waitReason)).toBe(
      'GitHub is not running this repository’s CI (Actions budget, Artifact storage full). The factory’s notice says what to change',
    );
    const run = buildFactoryRun({ state: 'requested', waitReason });
    expect(factoryRunGateChips(t, run).find((chip) => chip.id === 'wait')).toMatchObject({
      label: 'GitHub is not running CI',
      tone: 'warn',
    });
  });

  // Issue #799.
  test("a wait on the account's 5-hour usage says until when, not that the limit was reached", () => {
    const detail = '2026-12-27T19:40:00.000Z';
    const time = new Date(detail).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const waitReason: FactoryWaitReason = { kind: 'account-usage', blockers: [], detail };
    const text = factoryWaitReasonText(t, waitReason);
    expect(text).toContain('5-hour usage');
    expect(text).toContain(time);
    expect(text).not.toMatch(/limit|reached|cut/i);
    expect(factoryWaitReasonText(t, { kind: 'account-usage', blockers: [] })).toContain(
      'reset time unknown',
    );
    // It starts by itself: neither red nor waiting for a person.
    const run = buildFactoryRun({ state: 'requested', waitReason });
    expect(factoryRunGateChips(t, run).find((chip) => chip.id === 'wait')).toMatchObject({
      label: '5-hour usage at the threshold',
      tone: 'neutral',
      detail: text,
    });
  });

  test('a wait on the same files says so after the issue', () => {
    expect(factoryWaitShortLabel(t, { kind: 'paths-overlap', blockers: [604] })).toBe(
      'Waiting for #604 · same files',
    );
  });
});
