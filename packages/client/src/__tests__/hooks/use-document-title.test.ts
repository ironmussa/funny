import { describe, expect, test } from 'bun:test';

import { formatDocumentTitle } from '@/hooks/use-document-title';

describe('formatDocumentTitle', () => {
  test('a thread shows funny, then its title without the attachments block', () => {
    const title =
      '<referenced-files>\n<file path="nota-a.md">\n# Nota A\n</file>\n</referenced-files>\n\nPrueba de adjuntos';
    expect(formatDocumentTitle({ threadTitle: title })).toBe('funny — Prueba de adjuntos');
  });

  test('a project thread shows its title, not the project', () => {
    expect(formatDocumentTitle({ threadTitle: 'Fix the login', projectName: 'funny' })).toBe(
      'funny — Fix the login',
    );
  });

  test('with no thread, or a thread without a title yet, the project', () => {
    expect(formatDocumentTitle({ projectName: 'my-app' })).toBe('funny — my-app');
    expect(formatDocumentTitle({ threadTitle: '', projectName: 'my-app' })).toBe('funny — my-app');
  });

  test('fallback to app name', () => {
    expect(formatDocumentTitle({})).toBe('funny');
  });
});
