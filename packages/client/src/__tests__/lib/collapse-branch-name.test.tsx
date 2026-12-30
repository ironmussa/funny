import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';

/**
 * A branch chip with room for only a few letters of its name shows its icon
 * alone, and its name again once there is room.
 */
import { screen } from '@testing-library/react';

import { BranchBadge } from '@/components/BranchBadge';
import { GraphRefChips } from '@/components/commit-graph/GraphRefChips';

import { renderWithProviders } from '../helpers/render';

setDefaultTimeout(60_000);

const CHAR_PX = 7;
const BRANCH = 'factory/issue-892-3569f1d4';

/** The width the name's box gets; the DOM of the tests has no layout. */
let room = 0;
const observers = new Set<{ targets: Set<Element>; callback: () => void }>();
const original = globalThis.ResizeObserver;

class LayoutObserver {
  private readonly entry: { targets: Set<Element>; callback: () => void };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { targets: new Set(), callback: () => callback([], this) };
    observers.add(this.entry);
  }
  observe(el: Element) {
    this.entry.targets.add(el);
  }
  unobserve(el: Element) {
    this.entry.targets.delete(el);
  }
  disconnect() {
    this.entry.targets.clear();
  }
}

/** Give the name `px` and report a size change of `el`, to who watches it. */
async function resize(el: Element | null, px: number) {
  room = px;
  for (const { targets, callback } of [...observers]) if (el && targets.has(el)) callback();
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

function isName(el: Element) {
  return el.hasAttribute('data-chip-name');
}

beforeEach(() => {
  globalThis.ResizeObserver = LayoutObserver;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isName(this) ? Math.min(room, (this.textContent?.length ?? 0) * CHAR_PX) : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return isName(this) ? (this.textContent?.length ?? 0) * CHAR_PX : 0;
    },
  });
});

afterEach(() => {
  globalThis.ResizeObserver = original;
  observers.clear();
  // The prototype's own accessors (on Element) take over again.
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
});

describe('branch chip without room for its name', () => {
  test('shows the icon alone, and the name again when its line grows', async () => {
    renderWithProviders(<BranchBadge branch={BRANCH} size="xs" data-testid="badge" />);
    const chip = screen.getByTestId('badge');

    await resize(chip, 10 * CHAR_PX);
    expect(chip).not.toHaveAttribute('data-name-collapsed');

    await resize(chip, 3 * CHAR_PX);
    expect(chip).toHaveAttribute('data-name-collapsed');
    // Still there for screen readers.
    expect(chip).toHaveTextContent(BRANCH);

    await resize(chip.parentElement, 10 * CHAR_PX);
    expect(chip).not.toHaveAttribute('data-name-collapsed');
  });

  test('a short name that fits whole keeps showing', async () => {
    renderWithProviders(<BranchBadge branch="main" size="xs" data-testid="badge" />);
    const chip = screen.getByTestId('badge');
    await resize(chip, 4 * CHAR_PX);
    expect(chip).not.toHaveAttribute('data-name-collapsed');
  });

  test('the History graph chip expands when a badge beside it goes away', async () => {
    renderWithProviders(
      <GraphRefChips
        refs={[{ kind: 'local', name: BRANCH, isCurrent: false }]}
        branchSummaryByName={new Map()}
        color="#a5b4fc"
        searchQuery=""
        trailing={() => <span data-testid="stats" />}
      />,
    );
    const chip = screen.getByTestId(`graph-ref-chip-local:${BRANCH}`);
    await resize(chip, 2 * CHAR_PX);
    expect(chip).toHaveAttribute('data-name-collapsed');

    await resize(screen.getByTestId('stats'), 12 * CHAR_PX);
    expect(chip).not.toHaveAttribute('data-name-collapsed');
  });
});
