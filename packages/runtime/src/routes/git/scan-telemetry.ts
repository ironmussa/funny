/**
 * One `git.scan` span per working-tree scan the runner really ran, whoever
 * asked: the route spans (`git.status_summary`, `git.diff_summary`, …) also
 * time answers served from a cache, and cannot tell waiting from scanning.
 */
import { setCheckoutScanListener } from '@funny/core/git/checkout-scan';

import { startSpan } from '../../lib/telemetry.js';

setCheckoutScanListener(({ kind, cwd }) => {
  const span = startSpan('git.scan', { attributes: { kind, cwd } });
  return ({ queuedMs, files, error }) => {
    span.attributes.queued_ms = queuedMs;
    if (files !== undefined) span.attributes.files = files;
    span.end(error === undefined ? 'ok' : 'error', error);
  };
});
