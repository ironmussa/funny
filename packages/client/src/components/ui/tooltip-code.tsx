import { useMemo } from 'react';

import { useAsyncHighlight } from '@/hooks/use-async-highlight';
import { formatShellCommand } from '@/lib/format-shell-command';

/** The most text the tooltip holds; it shows its first lines only. */
const MAX_CODE_CHARS = 2000;

export interface TooltipCodeProps {
  code: string;
  language: string;
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Cut short, or only looks like JSON.
    return text;
  }
}

/** `code` laid out to be read: a command one statement per line, JSON indented. */
function layOut(code: string, language: string): string {
  if (language === 'bash') return formatShellCommand(code);
  return language === 'json' ? prettyJson(code) : code;
}

/**
 * Code inside a tooltip: laid out, and highlighted once its grammar is loaded,
 * in colors that read on the tooltip's surface (`.tooltip-code`, globals.css).
 * Goes in a tooltip of the default variant.
 */
export function TooltipCode({ code, language }: TooltipCodeProps) {
  const text = useMemo(() => layOut(code, language).slice(0, MAX_CODE_CHARS), [code, language]);
  const html = useAsyncHighlight(text, language);
  const className =
    'tooltip-code text-tooltip-foreground m-0 line-clamp-20 max-w-[min(36rem,calc(100vw-2rem))] text-left font-mono text-xs wrap-anywhere whitespace-pre-wrap';
  if (html === null) return <pre className={className}>{text}</pre>;
  return <pre className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
