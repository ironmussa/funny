/**
 * What a run waiting for CI shows of its pull request's checks while they run:
 * how many passed out of how many, red as soon as one fails, and each check
 * in the tooltip. Read from the pull request detail the card polls.
 */
import type { CICheck, PRDetail } from '@funny/shared';
import type { TFunction } from 'i18next';

import type { LabelBadgeTone } from '@/components/ui/label-badge';

const FAILED: ReadonlySet<CICheck['conclusion']> = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
]);

export interface LiveCiChip {
  label: string;
  tone: LabelBadgeTone;
  detail: string;
}

function checkLine(check: CICheck): string {
  if (check.status !== 'completed') return `◌ ${check.name}`;
  if (FAILED.has(check.conclusion)) return `✗ ${check.name}`;
  return `✓ ${check.name}`;
}

/** The live CI chip, or null while the detail has no checks to count. */
export function liveCiChip(
  t: TFunction,
  detail: Pick<PRDetail, 'checks' | 'checks_passed' | 'checks_failed' | 'checks_pending'>,
): LiveCiChip | null {
  const total = detail.checks_passed + detail.checks_failed + detail.checks_pending;
  if (total === 0) return null;
  const tone: LabelBadgeTone =
    detail.checks_failed > 0 ? 'danger' : detail.checks_pending > 0 ? 'info' : 'success';
  const label =
    detail.checks_failed > 0
      ? t('factoryBoard.ci.liveFailed', 'CI {{passed}}/{{total}} · {{failed}} failed', {
          passed: detail.checks_passed,
          total,
          failed: detail.checks_failed,
        })
      : t('factoryBoard.ci.live', 'CI {{passed}}/{{total}}', {
          passed: detail.checks_passed,
          total,
        });
  // Failed first, then running, then passed: what needs looking at on top.
  const rank = (check: CICheck) =>
    check.status !== 'completed' ? 1 : FAILED.has(check.conclusion) ? 0 : 2;
  const lines = [...detail.checks].sort((a, b) => rank(a) - rank(b)).map(checkLine);
  return { label, tone, detail: lines.join('\n') };
}
