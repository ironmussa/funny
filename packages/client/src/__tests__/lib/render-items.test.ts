import { describe, test, expect } from 'bun:test';

import {
  AUTO_CONTINUE_MESSAGE_AUTHOR,
  AUTO_RESUME_MESSAGE_AUTHOR,
  type ThreadEvent,
  type ThreadEventType,
} from '@funny/shared';

import { GIT_TIMELINE_EVENT_TYPES } from '@/lib/git-timeline-events';
import {
  buildGroupedRenderItems,
  buildRenderItemIdIndexMap,
  clipEventsToMessageWindow,
  getItemKey,
  getItemTimestamp,
  isContinuePrompt,
  isUserCardMessage,
} from '@/lib/render-items';
import type { MessageWindowBounds, RenderItem } from '@/lib/render-items';
import type { CompactionEvent } from '@/stores/thread-store';

// --- Helpers ---

function makeMessage(id: string, content: string, toolCalls: any[] = [], timestamp?: string) {
  return { id, content, toolCalls, timestamp: timestamp ?? '2024-01-01T00:00:00Z' };
}

function makeToolCall(id: string, name: string, timestamp?: string) {
  return { id, name, input: '{}', timestamp: timestamp ?? '2024-01-01T00:00:00Z' };
}

function makeThreadEvent(id: string, type: ThreadEventType, createdAt: string): ThreadEvent {
  return { id, threadId: 'thread-1', type, data: '{}', createdAt };
}

/** A persisted event whose type `ThreadEventType` does not list (agent lifecycle, unknown). */
function makeUnlistedThreadEvent(id: string, type: string, createdAt: string): ThreadEvent {
  // SAFETY: the DB stores event types outside the union; these tests check they are dropped.
  return { id, threadId: 'thread-1', type: type as ThreadEventType, data: '{}', createdAt };
}

// --- getItemTimestamp ---

describe('getItemTimestamp', () => {
  test('returns timestamp from message items', () => {
    const item: RenderItem = {
      type: 'message',
      msg: { id: 'm1', timestamp: '2024-01-01T00:00:00Z' },
    };
    expect(getItemTimestamp(item)).toBe('2024-01-01T00:00:00Z');
  });

  test('returns timestamp from thread-event items', () => {
    const item: RenderItem = {
      type: 'thread-event',
      event: {
        id: 'e1',
        threadId: 't1',
        type: 'git:commit',
        data: '{}',
        createdAt: '2024-01-01T00:05:00Z',
      },
    };
    expect(getItemTimestamp(item)).toBe('2024-01-01T00:05:00Z');
  });

  test('returns timestamp from toolcall items', () => {
    const item: RenderItem = {
      type: 'toolcall',
      tc: { id: 'tc1', timestamp: '2024-01-01T00:02:00Z' },
    };
    expect(getItemTimestamp(item)).toBe('2024-01-01T00:02:00Z');
  });

  test('returns timestamp from toolcall-group items', () => {
    const item: RenderItem = {
      type: 'toolcall-group',
      name: 'Read',
      calls: [
        { id: 'tc1', timestamp: '2024-01-01T00:01:00Z' },
        { id: 'tc2', timestamp: '2024-01-01T00:02:00Z' },
      ],
    };
    expect(getItemTimestamp(item)).toBe('2024-01-01T00:01:00Z');
  });

  test('returns empty string for items without timestamps', () => {
    const item: RenderItem = { type: 'message', msg: { id: 'm1' } };
    expect(getItemTimestamp(item)).toBe('');
  });
});

// --- getItemKey ---

describe('getItemKey', () => {
  test('returns id from message items', () => {
    const item: RenderItem = { type: 'message', msg: { id: 'msg-42' } };
    expect(getItemKey(item)).toBe('msg-42');
  });

  test('returns id from toolcall items', () => {
    const item: RenderItem = { type: 'toolcall', tc: { id: 'tc-7' } };
    expect(getItemKey(item)).toBe('tc-7');
  });

  test('returns first call id from toolcall-group items', () => {
    const item: RenderItem = {
      type: 'toolcall-group',
      name: 'Read',
      calls: [{ id: 'tc-first' }, { id: 'tc-second' }],
    };
    expect(getItemKey(item)).toBe('tc-first');
  });

  test('returns first item key from toolcall-run items', () => {
    const item: RenderItem = {
      type: 'toolcall-run',
      items: [{ type: 'toolcall', tc: { id: 'tc-run-1' } }],
    };
    expect(getItemKey(item)).toBe('tc-run-1');
  });

  test('returns event id from thread-event items', () => {
    const item: RenderItem = {
      type: 'thread-event',
      event: { id: 'evt-1', threadId: 't1', type: 'git:commit', data: '{}', createdAt: '' },
    };
    expect(getItemKey(item)).toBe('evt-1');
  });
});

// --- buildGroupedRenderItems ---

