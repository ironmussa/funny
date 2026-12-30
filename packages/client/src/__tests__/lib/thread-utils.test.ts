import { describe, test, expect, vi } from 'bun:test';

import type { ThreadStatus, GitSyncState, ThreadStage } from '@funny/shared';

import {
  getDisplayThreadStatus,
  statusConfig,
  stageConfig,
  timeAgo,
  gitSyncStateConfig,
  getStatusLabels,
  resolveModelLabel,
  shortTimeAgo,
} from '@/lib/thread-utils';

// A mock translation function that returns the key and any interpolation options
const t = (key: string, opts?: any) => (opts ? `${key}:${JSON.stringify(opts)}` : key);

describe('statusConfig', () => {
  // Includes both real ThreadStatus values and the client-derived
  // 'runner_offline' pseudo-status that statusConfig + getStatusLabels expose.
  const allStatuses: (ThreadStatus | 'runner_offline')[] = [
    'setting_up',
    'idle',
    'pending',
    'running',
    'waiting',
    'completed',
    'failed',
    'stopped',
    'interrupted',
    'runner_offline',
  ];

  test('has an entry for every ThreadStatus', () => {
    for (const status of allStatuses) {
      expect(statusConfig[status]).toBeDefined();
    }
  });

  test('each entry has an icon component', () => {
    for (const status of allStatuses) {
      const { icon } = statusConfig[status];
      expect(icon).toBeDefined();
      // Lucide icons are ForwardRef objects with a render function
      expect(typeof icon === 'function' || typeof icon === 'object').toBe(true);
    }
  });

  test('each entry has a className string', () => {
    for (const status of allStatuses) {
      expect(typeof statusConfig[status].className).toBe('string');
      expect(statusConfig[status].className.length).toBeGreaterThan(0);
    }
  });

  // The spin is not a class on the icon: `Spinner` animates a wrapper, because
  // a turning <svg> repaints the page on every frame.
  test('running is drawn as a spinner, with no animation class of its own', () => {
    expect(statusConfig.running.spinner).toBe('running');
    expect(statusConfig.running.className).not.toContain('animate-spin');
  });

  // A theme-driven token: gray by default, colored where a theme opts in (Minimal).
  test('completed uses the themeable completed-icon color', () => {
    expect(statusConfig.completed.className).toContain('text-thread-icon-completed');
  });

  // Red by default (`--color-red-400`), the pastel red where a theme opts in (Minimal).
  test('failed uses the themeable failed-icon color', () => {
    expect(statusConfig.failed.className).toContain('text-thread-icon-failed');
  });

  // The thread lists show these icons as dots (`.status-glyph-dots`);
  // a status without a dot keeps its icon everywhere.
  test('finished and interrupted statuses carry a dot fill', () => {
    expect(statusConfig.completed.dotClassName).toBe('bg-thread-dot-completed');
    expect(statusConfig.failed.dotClassName).toBe('bg-thread-dot-failed');
    expect(statusConfig.interrupted.dotClassName).toBe('bg-thread-dot-interrupted');
    expect(statusConfig.runner_offline.dotClassName).toBe('bg-thread-dot-interrupted');
    expect(statusConfig.waiting.dotClassName).toBeUndefined();
  });

  // In place of the spinner, a launching or running thread shows a blinking gray dot.
  test('launching and running statuses carry a blinking dot', () => {
    for (const status of ['setting_up', 'pending', 'running'] as const) {
      expect(statusConfig[status].dotClassName).toContain('bg-thread-dot-running');
      expect(statusConfig[status].dotClassName).toContain('status-glyph-blink');
    }
  });

  // Smooth, one of them made the browser and the desktop draw every frame of
  // the screen for as long as an agent worked.
  test('the indicators of running work move in steps', async () => {
    const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();
    for (const declared of [
      '--animate-spin: spin',
      '--animate-pulse: pulse',
      'animation: status-glyph-blink',
      'animation: d4c-frame',
    ]) {
      expect(css).toMatch(new RegExp(`${declared} [\\d.]+s steps\\(\\d+, end\\) infinite;`));
    }
  });

  // Only Minimal showed the dots, so a running thread was a spinner elsewhere.
  test('the dots replace the icons in every theme', async () => {
    const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();
    expect(css).toMatch(/^ {2}\.status-glyph-dots \.status-glyph-icon \{\s*display: none;/m);
    expect(css).toMatch(/^ {2}\.status-glyph-dots \.status-glyph-dot \{\s*display: block;/m);
  });

  // Monochrome's status colors were gray, so an open issue, a merged pull
  // request and a failed check looked the same.
  test('the gray themes give every state a color', async () => {
    const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();
    // Monochrome Dark shares its block with Minimal.
    for (const selector of ['.theme-monochrome {', '.theme-monochrome-dark,\n  .theme-minimal {']) {
      const start = css.indexOf(`\n  ${selector}`);
      expect(start).toBeGreaterThan(-1);
      const rule = css.slice(start, css.indexOf('\n  }', start));
      for (const status of ['success', 'error', 'warning', 'info', 'pending', 'violet']) {
        const saturation = rule.match(new RegExp(`--status-${status}: [\\d.]+ ([\\d.]+)%`))?.[1];
        expect(Number(saturation)).toBeGreaterThan(40);
      }
    }
  });

  // The dots were black and gray in Monochrome.
  test('the gray themes give the dots a color', async () => {
    const css = await Bun.file(new URL('../../globals.css', import.meta.url).pathname).text();
    for (const theme of ['theme-monochrome', 'theme-monochrome-dark']) {
      const rules = [...css.matchAll(new RegExp(`^ {2}\\.${theme} \\{([^}]*)\\}`, 'gm'))]
        .map((match) => match[1])
        .join('');
      for (const dot of ['info', 'completed', 'failed', 'interrupted']) {
        const saturation = rules.match(
          new RegExp(`--thread-dot-${dot}: hsl\\([\\d.]+ ([\\d.]+)%`),
        )?.[1];
        expect(Number(saturation)).toBeGreaterThan(50);
      }
    }
  });

  // setting_up → pending → running is one launch; a different icon for
  // pending made the spinner flicker off and on while a thread started.
  test('pending uses the same spinner as setting_up and running', () => {
    expect(statusConfig.pending.icon).toBe(statusConfig.running.icon);
    expect(statusConfig.pending.icon).toBe(statusConfig.setting_up.icon);
    expect(statusConfig.pending.spinner).toBe(statusConfig.running.spinner);
    expect(statusConfig.setting_up.spinner).toBe(statusConfig.running.spinner);
  });
});

describe('stageConfig', () => {
  const allStages: ThreadStage[] = [
    'backlog',
    'planning',
    'in_progress',
    'review',
    'done',
    'archived',
  ];

  test('has an entry for every ThreadStage', () => {
    for (const stage of allStages) {
      expect(stageConfig[stage]).toBeDefined();
    }
  });

  test('each entry has an icon component', () => {
    for (const stage of allStages) {
      const { icon } = stageConfig[stage];
      expect(icon).toBeDefined();
      // Lucide icons are ForwardRef objects with a render function
      expect(typeof icon === 'function' || typeof icon === 'object').toBe(true);
    }
  });

  test('each entry has a className string', () => {
    for (const stage of allStages) {
      expect(typeof stageConfig[stage].className).toBe('string');
      expect(stageConfig[stage].className.length).toBeGreaterThan(0);
    }
  });

  test('each entry has a labelKey string', () => {
    for (const stage of allStages) {
      expect(typeof stageConfig[stage].labelKey).toBe('string');
      expect(stageConfig[stage].labelKey).toContain('kanban.');
    }
  });

  test('all stages use the muted-foreground class', () => {
    for (const stage of allStages) {
      expect(stageConfig[stage].className).toBe('text-muted-foreground');
    }
  });
});

describe('timeAgo', () => {
  test('returns "now" key for less than 60 seconds ago', () => {
    const now = new Date().toISOString();
    const result = timeAgo(now, t);
    expect(result).toBe('time.now');
  });

  test('returns "now" key for 30 seconds ago', () => {
    const date = new Date(Date.now() - 30 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toBe('time.now');
  });

  test('returns "minutes" key for 1 minute ago', () => {
    const date = new Date(Date.now() - 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.minutes');
    expect(result).toContain('"count":1');
  });

  test('returns "minutes" key for 30 minutes ago', () => {
    const date = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.minutes');
    expect(result).toContain('"count":30');
  });

  test('returns "minutes" key for 59 minutes ago', () => {
    const date = new Date(Date.now() - 59 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.minutes');
    expect(result).toContain('"count":59');
  });

  test('returns "hours" key for 1 hour ago', () => {
    const date = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.hours');
    expect(result).toContain('"count":1');
  });

  test('returns "hours" key for 12 hours ago', () => {
    const date = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.hours');
    expect(result).toContain('"count":12');
  });

  test('returns "hours" key for 23 hours ago', () => {
    const date = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.hours');
    expect(result).toContain('"count":23');
  });

  test('returns "days" key for 1 day ago', () => {
    const date = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.days');
    expect(result).toContain('"count":1');
  });

  test('returns "days" key for 15 days ago', () => {
    const date = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.days');
    expect(result).toContain('"count":15');
  });

  test('returns "days" key for 29 days ago', () => {
    const date = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.days');
    expect(result).toContain('"count":29');
  });

  test('returns "months" key for 30 days ago', () => {
    const date = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.months');
    expect(result).toContain('"count":1');
  });

  test('returns "months" key for 90 days ago', () => {
    const date = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.months');
    expect(result).toContain('"count":3');
  });

  test('returns "months" key for 365 days ago', () => {
    const date = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
    const result = timeAgo(date, t);
    expect(result).toContain('time.months');
    expect(result).toContain('"count":12');
  });
});

describe('gitSyncStateConfig', () => {
  const allStates: GitSyncState[] = ['dirty', 'unpushed', 'pushed', 'merged', 'clean'];

  test('has an entry for every GitSyncState', () => {
    for (const state of allStates) {
      expect(gitSyncStateConfig[state]).toBeDefined();
    }
  });

  test('each entry has an icon component', () => {
    for (const state of allStates) {
      const { icon } = gitSyncStateConfig[state];
      expect(icon).toBeDefined();
      // Lucide icons are ForwardRef objects with a render function
      expect(typeof icon === 'function' || typeof icon === 'object').toBe(true);
    }
  });

  test('each entry has a className string', () => {
    for (const state of allStates) {
      expect(typeof gitSyncStateConfig[state].className).toBe('string');
      expect(gitSyncStateConfig[state].className.length).toBeGreaterThan(0);
    }
  });

  test('each entry has a labelKey string', () => {
    for (const state of allStates) {
      expect(typeof gitSyncStateConfig[state].labelKey).toBe('string');
      expect(gitSyncStateConfig[state].labelKey).toContain('gitStatus.');
    }
  });

  test('dirty has muted foreground class', () => {
    expect(gitSyncStateConfig.dirty.className).toContain('text-muted-foreground');
  });

  test('clean has muted foreground class', () => {
    expect(gitSyncStateConfig.clean.className).toContain('text-muted-foreground');
  });

  // Theme-driven tokens: the old Tailwind colors by default, pastels in Minimal.
  test('unpushed uses the themeable unpushed-icon color', () => {
    expect(gitSyncStateConfig.unpushed.className).toContain('text-git-icon-unpushed');
  });

  test('pushed uses the themeable pushed-icon color', () => {
    expect(gitSyncStateConfig.pushed.className).toContain('text-git-icon-pushed');
  });

  test('merged uses the themeable merged-icon color', () => {
    expect(gitSyncStateConfig.merged.className).toContain('text-git-icon-merged');
  });
});

describe('getDisplayThreadStatus', () => {
  test('maps running/setting_up to runner_offline when runner is offline', () => {
    expect(getDisplayThreadStatus('running', 'offline')).toBe('runner_offline');
    expect(getDisplayThreadStatus('setting_up', 'offline')).toBe('runner_offline');
  });

  test('preserves status when runner is online', () => {
    expect(getDisplayThreadStatus('running', 'online')).toBe('running');
    expect(getDisplayThreadStatus('completed', 'offline')).toBe('completed');
  });
});

describe('shortTimeAgo', () => {
  const now = new Date('2026-01-01T12:00:00.000Z').getTime();

  test('derives compact labels from an absolute timestamp', () => {
    expect(shortTimeAgo(now - 13 * 60_000, now)).toBe('13m');
    expect(shortTimeAgo(now - 3 * 60 * 60_000, now)).toBe('3h');
    expect(shortTimeAgo(now - 2 * 24 * 60 * 60_000, now)).toBe('2d');
  });

  test('clamps future timestamps to now', () => {
    expect(shortTimeAgo(now + 60_000, now)).toBe('now');
  });
});

describe('resolveModelLabel', () => {
  test('resolves Fable 5.1 SDK model IDs to its translation key', () => {
    expect(resolveModelLabel('claude-fable-5-1', t)).toContain('thread.model.fable51');
    expect(resolveModelLabel('claude-fable-5-1[1m]', t)).toContain('thread.model.fable51');
  });

  test('resolves Fable 5.2 and Mythos 5.2 SDK model IDs to their translation keys', () => {
    expect(resolveModelLabel('claude-fable-5-2', t)).toContain('thread.model.fable52');
    expect(resolveModelLabel('claude-mythos-5-2', t)).toContain('thread.model.mythos52');
  });

  test('resolves Sonnet 5.6 and Haiku 5.5 SDK model IDs to their translation keys', () => {
    expect(resolveModelLabel('claude-sonnet-5-6', t)).toContain('thread.model.sonnet56');
    expect(resolveModelLabel('claude-haiku-5-5', t)).toContain('thread.model.haiku55');
  });

  test('maps known model IDs to translation keys', () => {
    expect(resolveModelLabel('claude-sonnet-4-6', t)).toContain('thread.model.sonnet46');
    expect(resolveModelLabel('claude-haiku-4-5-20251001', t)).toContain('thread.model.haiku');
  });

  test('falls back to raw model id when unknown', () => {
    expect(resolveModelLabel('custom-model', t)).toContain('thread.model.custom-model');
  });
});

describe('getStatusLabels', () => {
  const allStatuses: (ThreadStatus | 'runner_offline')[] = [
    'setting_up',
    'idle',
    'pending',
    'running',
    'waiting',
    'completed',
    'failed',
    'stopped',
    'interrupted',
    'runner_offline',
  ];

  test('returns a label for every ThreadStatus', () => {
    const labels = getStatusLabels(t);
    for (const status of allStatuses) {
      expect(labels[status]).toBeDefined();
      expect(typeof labels[status]).toBe('string');
    }
  });

  test('uses the translation function for each label', () => {
    const labels = getStatusLabels(t);
    expect(labels.setting_up).toBe('thread.status.settingUp');
    expect(labels.idle).toBe('thread.status.idle');
    expect(labels.pending).toBe('thread.status.pending');
    expect(labels.running).toBe('thread.status.running');
    expect(labels.waiting).toBe('thread.status.waiting');
    expect(labels.completed).toBe('thread.status.completed');
    expect(labels.failed).toBe('thread.status.failed');
    expect(labels.stopped).toBe('thread.status.stopped');
    expect(labels.interrupted).toBe('thread.status.interrupted');
  });

  test('returns correct number of entries', () => {
    const labels = getStatusLabels(t);
    expect(Object.keys(labels)).toHaveLength(allStatuses.length);
  });

  test('calls translation function with correct keys', () => {
    const mockT = vi.fn((key: string) => key);
    getStatusLabels(mockT);
    expect(mockT).toHaveBeenCalledTimes(allStatuses.length);
    expect(mockT).toHaveBeenCalledWith('thread.status.settingUp');
    expect(mockT).toHaveBeenCalledWith('thread.status.idle');
    expect(mockT).toHaveBeenCalledWith('thread.status.completed');
    expect(mockT).toHaveBeenCalledWith('thread.status.failed');
  });
});
