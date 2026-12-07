import type { JsonValue } from '@funny/shared/json';
import { useMemo } from 'react';

import { createAnsiConverter, hasAnsi } from '@/lib/ansi-to-html';

import { HighlightedCode } from './HighlightedCode';
import { prettyJsonText, useDetectedLanguage } from './use-detected-language';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** How a value is shown: highlighted code, or a string with its ANSI colors. */
type ValueView =
  | { kind: 'code'; code: string; language: string | null }
  | { kind: 'ansi'; text: string };

function jsonText(value: JsonValue): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function stringView(value: string, language: string | null | undefined): ValueView {
  if (language) return { kind: 'code', code: value, language };
  if (hasAnsi(value)) return { kind: 'ansi', text: value };
  const json = prettyJsonText(value);
  if (json) return { kind: 'code', code: json, language: 'json' };
  // `language: null` means the caller knows the value is not code.
  return { kind: 'code', code: value, language: null };
}

/**
 * One tool value: JSON highlighted for objects and JSON strings, `language`
 * highlighted for code strings, ANSI colors for colored strings, and for any
 * other string the language its content looks like (VS Code's language
 * detection model) unless the caller says it is not code (`language={null}`).
 */
export function ToolValue({ value, language }: { value: JsonValue; language?: string | null }) {
  const view = useMemo(
    (): ValueView =>
      isString(value)
        ? stringView(value, language)
        : { kind: 'code', code: jsonText(value), language: 'json' },
    [value, language],
  );
  const detectable = view.kind === 'code' && view.language === null && language === undefined;
  const detected = useDetectedLanguage(detectable ? view.code : null);
  const ansiConverter = useMemo(
    () => createAnsiConverter({ fg: '#a1a1aa', bg: 'transparent', newline: false }),
    [],
  );
  const html = useMemo(
    () => (view.kind === 'ansi' ? ansiConverter.toHtml(view.text) : null),
    [ansiConverter, view],
  );

  if (view.kind === 'code') {
    return <HighlightedCode code={view.code} language={view.language ?? detected} />;
  }
  return (
    <pre
      className="text-foreground/80 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
      dangerouslySetInnerHTML={{ __html: html! }}
    />
  );
}
