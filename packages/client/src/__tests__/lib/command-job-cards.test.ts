import { describe, expect, test } from 'bun:test';

import { foldCommandJobCards, isJobLogPoll, launchedJobId } from '@/lib/command-job-cards';
import { buildGroupedRenderItems } from '@/lib/render-items';

const JOB = '2r0i_OknQFTDhmHztTHG5';
const LOG = `/home/u/.funny/jobs/${JOB}/log`;

function launch(id = 'launch-1') {
  return {
    id,
    name: 'mcp__funny__funny_run_command',
    input: JSON.stringify({ command: 'railway up', label: 'railway up metrics' }),
    output: `Launched command "railway up metrics" (id ${JOB}, pid 3779356). It runs detached.`,
    author: 'agent',
    timestamp: '2026-12-20T10:00:00Z',
  };
}

function poll(command = `sleep 45; cat ${LOG}`) {
  return { id: 'poll-1', name: 'Bash', input: JSON.stringify({ command }), output: '...' };
}

function report(status = 'exited', exitCode: number | null = 0) {
  return {
    id: 'report-1',
    name: 'Command',
    author: 'background',
    input: JSON.stringify({ jobId: JOB, label: 'railway up metrics', status, exitCode }),
    output: 'deployed',
    timestamp: '2026-12-20T10:02:00Z',
  };
}

function msg(id: string, toolCalls: any[]) {
  return { id, content: '', toolCalls, timestamp: '2026-12-20T10:00:00Z' };
}

function shownToolCalls(messages: any[]): any[] {
  return buildGroupedRenderItems(messages).flatMap((item) => {
    if (item.type === 'toolcall') return [item.tc];
    if (item.type === 'toolcall-run')
      return item.items.flatMap((i) => (i.type === 'toolcall' ? [i.tc] : i.calls));
    if (item.type === 'toolcall-group') return item.calls;
    return [];
  });
}

describe('launchedJobId', () => {
  test('reads the id from the launch output, raw or in the MCP envelope', () => {
    expect(launchedJobId(launch())).toBe(JOB);
    const envelope = JSON.stringify([{ type: 'text', text: launch().output }]);
    expect(launchedJobId({ ...launch(), output: envelope })).toBe(JOB);
  });

  test('a failed launch starts no job', () => {
    expect(launchedJobId({ ...launch(), output: 'wakeOnOutput is not valid' })).toBeNull();
  });
});

describe('isJobLogPoll', () => {
  const ids = new Set([JOB]);
  test('a wait and a read of the job log is a poll', () => {
    expect(isJobLogPoll(poll(), ids)).toBe(true);
    expect(isJobLogPoll(poll(`tail -n 50 ${LOG} 2>&1 | grep error`), ids)).toBe(true);
  });

  test('anything else it runs keeps it shown', () => {
    expect(isJobLogPoll(poll(`cat ${LOG}; rm -rf build`), ids)).toBe(false);
    expect(isJobLogPoll(poll(`cat ${LOG} > copy.txt`), ids)).toBe(false);
    expect(isJobLogPoll(poll(`sleep 45; cat /tmp/other/log`), ids)).toBe(false);
  });
});

describe('one card per job', () => {
  test('the launch shows the end, and the report and the log poll leave the stream', () => {
    const shown = shownToolCalls([msg('m1', [launch(), poll()]), msg('m2', [report()])]);

    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ id: 'launch-1', name: 'Command', output: 'deployed' });
    expect(JSON.parse(shown[0].input)).toMatchObject({ status: 'exited', exitCode: 0 });
  });

  test('before any report, the launch is a running Command card of its job', () => {
    const [card] = shownToolCalls([msg('m1', [launch()])]);
    expect(card.name).toBe('Command');
    expect(JSON.parse(card.input)).toMatchObject({
      jobId: JOB,
      label: 'railway up metrics',
      status: 'running',
    });
  });

  test('a report whose launch is in an older page keeps its own card', () => {
    const shown = shownToolCalls([msg('m2', [report()])]);
    expect(shown.map((tc) => tc.id)).toEqual(['report-1']);
  });

  test('the derived card keeps its reference while nothing changed', () => {
    const messages = [msg('m1', [launch()]), msg('m2', [report()])];
    const first = foldCommandJobCards(messages).replaced.get(messages[0].toolCalls[0]);
    const second = foldCommandJobCards(messages).replaced.get(messages[0].toolCalls[0]);
    expect(second).toBe(first);
  });

  test('inherits parent message timestamp so folded Command runs stay after the first user card', () => {
    const { timestamp: _omit, ...launchWithoutTimestamp } = launch();
    const messages = [
      {
        id: 'u1',
        role: 'user',
        content: 'Revisa esto',
        timestamp: '2026-12-20T09:59:00Z',
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: '2026-12-20T10:00:00Z',
        toolCalls: [
          launchWithoutTimestamp,
          { id: 'tc-2', name: 'Read', input: JSON.stringify({ file_path: 'a.ts' }) },
        ],
      },
      msg('m2', [report()]),
    ];
    const events = [
      {
        id: 'ev-1',
        threadId: 't1',
        type: 'git:commit' as const,
        data: '{}',
        createdAt: '2026-12-20T10:05:00Z',
      },
    ];

    const items = buildGroupedRenderItems(messages, events);
    expect(items[0]).toMatchObject({ type: 'message', msg: { id: 'u1' } });
    expect(items[1]).toMatchObject({ type: 'toolcall-run' });
    if (items[1].type === 'toolcall-run' && items[1].items[0].type === 'toolcall') {
      expect(items[1].items[0].tc.timestamp).toBe('2026-12-20T10:00:00Z');
    }
  });
});
