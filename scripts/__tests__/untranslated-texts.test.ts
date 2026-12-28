import { expect, test } from 'bun:test';

import { codeFindings, flatTexts, keyFindings, languageFindings } from '../untranslated-texts';

const parsed = (lines: readonly string[]) => lines.map((line) => JSON.parse(line));

test('what another language lacks, and the values it lost', () => {
  const english = flatTexts({ a: { x: 'Hello {{name}}', y: 'Bye', z: '{{b}} of {{a}}' } });
  const others = new Map([
    ['es', flatTexts({ a: { x: 'Hola {{ name }}', y: 'Adiós', z: '{{a}} y {{b}}' } })],
    ['pt', flatTexts({ a: { x: 'Olá {{nome}}', z: '{{a}} e {{b}}' } })],
  ]);
  expect(parsed(languageFindings(english, others))).toEqual([
    { id: 'other-placeholders:a.x', languages: ['pt'], english: 'Hello {{name}}' },
    { id: 'missing-translation:a.y', languages: ['pt'], english: 'Bye' },
  ]);
});

test('the keys no file has, by section; a plural is one', () => {
  const text = `t('graph.gone', 'Gone'); t("graph.other"); t('graph.count', { count });
    t('graph.here'); format('graph.not-a-key'); t(\`graph.\${x}\`); t('list.gone')`;
  const english = new Set(['graph.here', 'graph.count_one', 'graph.count_other']);
  expect(parsed(keyFindings([{ file: 'a.tsx', text }], english))).toEqual([
    { id: 'text-without-key:graph', count: 2, keys: ['graph.gone', 'graph.other'], files: 1 },
    { id: 'text-without-key:list', count: 1, keys: ['list.gone'], files: 1 },
  ]);
});

test('the sentences of a component, not its code', () => {
  const text = `const Pair = (a: Map<string, Set<string>>) => a.size > 0;
    <p>Nothing to show.</p><b>{t('a.b', 'Some words')}</b><Row title="Project color" id="A b" />
    <p>Nothing to show.</p><code>git</code>`;
  expect(parsed(codeFindings([{ file: 'a.tsx', text }]))).toEqual([
    { id: 'text-in-code:a.tsx', count: 2, texts: ['Nothing to show.', 'Project color'] },
  ]);
  expect(codeFindings([{ file: 'a.ts', text }])).toEqual([]);
});
