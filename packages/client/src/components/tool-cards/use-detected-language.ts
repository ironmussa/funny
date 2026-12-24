import { useEffect, useMemo, useState } from 'react';

import { detectLanguageFromContent, extToHljsLang } from '@/hooks/use-highlight';

import type { CommandChain } from './command-parts';
import { mergeSegments, resolveSegments, splitOutput, type OutputSegment } from './output-segments';

/**
 * A text that is a JSON object or array, pretty-printed; null for anything
 * else. Checked before the language model: JSON is told for certain by parsing,
 * and a one-line JSON blob reads far better indented.
 */
export function prettyJsonText(text: string): string | null {
  const trimmed = text.trim();
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return null;
  try {
    // Starts with `{` or `[` and parsed: it is an object or an array.
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return null;
  }
}

/**
 * The language of a text no tool or command named, guessed from its content
 * (VS Code's language detection model); null while it is being guessed, when
 * `text` is null, or when the guess is not confident.
 */
export function useDetectedLanguage(text: string | null): string | null {
  const [detected, setDetected] = useState<{ text: string; language: string } | null>(null);
  useEffect(() => {
    if (!text) return;
    let cancelled = false;
    void detectLanguageFromContent(text).then((language) => {
      if (!cancelled) setDetected({ text, language });
    });
    return () => {
      cancelled = true;
    };
  }, [text]);
  if (!text || detected?.text !== text || detected.language === 'plaintext') return null;
  return detected.language;
}

/**
 * The output of chained commands in segments of one language each; null without
 * a chain. The blocks told by parsing (JSON, diffs) have their language at once,
 * the guessed ones are plain until the model answers.
 */
export function useOutputSegments(
  chain: CommandChain | null,
  output: string | null,
): OutputSegment[] | null {
  const pieces = useMemo(
    () => (chain && output ? splitOutput(output, chain.markers) : null),
    [chain, output],
  );
  const [resolved, setResolved] = useState<{
    pieces: typeof pieces;
    segments: OutputSegment[];
  } | null>(null);
  useEffect(() => {
    if (!chain || !pieces) return;
    let cancelled = false;
    const languages = chain.hints.map(extToHljsLang);
    void resolveSegments(pieces, chain.hints, languages, detectLanguageFromContent).then(
      (segments) => {
        if (!cancelled) setResolved({ pieces, segments });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [chain, pieces]);
  return useMemo(() => {
    if (!pieces) return null;
    return resolved?.pieces === pieces ? resolved.segments : mergeSegments(pieces);
  }, [pieces, resolved]);
}
