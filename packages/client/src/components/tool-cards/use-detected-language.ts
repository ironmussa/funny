import { useEffect, useState } from 'react';

import { detectLanguageFromContent } from '@/hooks/use-highlight';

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