describe('buildGroupedRenderItems', () => {
  test('returns empty array for empty messages', () => {
    expect(buildGroupedRenderItems([])).toEqual([]);
  });

  test('creates message items for messages with content', () => {
    const messages = [makeMessage('m1', 'Hello world'), makeMessage('m2', 'Goodbye')];
    const result = buildGroupedRenderItems(messages);

    const messageItems = result.filter((r) => r.type === 'message');
    expect(messageItems).toHaveLength(2);
  });

  test('skips messages with empty content', () => {
    const messages = [makeMessage('m1', ''), makeMessage('m2', 'Has content')];
    const result = buildGroupedRenderItems(messages);

    const messageItems = result.filter((r) => r.type === 'message');
    expect(messageItems).toHaveLength(1);
  });

  test('groups consecutive same-name tool calls into toolcall-group', () => {
    const tc1 = makeToolCall('tc1', 'Read');
    const tc2 = makeToolCall('tc2', 'Read');
    const messages = [makeMessage('m1', '', [tc1, tc2])];

    const result = buildGroupedRenderItems(messages);

    const allGroups: any[] = [];
    for (const item of result) {
      if (item.type === 'toolcall-group') allGroups.push(item);
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall-group') allGroups.push(sub);
        }
      }
    }
    expect(allGroups).toHaveLength(1);
    expect(allGroups[0].name).toBe('Read');
    expect(allGroups[0].calls).toHaveLength(2);
  });

  describe('calls of the browser, desktop and device tools', () => {
    const groupsOf = (...names: string[]) => {
      const calls = names.map((name, i) => makeToolCall(`tc${i}`, name));
      return buildGroupedRenderItems([makeMessage('m1', '', calls)])
        .flatMap((item: any) => (item.type === 'toolcall-run' ? item.items : [item]))
        .map((item: any) =>
          item.type === 'toolcall-group' ? [item.name, item.calls.length] : [item.tc.name, 1],
        );
    };

    test('group whatever the action, under the name of their server', () => {
      for (const kind of ['browser', 'desktop', 'device']) {
        const server = `mcp__funny_${kind}`;
        const snapshot = `${server}__${kind}_snapshot`;
        const act = `${server}__${kind}_act`;
        expect(groupsOf(snapshot, act, act, snapshot)).toEqual([[server, 4]]);
        // One action alone keeps its own name.
        expect(groupsOf(act, act)).toEqual([[act, 2]]);
      }
    });

    test('factory tools group together, apart from the other funny tools', () => {
      const run = 'mcp__funny__funny_factory_run';
      const control = 'mcp__funny__funny_factory_control';
      const subscribe = 'mcp__funny__funny_factory_subscribe';
      const issue = 'mcp__funny__funny_issue_read';
      expect(groupsOf(run, control, control, subscribe, issue)).toEqual([
        ['mcp__funny__funny_factory', 4],
        [issue, 1],
      ]);
      expect(groupsOf(control, control)).toEqual([[control, 2]]);
    });

    test('stay apart from another server, another tool and a request to take over', () => {
      const snapshot = 'mcp__funny_browser__browser_snapshot';
      const act = 'mcp__funny_browser__browser_act';
      const takeover = 'mcp__funny_browser__browser_request_takeover';
      expect(groupsOf(snapshot, 'mcp__funny_desktop__desktop_act', 'Bash', act)).toEqual([
        [snapshot, 1],
        ['mcp__funny_desktop__desktop_act', 1],
        ['Bash', 1],
        [act, 1],
      ]);
      expect(groupsOf(snapshot, act, takeover, snapshot)).toEqual([
        ['mcp__funny_browser', 2],
        [takeover, 1],
        [snapshot, 1],
      ]);
    });
  });

  test('does NOT group AskUserQuestion tool calls', () => {
    const tc1 = makeToolCall('tc1', 'AskUserQuestion');
    const tc2 = makeToolCall('tc2', 'AskUserQuestion');
    const messages = [makeMessage('m1', '', [tc1, tc2])];

    const result = buildGroupedRenderItems(messages);

    const allGroups: any[] = [];
    for (const item of result) {
      if (item.type === 'toolcall-group') allGroups.push(item);
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall-group') allGroups.push(sub);
        }
      }
    }
    const askGroups = allGroups.filter((g: any) => g.name === 'AskUserQuestion');
    expect(askGroups).toHaveLength(0);
  });

  test.each([
    'mcp__funny__funny_request_secret',
    'mcp__funny__funny_delete_secret',
    'mcp__funny_device__device_connect_phone',
  ])('does NOT group %s calls, so each card can be answered', (name) => {
    const messages = [
      makeMessage('m1', '', [
        makeToolCall('tc1', name),
        makeToolCall('tc2', name),
        makeToolCall('tc3', name),
      ]),
    ];

    const result = buildGroupedRenderItems(messages);

    const groups: any[] = [];
    for (const item of result) {
      if (item.type === 'toolcall-group') groups.push(item);
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall-group') groups.push(sub);
        }
      }
    }
    expect(groups.filter((g: any) => g.name === name)).toHaveLength(0);
  });

  test('does NOT group ExitPlanMode tool calls', () => {
    const tc1 = makeToolCall('tc1', 'ExitPlanMode');
    const tc2 = makeToolCall('tc2', 'ExitPlanMode');
    const messages = [makeMessage('m1', '', [tc1, tc2])];

    const result = buildGroupedRenderItems(messages);

    const allGroups: any[] = [];
    for (const item of result) {
      if (item.type === 'toolcall-group') allGroups.push(item);
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall-group') allGroups.push(sub);
        }
      }
    }
    const exitGroups = allGroups.filter((g: any) => g.name === 'ExitPlanMode');
    expect(exitGroups).toHaveLength(0);
  });

  test('wraps consecutive tool items into toolcall-run', () => {
    const tc1 = makeToolCall('tc1', 'Read');
    const tc2 = makeToolCall('tc2', 'Grep');
    const messages = [makeMessage('m1', '', [tc1, tc2])];

    const result = buildGroupedRenderItems(messages);

    const runs = result.filter((r) => r.type === 'toolcall-run');
    expect(runs).toHaveLength(1);
    expect(runs[0].items).toHaveLength(2);
  });

  test('deduplicates TodoWrite - keeps only last', () => {
    const tc1 = makeToolCall('tc1', 'TodoWrite');
    const tc2 = makeToolCall('tc2', 'Read');
    const tc3 = makeToolCall('tc3', 'TodoWrite');
    const messages = [makeMessage('m1', '', [tc1, tc2, tc3])];

    const result = buildGroupedRenderItems(messages);

    const allToolCalls: any[] = [];
    for (const item of result) {
      if (item.type === 'toolcall') allToolCalls.push(item.tc);
      if (item.type === 'toolcall-group') allToolCalls.push(...item.calls);
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall') allToolCalls.push(sub.tc);
          if (sub.type === 'toolcall-group') allToolCalls.push(...sub.calls);
        }
      }
    }

    const todoWrites = allToolCalls.filter((tc) => tc.name === 'TodoWrite');
    expect(todoWrites).toHaveLength(1);
    expect(todoWrites[0].id).toBe('tc3');
  });

  test('list writes made one after another leave the last one, and the calls around them', () => {
    const calls = [
      makeToolCall('read', 'Read'),
      makeToolCall('todo1', 'TodoWrite'),
      makeToolCall('todo2', 'TodoWrite'),
      makeToolCall('edit', 'Edit'),
    ];
    const [run] = buildGroupedRenderItems([makeMessage('m1', '', calls)]);
    const shown = run?.type === 'toolcall-run' ? run.items : [];
    expect(shown.map((item) => (item.type === 'toolcall' ? item.tc.id : item.type))).toEqual([
      'read',
      'todo2',
      'edit',
    ]);
  });

  test('shows TaskCreate / TaskUpdate calls as one checklist card with the replayed list', () => {
    const create = (id: string, n: number, subject: string) => ({
      ...makeToolCall(id, 'TaskCreate'),
      input: JSON.stringify({ subject }),
      output: `Task #${n} created successfully: ${subject}`,
    });
    const update = (id: string, taskId: string, status: string) => ({
      ...makeToolCall(id, 'TaskUpdate'),
      input: JSON.stringify({ taskId, status }),
    });
    const messages = [
      makeMessage('m1', '', [create('c1', 1, 'Write the test'), create('c2', 2, 'Fix the bug')]),
      makeMessage('m2', '', [makeToolCall('r1', 'Read'), update('u1', '1', 'completed')]),
    ];

    const result = buildGroupedRenderItems(messages);

    const flat = result.flatMap((item) => (item.type === 'toolcall-run' ? item.items : [item]));
    const taskCards = flat.filter(
      (item) =>
        (item.type === 'toolcall' && item.tc.name.startsWith('Task')) ||
        item.type === 'toolcall-group',
    );
    expect(taskCards).toHaveLength(0);
    const todoCards = flat.filter(
      (item) => item.type === 'toolcall' && item.tc.name === 'TodoWrite',
    );
    expect(todoCards).toHaveLength(1);
    const tc = (todoCards[0] as { tc: any }).tc;
    expect(tc.id).toBe('u1');
    expect(tc.input.todos).toEqual([
      { content: 'Write the test', status: 'completed' },
      { content: 'Fix the bug', status: 'pending' },
    ]);
  });

  test('excludes events without cards instead of leaving empty timeline rows', () => {
    const messages = [makeMessage('m1', 'Before'), makeMessage('m2', 'After')];
    const events = ['watcher:fired', 'unknown:event', 'workflow:started', 'git:changed'].map(
      (type, index) => makeUnlistedThreadEvent(`e${index}`, type, '2024-01-01T00:01:00Z'),
    );
    expect(buildGroupedRenderItems(messages, events)).toEqual(buildGroupedRenderItems(messages));
  });

  test('preserves every supported standalone git card', () => {
    const events = GIT_TIMELINE_EVENT_TYPES.map((type, index) =>
      makeThreadEvent(`e${index}`, type, '2024-01-01T00:01:00Z'),
    );
    expect(buildGroupedRenderItems([], events)).toEqual(
      events.map((event) => ({ type: 'thread-event', event })),
    );
  });

  test('preserves workflow groups even when their events have no standalone card', () => {
    const events = (['workflow:started', 'workflow:completed'] as const).map((type, index) => ({
      ...makeThreadEvent(`e${index}`, type, '2024-01-01T00:01:00Z'),
      data: JSON.stringify({ workflowId: 'workflow-1' }),
    }));
    expect(buildGroupedRenderItems([], events)).toEqual([{ type: 'workflow-event-group', events }]);
  });

  test('a workflow shows its steps in the order they happened, each one once', () => {
    const step = (id: string, type: ThreadEventType, second: string, workflowId: string) => ({
      ...makeThreadEvent(id, type, `2024-01-01T00:01:${second}Z`),
      data: JSON.stringify({ workflowId }),
    });
    const items = buildGroupedRenderItems(
      [],
      [
        step('pushed', 'git:push', '20', 'w1'),
        step('other', 'git:commit', '15', 'w2'),
        step('committed', 'git:commit', '10', 'w1'),
      ],
    );
    expect(
      items.map((item) =>
        item.type === 'workflow-event-group' ? item.events.map((e) => e.id) : [],
      ),
    ).toEqual([['committed', 'pushed'], ['other']]);
  });

  test('interleaves thread events chronologically when provided', () => {
    const messages = [
      makeMessage('m1', 'First message', [], '2024-01-01T00:01:00Z'),
      makeMessage('m2', 'Second message', [], '2024-01-01T00:03:00Z'),
    ];
    const events = [makeThreadEvent('e1', 'git:commit', '2024-01-01T00:02:00Z')];

    const result = buildGroupedRenderItems(messages, events);

    expect(result).toHaveLength(3);
    expect(result[0].type).toBe('message');
    expect(result[1].type).toBe('thread-event');
    expect(result[2].type).toBe('message');
  });

  describe('an event in the middle of consecutive tool calls', () => {
    const at = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, '0')}.000Z`;
    const call = (id: string, name: string, second: number) => ({
      id: `m-${id}`,
      role: 'assistant',
      content: '',
      timestamp: at(second),
      toolCalls: [{ id, name }],
    });
    const compaction = (second: number) => ({
      trigger: 'auto' as const,
      preTokens: 363_000,
      timestamp: at(second),
    });

    test('a compaction stays where it happened while more calls follow it', () => {
      const messages = [
        call('a', 'Bash', 1),
        call('b', 'Bash', 2),
        call('c', 'Bash', 4),
        call('d', 'Bash', 5),
        call('e', 'Read', 6),
      ];
      const items = buildGroupedRenderItems(messages, undefined, [compaction(3)]);
      expect(items.map((i) => i.type)).toEqual([
        'toolcall-group',
        'compaction-event',
        'toolcall-run',
      ]);
      expect(items.map(getItemKey)).toEqual(['a', `compact-${at(3)}`, 'c']);
    });

    test('a run of different tools is split too', () => {
      const messages = [
        call('a', 'Bash', 1),
        call('b', 'Read', 2),
        call('c', 'Bash', 4),
        call('d', 'Read', 5),
      ];
      const items = buildGroupedRenderItems(messages, undefined, [compaction(3)]);
      expect(items.map(getItemKey)).toEqual(['a', `compact-${at(3)}`, 'c']);
    });

    test('an event before or after the calls leaves their group whole', () => {
      const messages = [call('a', 'Bash', 2), call('b', 'Bash', 3)];
      const items = buildGroupedRenderItems(messages, undefined, [compaction(1), compaction(4)]);
      expect(items.map((i) => i.type)).toEqual([
        'compaction-event',
        'toolcall-group',
        'compaction-event',
      ]);
    });
  });

  test('does not create invisible timeline rows for persisted agent lifecycle events', () => {
    const messages = [
      makeMessage('m1', 'User message', [], '2024-01-01T00:01:00Z'),
      makeMessage('m2', 'Assistant response', [], '2024-01-01T00:03:00Z'),
    ];
    const events = [
      makeUnlistedThreadEvent('e1', 'agent:status', '2024-01-01T00:01:10Z'),
      makeUnlistedThreadEvent('e2', 'agent:init', '2024-01-01T00:01:20Z'),
      makeUnlistedThreadEvent('e3', 'agent:message', '2024-01-01T00:02:00Z'),
      makeUnlistedThreadEvent('e4', 'agent:result', '2024-01-01T00:02:50Z'),
      makeThreadEvent('e5', 'git:commit', '2024-01-01T00:02:55Z'),
    ];

    const result = buildGroupedRenderItems(messages, events);

    expect(result.map(getItemKey)).toEqual(['m1', 'e5', 'm2']);
    expect(result.filter((item) => item.type === 'thread-event')).toHaveLength(1);
  });

  test('returns items without events when no events provided', () => {
    const messages = [makeMessage('m1', 'Hello', [], '2024-01-01T00:01:00Z')];
    const result = buildGroupedRenderItems(messages);

    expect(result).toHaveLength(1);
    expect(result[0].type).toBe('message');
  });

  test('attaches plan text from Write to .plan file for ExitPlanMode', () => {
    const writeTc = {
      id: 'tc-write',
      name: 'Write',
      input: JSON.stringify({ file_path: '/project/.plan', content: '# My Plan\nStep 1\nStep 2' }),
      timestamp: '2024-01-01T00:00:00Z',
    };
    const exitTc = {
      id: 'tc-exit',
      name: 'ExitPlanMode',
      input: '{}',
      timestamp: '2024-01-01T00:00:01Z',
    };
    const messages = [makeMessage('m1', '', [writeTc]), makeMessage('m2', '', [exitTc])];

    const result = buildGroupedRenderItems(messages);

    // Find the ExitPlanMode tool call
    let exitPlanTc: any;
    for (const item of result) {
      if (item.type === 'toolcall' && item.tc.name === 'ExitPlanMode') exitPlanTc = item.tc;
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall' && sub.tc.name === 'ExitPlanMode') exitPlanTc = sub.tc;
        }
      }
    }
    expect(exitPlanTc).toBeDefined();
    expect(exitPlanTc.planText).toBe('# My Plan\nStep 1\nStep 2');
  });

  test.each(['Bash', 'Think'])('keeps orphan %s calls visible across pagination', (name) => {
    const child = { ...makeToolCall('child', name), parentToolCallId: 'parent' };
    const recent = makeMessage('recent', '', [child]);
    const initial = buildGroupedRenderItems([recent]);
    expect(initial).toEqual([expect.objectContaining({ type: 'toolcall', tc: child })]);

    const parent = { ...makeToolCall('parent', 'Agent') };
    const hydrated = buildGroupedRenderItems([makeMessage('older', '', [parent]), recent]);
    expect(hydrated).toEqual([
      expect.objectContaining({
        type: 'toolcall',
        tc: expect.objectContaining({ id: 'parent', childToolCalls: [child] }),
      }),
    ]);
  });

  test('skips child tool calls with parentToolCallId from top-level', () => {
    const parentTc = {
      id: 'tc-parent',
      name: 'Task',
      input: '{"prompt":"do stuff"}',
      timestamp: '2024-01-01T00:00:00Z',
    };
    const childTc = {
      id: 'tc-child',
      name: 'Read',
      input: '{}',
      timestamp: '2024-01-01T00:00:01Z',
      parentToolCallId: 'tc-parent',
    };
    const messages = [makeMessage('m1', '', [parentTc, childTc])];

    const result = buildGroupedRenderItems(messages);

    // Collect all tool call IDs that appear at top level
    const allIds: string[] = [];
    for (const item of result) {
      if (item.type === 'toolcall') allIds.push(item.tc.id);
      if (item.type === 'toolcall-group') allIds.push(...item.calls.map((c) => c.id));
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall') allIds.push(sub.tc.id);
          if (sub.type === 'toolcall-group') allIds.push(...sub.calls.map((c: any) => c.id));
        }
      }
    }
    expect(allIds).toContain('tc-parent');
    expect(allIds).not.toContain('tc-child');
  });

  test('attaches childToolCalls to Task tool calls', () => {
    const parentTc = {
      id: 'tc-parent',
      name: 'Task',
      input: '{"prompt":"do stuff"}',
      timestamp: '2024-01-01T00:00:00Z',
    };
    const childTc1 = {
      id: 'tc-child1',
      name: 'Read',
      input: '{}',
      timestamp: '2024-01-01T00:00:01Z',
      parentToolCallId: 'tc-parent',
    };
    const childTc2 = {
      id: 'tc-child2',
      name: 'Write',
      input: '{}',
      timestamp: '2024-01-01T00:00:02Z',
      parentToolCallId: 'tc-parent',
    };
    const messages = [makeMessage('m1', '', [parentTc, childTc1, childTc2])];

    const result = buildGroupedRenderItems(messages);

    // Find the Task tool call
    let taskTc: any;
    for (const item of result) {
      if (item.type === 'toolcall' && item.tc.name === 'Task') taskTc = item.tc;
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall' && sub.tc.name === 'Task') taskTc = sub.tc;
        }
      }
    }
    expect(taskTc).toBeDefined();
    expect(taskTc.childToolCalls).toHaveLength(2);
    expect(taskTc.childToolCalls[0].id).toBe('tc-child1');
    expect(taskTc.childToolCalls[1].id).toBe('tc-child2');
  });

  test('does not attach childToolCalls to non-Task tools', () => {
    const parentTc = {
      id: 'tc-parent',
      name: 'Read',
      input: '{}',
      timestamp: '2024-01-01T00:00:00Z',
    };
    const messages = [makeMessage('m1', '', [parentTc])];

    const result = buildGroupedRenderItems(messages);

    let readTc: any;
    for (const item of result) {
      if (item.type === 'toolcall' && item.tc.name === 'Read') readTc = item.tc;
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall' && sub.tc.name === 'Read') readTc = sub.tc;
        }
      }
    }
    expect(readTc).toBeDefined();
    expect(readTc.childToolCalls).toBeUndefined();
  });

  test('child tool calls across messages are grouped under parent', () => {
    const parentTc = {
      id: 'tc-parent',
      name: 'Task',
      input: '{}',
      timestamp: '2024-01-01T00:00:00Z',
    };
    const childTc = {
      id: 'tc-child',
      name: 'Bash',
      input: '{}',
      timestamp: '2024-01-01T00:00:01Z',
      parentToolCallId: 'tc-parent',
    };
    // Parent in first message, child in second (different assistant message)
    const messages = [makeMessage('m1', '', [parentTc]), makeMessage('m2', '', [childTc])];

    const result = buildGroupedRenderItems(messages);

    let taskTc: any;
    for (const item of result) {
      if (item.type === 'toolcall' && item.tc.name === 'Task') taskTc = item.tc;
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall' && sub.tc.name === 'Task') taskTc = sub.tc;
        }
      }
    }
    expect(taskTc).toBeDefined();
    expect(taskTc.childToolCalls).toHaveLength(1);
    expect(taskTc.childToolCalls[0].id).toBe('tc-child');
  });

  test('attaches plan text from Write to plan.md file for ExitPlanMode', () => {
    const writeTc = {
      id: 'tc-write',
      name: 'Write',
      input: JSON.stringify({ file_path: '/project/plan.md', content: '# Plan from MD' }),
      timestamp: '2024-01-01T00:00:00Z',
    };
    const exitTc = {
      id: 'tc-exit',
      name: 'ExitPlanMode',
      input: '{}',
      timestamp: '2024-01-01T00:00:01Z',
    };
    const messages = [makeMessage('m1', '', [writeTc, exitTc])];

    const result = buildGroupedRenderItems(messages);

    let exitPlanTc: any;
    for (const item of result) {
      if (item.type === 'toolcall' && item.tc.name === 'ExitPlanMode') exitPlanTc = item.tc;
      if (item.type === 'toolcall-run') {
        for (const sub of item.items) {
          if (sub.type === 'toolcall' && sub.tc.name === 'ExitPlanMode') exitPlanTc = sub.tc;
        }
      }
    }
    expect(exitPlanTc).toBeDefined();
    expect(exitPlanTc.planText).toBe('# Plan from MD');
  });
});

describe('buildRenderItemIdIndexMap', () => {
  test('maps messages, tool calls, grouped calls, runs, and events to grouped indexes', () => {
    const items: RenderItem[] = [
      { type: 'message', msg: { id: 'm1', role: 'user' } },
      { type: 'toolcall', tc: { id: 'tc1' } },
      {
        type: 'toolcall-group',
        name: 'Read',
        calls: [{ id: 'tc2' }, { id: 'tc3' }],
      },
      {
        type: 'toolcall-run',
        items: [
          { type: 'toolcall', tc: { id: 'tc4' } },
          {
            type: 'toolcall-group',
            name: 'Grep',
            calls: [{ id: 'tc5' }, { id: 'tc6' }],
          },
        ],
      },
      {
        type: 'thread-event',
        event: { id: 'evt1', threadId: 't1', type: 'git:commit', data: '{}', createdAt: '' },
      },
      {
        type: 'workflow-event-group',
        events: [
          { id: 'wf1', threadId: 't1', type: 'git:stage', data: '{}', createdAt: '' },
          { id: 'wf2', threadId: 't1', type: 'git:commit', data: '{}', createdAt: '' },
        ],
      },
    ];

    const map = buildRenderItemIdIndexMap(items);

    expect(Object.fromEntries(map)).toEqual({
      m1: 0,
      tc1: 1,
      tc2: 2,
      tc3: 2,
      tc4: 3,
      tc5: 3,
      tc6: 3,
      evt1: 4,
      wf1: 5,
      wf2: 5,
    });
    expect(map.get('missing')).toBeUndefined();
  });
});

describe('turn outcome timeline rows', () => {
  const outcome = (id: string, status: string, createdAt: string): ThreadEvent => ({
    id,
    threadId: 't1',
    type: 'turn_outcome',
    data: JSON.stringify({ userMessageId: 'u1', status, completedAt: createdAt }),
    createdAt,
  });

  test('places a stop where it happened so Continue never erases it', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'Summarize', timestamp: '2026-10-31T05:22:00.000Z' },
      { id: 'a1', role: 'assistant', content: 'Partial', timestamp: '2026-10-31T05:22:10.000Z' },
      { id: 'a2', role: 'assistant', content: 'Resumed', timestamp: '2026-10-31T05:23:30.000Z' },
    ];
    const items = buildGroupedRenderItems(messages, [
      outcome('stop-1', 'stopped', '2026-10-31T05:22:22.000Z'),
      outcome('done-1', 'completed', '2026-10-31T05:23:40.000Z'),
    ]);

    expect(
      items.map((item) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        item.type === 'message' ? item.msg.id : item.type === 'thread-event' ? item.event.id : '',
      ),
    ).toEqual(['u1', 'a1', 'stop-1', 'a2']);
  });

  // An empty row for the pending stop still took its estimated height plus the
  // row gap in the virtual list, leaving blank space under the last message.
  test('a still-stopped thread has no row for its latest stop (the status tail shows it)', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'Summarize', timestamp: '2026-10-31T05:22:00.000Z' },
      { id: 'a1', role: 'assistant', content: 'Partial', timestamp: '2026-10-31T05:22:10.000Z' },
      { id: 'u2', role: 'user', content: 'Again', timestamp: '2026-10-31T05:24:00.000Z' },
    ];
    const events = [
      outcome('stop-1', 'stopped', '2026-10-31T05:22:22.000Z'),
      outcome('stop-2', 'stopped', '2026-10-31T05:24:05.000Z'),
    ];
    const ids = (status?: string) =>
      buildGroupedRenderItems(messages, events, undefined, status).map((item) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        item.type === 'message' ? item.msg.id : item.type === 'thread-event' ? item.event.id : '',
      );

    expect(ids('stopped')).toEqual(['u1', 'a1', 'stop-1', 'u2']);
    expect(ids('running')).toEqual(['u1', 'a1', 'stop-1', 'u2', 'stop-2']);
  });

  test('a stopped thread whose latest outcome is not a stop keeps the earlier one', () => {
    const events = [
      outcome('stop-1', 'stopped', '2026-10-31T05:22:22.000Z'),
      outcome('done-1', 'completed', '2026-10-31T05:23:00.000Z'),
      { ...outcome('broken', 'stopped', '2026-10-31T05:22:50.000Z'), data: '{"status":' },
    ];
    expect(buildGroupedRenderItems([], events, undefined, 'stopped').map(getItemKey)).toEqual([
      'stop-1',
    ]);
  });
});

describe('a message that starts a section', () => {
  test("is the user's, not the runner going on by itself nor the agent's", () => {
    expect(isUserCardMessage({ role: 'user' })).toBe(true);
    expect(isUserCardMessage({ role: 'user', author: 'someone' })).toBe(true);
    expect(isUserCardMessage({ role: 'user', author: AUTO_RESUME_MESSAGE_AUTHOR })).toBe(false);
    expect(isUserCardMessage({ role: 'user', author: AUTO_CONTINUE_MESSAGE_AUTHOR })).toBe(false);
    expect(isUserCardMessage({ role: 'assistant' })).toBe(false);
    expect(isUserCardMessage(null)).toBe(false);
  });

  test('a Continue is only the bare word, sent by the user', () => {
    expect(isContinuePrompt({ role: 'user', content: 'Continue' })).toBe(true);
    expect(isContinuePrompt({ role: 'user', content: 'Continue with the lexer' })).toBe(false);
    expect(isContinuePrompt({ role: 'user', content: 'Continue', images: [{}] })).toBe(false);
    expect(isContinuePrompt({ role: 'user', content: 'Continue', author: 'thread:t1' })).toBe(
      false,
    );
    expect(isContinuePrompt({ role: 'assistant', content: 'Continue' })).toBe(false);
  });

  test('a message that is only an image is shown', () => {
    const image = { ...makeMessage('m1', ''), images: [{ type: 'image' }] };
    const none = { ...makeMessage('m2', ''), images: [] };
    expect(buildGroupedRenderItems([image, none]).map(getItemKey)).toEqual(['m1']);
  });
});

describe('sandbox error cards (thread-sandboxes)', () => {
  test('a sandbox:error event becomes a timeline row where it happened', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'Go on', timestamp: '2026-11-01T20:00:00.000Z' },
      { id: 'a1', role: 'assistant', content: 'Done', timestamp: '2026-11-01T20:00:10.000Z' },
    ];
    const items = buildGroupedRenderItems(messages, [
      {
        id: 'sbx-err',
        threadId: 't1',
        type: 'sandbox:error',
        data: JSON.stringify({ phase: 'wake', message: 'disk expired' }),
        createdAt: '2026-11-01T20:30:00.000Z',
      },
    ]);
    expect(
      items.map((item) =>
        // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
        item.type === 'message' ? item.msg.id : item.type === 'thread-event' ? item.event.id : '',
      ),
    ).toEqual(['u1', 'a1', 'sbx-err']);
  });
});

describe('events inside a run of tool calls', () => {
  const at = (minute: number) => `2024-01-01T10:${minute}:00Z`;
  const call = (minute: number, name = 'Bash') =>
    makeMessage(`m${minute}`, '', [makeToolCall(`c${minute}`, name, at(minute))], at(minute));
  const compaction = (minute: number): CompactionEvent => ({
    trigger: 'auto',
    preTokens: 1000,
    timestamp: at(minute),
  });
  const outline = (items: RenderItem[]) =>
    items.map((item) => [item.type, getItemTimestamp(item).slice(14, 16)]);

  test('two compactions keep the calls made between them', () => {
    const messages = [10, 11, 13, 14, 16, 17].map((minute) => call(minute));
    const items = buildGroupedRenderItems(messages, [], [compaction(12), compaction(15)]);
    expect(outline(items)).toEqual([
      ['toolcall-group', '10'],
      ['compaction-event', '12'],
      ['toolcall-group', '13'],
      ['compaction-event', '15'],
      ['toolcall-group', '16'],
    ]);
  });

  test('a thread event splits a run of different tools', () => {
    const messages = [call(10), call(11, 'Read'), call(13), call(14, 'Read')];
    const items = buildGroupedRenderItems(messages, [makeThreadEvent('e1', 'git:commit', at(12))]);
    expect(outline(items)).toEqual([
      ['toolcall-run', '10'],
      ['thread-event', '12'],
      ['toolcall-run', '13'],
    ]);
  });

  test('an event without a timeline row does not split the group', () => {
    const items = buildGroupedRenderItems(
      [call(10), call(12)],
      [makeThreadEvent('e1', 'git:changed', at(11))],
    );
    expect(outline(items)).toEqual([['toolcall-group', '10']]);
  });
});

describe('events outside the loaded message window', () => {
  const compaction = (timestamp: string) => ({
    trigger: 'auto' as const,
    preTokens: 1000,
    timestamp,
  });
  const messages = [
    makeMessage('m1', 'a', [], '2024-01-01T10:00:00Z'),
    makeMessage('m2', 'b', [], '2024-01-01T11:00:00Z'),
  ];
  const compactions = [
    compaction('2024-01-01T08:00:00Z'), // before the loaded page
    compaction('2024-01-01T10:30:00Z'), // inside
    compaction('2024-01-01T12:00:00Z'), // after the loaded page
  ];
  const clipped = (
    events: ThreadEvent[],
    comps: CompactionEvent[],
    bounds: MessageWindowBounds,
  ): [ThreadEvent[] | undefined, CompactionEvent[] | undefined] => {
    const c = clipEventsToMessageWindow(messages, events, comps, bounds);
    return [c.threadEvents, c.compactionEvents];
  };
  const compactionTimestamps = (items: RenderItem[]) =>
    items.flatMap((i) => (i.type === 'compaction-event' ? [i.event.timestamp] : []));

  test('shows every event when the full history is loaded', () => {
    expect(compactionTimestamps(buildGroupedRenderItems(messages, [], compactions))).toHaveLength(
      3,
    );
  });

  test('hides events older than the first loaded message while older pages remain', () => {
    const items = buildGroupedRenderItems(
      messages,
      ...clipped([], compactions, { hasOlder: true }),
    );
    expect(compactionTimestamps(items)).toEqual(['2024-01-01T10:30:00Z', '2024-01-01T12:00:00Z']);
  });

  test('hides events newer than the last loaded message while newer pages remain', () => {
    const items = buildGroupedRenderItems(
      messages,
      ...clipped([], compactions, { hasOlder: true, hasNewer: true }),
    );
    expect(compactionTimestamps(items)).toEqual(['2024-01-01T10:30:00Z']);
  });

  test('hides every event until a message of the page has loaded', () => {
    const c = clipEventsToMessageWindow([], [], compactions, { hasOlder: true });
    expect(c.compactionEvents).toEqual([]);
  });

  test('applies the same window to thread events', () => {
    const events = [makeThreadEvent('e1', 'git:commit', '2024-01-01T08:00:00Z')];
    const items = buildGroupedRenderItems(messages, ...clipped(events, [], { hasOlder: true }));
    expect(items.some((i) => i.type === 'thread-event')).toBe(false);
  });
});

// --- factory run cards ---

describe('factory run cards in the timeline', () => {
  const card = (kind: 'proof' | 'failure', at: string | null) => ({
    kind,
    at,
    projectId: 'p1',
    threadId: 't1',
  });
  const messages = [
    makeMessage('m1', 'implement', [], '2026-11-23T22:00:00Z'),
    makeMessage('m2', 'follow-up after the proof', [], '2026-11-23T22:20:00Z'),
  ];

  test('a card with messages after it sits between them, by time', () => {
    const items = buildGroupedRenderItems(messages, [], [], 'completed', [
      card('proof', '2026-11-23T22:10:00Z'),
    ]);
    expect(items.map(getItemKey)).toEqual(['m1', 'factory-proof', 'm2']);
  });

  test('a card newer than every message stays out of the list (shown below the status)', () => {
    const items = buildGroupedRenderItems(messages, [], [], 'completed', [
      card('proof', '2026-11-23T22:10:00Z'),
      card('failure', '2026-11-23T22:30:00Z'),
      card('failure', null),
    ]);
    expect(items.map(getItemKey)).toEqual(['m1', 'factory-proof', 'm2']);
  });

  test('a tool call after the card counts as a later message', () => {
    const items = buildGroupedRenderItems(
      [
        makeMessage(
          'm1',
          'fixing',
          [makeToolCall('tc1', 'Bash', '2026-11-23T22:40:00Z')],
          '2026-11-23T22:00:00Z',
        ),
      ],
      [],
      [],
      'completed',
      [card('failure', '2026-11-23T22:30:00Z')],
    );
    expect(items.map(getItemKey)).toContain('factory-failure');
  });
});
