import { describe, expect, test } from 'bun:test';

import { userMessageOverflows } from '../app/message-row';
import { nativeToolIcon, nativeToolLabel, nativeToolSummary } from '../tool-call-summary';

describe('native tool call summary', () => {
  test('labels tools with the web client words', () => {
    expect(nativeToolLabel('Read')).toBe('Read File');
    expect(nativeToolLabel('Bash')).toBe('Run Command');
    expect(nativeToolLabel('mcp__funny__funny_run_checks')).toBe('funny run checks');
    expect(nativeToolLabel('SomethingNew')).toBe('SomethingNew');
  });

  test('summarizes the input in one line', () => {
    expect(nativeToolSummary('Read', JSON.stringify({ file_path: 'src/app.tsx' }))).toBe(
      'src/app.tsx',
    );
    expect(
      nativeToolSummary('Bash', JSON.stringify({ command: "/bin/bash -lc 'bun test\nbun fmt'" })),
    ).toBe('bun test');
    expect(nativeToolSummary('Grep', JSON.stringify({ pattern: 'TODO' }))).toBe('TODO');
    expect(
      nativeToolSummary(
        'TodoWrite',
        JSON.stringify({ todos: [{ status: 'completed' }, { status: 'pending' }] }),
      ),
    ).toBe('1/2 done');
    expect(nativeToolSummary('ToolSearch', JSON.stringify({ query: 'select:Read,Edit' }))).toBe(
      'Read, Edit',
    );
    expect(nativeToolSummary('mcp__funny__funny_run_checks', '{}')).toBe('funny');
    expect(nativeToolSummary('Read', 'not json')).toBeNull();
    expect(nativeToolSummary('Unknown', JSON.stringify({ description: 'A step' }))).toBe('A step');
  });

  test('picks an icon per kind of tool', () => {
    expect(nativeToolIcon('Edit')).toBe('file');
    expect(nativeToolIcon('Bash')).toBe('activity');
    expect(nativeToolIcon('Other')).toBe('settings');
  });

  test('a user message collapses past two lines or 160 characters', () => {
    expect(userMessageOverflows('short')).toBeFalse();
    expect(userMessageOverflows('one\ntwo')).toBeFalse();
    expect(userMessageOverflows('one\ntwo\nthree')).toBeTrue();
    expect(userMessageOverflows('x'.repeat(161))).toBeTrue();
  });
});
