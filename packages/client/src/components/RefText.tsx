import { Fragment, type ReactNode } from 'react';

/** A piece of a sentence (`#782`, `5e153fd`) and the chip shown in its place. */
export interface TextRef {
  text: string;
  chip: ReactNode;
}

/**
 * A translated sentence with its references as chips. It works on the finished
 * text, so each language keeps its own word order and its strings stay plain.
 * `#78` never matches inside `#782`.
 */
export function RefText({ text, refs }: { text: string; refs: readonly TextRef[] }) {
  const byText = new Map(refs.filter((ref) => ref.text).map((ref) => [ref.text, ref.chip]));
  if (byText.size === 0) return text;
  const names = [...byText.keys()].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const parts = text.split(new RegExp(`(${names.join('|')})(?!\\w)`));
  let at = 0;
  return parts.map((part) => {
    const key = at;
    at += part.length + 1;
    const chip = byText.get(part);
    return (
      <Fragment key={key}>
        {chip ? <span className="inline-flex align-middle">{chip}</span> : part}
      </Fragment>
    );
  });
}
