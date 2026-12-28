import { afterEach, describe, expect, test } from 'bun:test';

import { cleanup, render, screen } from '@testing-library/react';

import { ButtonIndicator } from '@/components/ui/button-indicator';

afterEach(cleanup);

describe('ButtonIndicator', () => {
  test('is an empty dot without a count', () => {
    render(<ButtonIndicator testId="mark" tone="failed" />);
    expect(screen.getByTestId('mark')).toBeEmptyDOMElement();
    expect(screen.getByTestId('mark')).toHaveAttribute('data-tone', 'failed');
  });

  test('shows the count, and 99+ above 99', () => {
    const { rerender } = render(<ButtonIndicator testId="mark" count={99} />);
    expect(screen.getByTestId('mark')).toHaveTextContent(/^99$/);
    rerender(<ButtonIndicator testId="mark" count={100} />);
    expect(screen.getByTestId('mark')).toHaveTextContent(/^99\+$/);
  });
});
