import { describe, expect, test, vi } from 'bun:test';

import { render, screen } from '@testing-library/react';
import { createRef } from 'react';

import { SearchBar } from '@/components/ui/search-bar';

const requiredProps = {
  query: '',
  onQueryChange: vi.fn(),
  totalMatches: 0,
};

describe('SearchBar', () => {
  test('forwards input refs and clears them on unmount', () => {
    const objectRef = createRef<HTMLInputElement>();
    const callbackRef = vi.fn<(node: HTMLInputElement | null) => void>();

    const { unmount, rerender } = render(
      <SearchBar {...requiredProps} autoFocus={false} inputRef={objectRef} />,
    );

    expect(objectRef.current).toBeInstanceOf(HTMLInputElement);

    rerender(<SearchBar {...requiredProps} autoFocus={false} inputRef={callbackRef} />);

    expect(objectRef.current).toBeNull();
    expect(callbackRef).toHaveBeenLastCalledWith(expect.any(HTMLInputElement));

    unmount();
    expect(callbackRef).toHaveBeenLastCalledWith(null);
  });

  test('puts the match case option before the count', () => {
    render(
      <SearchBar
        {...requiredProps}
        autoFocus={false}
        onCaseSensitiveChange={vi.fn()}
        resultLabel="80 commits"
      />,
    );
    expect(screen.getByTestId('search-case-sensitive').nextElementSibling).toBe(
      screen.getByTestId('search-count'),
    );
  });
});
