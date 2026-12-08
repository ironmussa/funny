import { describe, expect, test } from 'bun:test';

import { threadDisplayTitle } from '../thread-title';

describe('threadDisplayTitle', () => {
  test('joins a multi-line prompt title into one line, as the web header shows it', () => {
    expect(
      threadDisplayTitle(
        'un hilo estaba tratando de tomar el browser\nNo puedo elegir la ventana\n\n es deci',
        'Thread',
      ),
    ).toBe('Un hilo estaba tratando de tomar el browser No puedo elegir la ventana es deci');
  });

  test('drops the referenced-files block and its @path mentions', () => {
    const title =
      '<referenced-files>\n<file path="src/a.ts"></file>\n</referenced-files>\nfix @src/a.ts please';
    expect(threadDisplayTitle(title, 'Thread')).toBe('Fix please');
  });

  test('shows the file names when the title is only attachments', () => {
    const title = '<referenced-files>\n<file path="src/lib/a.ts"></file>\n</referenced-files>';
    // Capitalized like the web, whose title applies `first-letter:uppercase`.
    expect(threadDisplayTitle(title, 'Thread')).toBe('A.ts');
  });

  test('keeps a leading URL as written and falls back when empty', () => {
    expect(threadDisplayTitle('https://example.com/x review', 'Thread')).toBe(
      'https://example.com/x review',
    );
    expect(threadDisplayTitle(undefined, 'Thread')).toBe('Thread');
    expect(threadDisplayTitle('  \n ', 'Untitled thread')).toBe('Untitled thread');
  });
});
