import { describe, expect, test } from 'bun:test';

import { agentActivityLabel, formatActivitySize } from '@/components/thread/agent-activity-label';

// SAFETY: i18next's TFunction is branded; the label calls t(key) or t(key, options).
const t = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key} ${JSON.stringify(opts)}` : key) as any;

describe('agentActivityLabel', () => {
  test('names the tool whose input is being generated, with its size', () => {
    expect(agentActivityLabel({ phase: 'tool_input', toolName: 'Write', chars: 8602 }, t)).toBe(
      'thread.activity.tool_input {"tool":"tools.writeFile"} · 8.4 KB',
    );
  });

  test('leaves the size out while the block is empty', () => {
    expect(agentActivityLabel({ phase: 'thinking', chars: 0 }, t)).toBe('thread.activity.thinking');
  });

  test('says which attempt is retried and the HTTP status when there was one', () => {
    expect(
      agentActivityLabel(
        { phase: 'retrying', attempt: 2, maxRetries: 10, retryDelayMs: 8000, errorStatus: 529 },
        t,
      ),
    ).toContain('thread.activity.retryingStatus');
    expect(
      agentActivityLabel({ phase: 'retrying', attempt: 1, maxRetries: 10, retryDelayMs: 500 }, t),
    ).toContain('thread.activity.retrying {');
  });

  test('formats sizes in bytes, then kilobytes', () => {
    expect(formatActivitySize(840)).toBe('840 B');
    expect(formatActivitySize(2048)).toBe('2.0 KB');
  });
});
