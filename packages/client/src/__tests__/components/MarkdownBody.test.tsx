import { describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';

import { MarkdownBody } from '@/components/MarkdownBody';

// Regression: an issue's body inherited the dialog's base size and read larger
// than the thread's messages beside it.
describe('MarkdownBody', () => {
  test('a body is set at the thread messages’ size', () => {
    const { container } = render(<MarkdownBody body="Some **text**" />);
    const prose = container.querySelector('.prose');
    expect(prose).toHaveClass('text-sm', 'leading-relaxed');
  });
});
