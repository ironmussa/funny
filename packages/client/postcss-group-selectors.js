/**
 * Rewrites the selectors Tailwind 4 emits for `group-*` and `peer-*` variants.
 *
 * Tailwind writes `group-hover/col:opacity-100` as
 *   .cls:is(:where(.group\/col):hover *)
 * Chrome cannot tell which descendants such a rule can match, so when the state
 * of a `group` element changes (its `:hover`, most often) it recalculates the
 * style of every descendant. The thread column is a `group` that holds the whole
 * thread: moving the pointer in or out of it recalculated the document (about
 * 300 ms for a 14,000-element page, 25 ms once rewritten). One rule of that form
 * anywhere in the stylesheet is enough to do it for every `group`.
 *
 * The equivalent
 *   :where(.group\/col):hover .cls
 * matches the same elements with the same specificity, and Chrome invalidates
 * only the descendants that carry `.cls`.
 */

const GROUP_ARGUMENT = /^(?::is\()?:where\(\.(?:[^\s()]*\\:)?(?:group|peer)(?![\w-])/;
// The end of the argument: any descendant (" *") or any later sibling ("~ *"),
// with or without the spaces a minifier removes.
const TAIL = /(\s*~\s*|\s+)\*$/;
const ESCAPED = /\\./g;
const COMBINATOR = /[\s>+~]/;

/** The index of the parenthesis that closes the one opened just before `from`. */
function closingParen(text, from) {
  let depth = 1;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') i++;
    else if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return i;
  }
  return -1;
}

/** The selector with its first `:is(<group> *)` moved in front, or null when it has none. */
function moveOneGroup(selector) {
  let search = 0;
  for (;;) {
    const start = selector.indexOf(':is(', search);
    if (start === -1) return null;
    const open = start + ':is('.length;
    const close = closingParen(selector, open);
    if (close === -1) return null;
    search = open;

    const argument = selector.slice(open, close);
    const tail = TAIL.exec(argument);
    if (!tail || !GROUP_ARGUMENT.test(argument)) continue;

    // What the `:is()` qualifies. When that is more than one compound (a
    // variant already moved, or a selector with its own combinators), it is
    // kept as one unit: the group must relate to its last compound only.
    const subject = selector.slice(0, start);
    if (subject === '') continue;
    const unit = COMBINATOR.test(subject.replace(ESCAPED, '')) ? `:is(${subject})` : subject;

    const group = argument.slice(0, tail.index);
    const combinator = tail[1].includes('~') ? ' ~ ' : ' ';
    return `${group}${combinator}${unit}${selector.slice(close + 1)}`;
  }
}

/**
 * One selector (no top-level comma) with every `:is(<group> *)` moved in
 * front, or the selector unchanged when it has none.
 */
export function rewriteGroupSelector(selector) {
  let current = selector;
  // Stacked variants (`group-hover:peer-data-[x]:…`) carry one `:is()` each.
  for (let moved = 0; moved < 8; moved++) {
    const next = moveOneGroup(current);
    if (next === null) break;
    current = next;
  }
  return current;
}

/** @returns {import('postcss').Plugin} */
export default function groupSelectors() {
  return {
    postcssPlugin: 'funny-group-selectors',
    Rule(rule) {
      if (!rule.selector.includes(':is(')) return;
      const rewritten = rule.selectors.map(rewriteGroupSelector);
      if (rewritten.some((selector, index) => selector !== rule.selectors[index])) {
        rule.selectors = rewritten;
      }
    },
  };
}
groupSelectors.postcss = true;
