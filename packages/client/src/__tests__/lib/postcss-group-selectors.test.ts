import { describe, expect, test } from 'bun:test';

import postcss from 'postcss';

import groupSelectors, { rewriteGroupSelector } from '../../../postcss-group-selectors.js';

describe('rewriteGroupSelector', () => {
  test.each([
    // Nested, as Tailwind emits it in development.
    ['&:is(:where(.group\\/col):hover *)', ':where(.group\\/col):hover &'],
    ['&:is(:where(.group):hover *)', ':where(.group):hover &'],
    ['&:is(:where(.peer\\/menu-button):hover ~ *)', ':where(.peer\\/menu-button):hover ~ &'],
    [
      '&:is(:where(.group)[data-collapsible="offcanvas"] *)',
      ':where(.group)[data-collapsible="offcanvas"] &',
    ],
    ['&:is(:where(.group\\/msg):has(.a:hover) *)', ':where(.group\\/msg):has(.a:hover) &'],
    [
      '&:is(:is(:where(.group):hover, :where(.group):focus) *)',
      ':is(:where(.group):hover, :where(.group):focus) &',
    ],
    ['&:is(:where(.tw\\:group):hover *)', ':where(.tw\\:group):hover &'],
    // Flattened, as a production build emits it.
    [
      '.group-hover\\/col\\:opacity-100:is(:where(.group\\/col):hover *)',
      ':where(.group\\/col):hover .group-hover\\/col\\:opacity-100',
    ],
    [
      '.group-hover\\:disabled\\:opacity-50:is(:where(.group):hover *):disabled',
      ':where(.group):hover .group-hover\\:disabled\\:opacity-50:disabled',
    ],
    ['.x:is(:where(.group):hover *)::after', ':where(.group):hover .x::after'],
    // Minified: no spaces around the sibling combinator.
    ['.x:is(:where(.peer\\/menu-button):hover~*)', ':where(.peer\\/menu-button):hover ~ .x'],
    // An escaped `+` in a class name is not a combinator.
    [
      '.w-\\[calc\\(1px\\+2px\\)\\]:is(:where(.group)[data-collapsible=icon] *)',
      ':where(.group)[data-collapsible=icon] .w-\\[calc\\(1px\\+2px\\)\\]',
    ],
    // Stacked variants: the element answers to both groups.
    [
      '.x:is(:where(.peer)[data-a]~*):is(:where(.peer)[data-b]~*)',
      ':where(.peer)[data-b] ~ :is(:where(.peer)[data-a] ~ .x)',
    ],
    // A selector with its own combinator: the group relates to `.b` only.
    ['.a .b:is(:where(.group):hover *)', ':where(.group):hover :is(.a .b)'],
  ])('%s', (input, expected) => {
    expect(rewriteGroupSelector(input)).toBe(expected);
  });

  test.each([
    // Not a group or peer.
    '&:is(.dark *)',
    '&:is(:where(.grouped):hover *)',
    ':is(& *)',
    '.a:is(.b, .c)',
    // The group is not asked to be an ancestor.
    '&:is(:where(.group):hover)',
  ])('leaves %s alone', (input) => {
    expect(rewriteGroupSelector(input)).toBe(input);
  });
});

describe('the plugin', () => {
  test('rewrites each selector of a rule, nested or not', async () => {
    const css = [
      '.a { &:is(:where(.group\\/col):hover *) { opacity: 1 } }',
      '.b:is(:where(.group):hover *), .c { color: red }',
      '.d:is(.dark *) { color: blue }',
    ].join('\n');

    const result = await postcss([groupSelectors()]).process(css, { from: undefined });

    expect(result.css).toBe(
      [
        '.a { :where(.group\\/col):hover & { opacity: 1 } }',
        ':where(.group):hover .b, .c { color: red }',
        '.d:is(.dark *) { color: blue }',
      ].join('\n'),
    );
  });
});
