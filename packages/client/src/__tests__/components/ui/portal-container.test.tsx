import { describe, expect, test } from 'bun:test';

import { render } from '@testing-library/react';
import { useEffect } from 'react';

import { PortalContainerScope, usePortalContainer } from '@/components/ui/portal-container';

type Container = ReturnType<typeof usePortalContainer>;

/** Reports the portal container its subtree sees. */
function Probe({ onContainer }: { onContainer: (container: Container) => void }) {
  const container = usePortalContainer();
  useEffect(() => {
    onContainer(container);
  }, [container, onContainer]);
  return null;
}

/** Renders a scope for `host` and returns the container its subtree portals to. */
function containerFor(host: HTMLElement): Container {
  const seen: Container[] = [];
  render(
    <PortalContainerScope host={host}>
      <Probe onContainer={(container) => seen.push(container)} />
    </PortalContainerScope>,
  );
  return seen.at(-1);
}

describe('PortalContainerScope', () => {
  test('in the main window, floating parts keep the default container', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    expect(containerFor(host)?.current).toBeNull();
    host.remove();
  });

  test('once its host moves to another window, floating parts open in that window', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const container = containerFor(host);
    // A dockview popout moves the host element into the new window's document.
    const popout = document.implementation.createHTMLDocument('popout');
    popout.body.appendChild(popout.adoptNode(host));
    expect(container?.current).toBe(popout.body);
  });

  test('outside a scope there is no container', () => {
    const seen: Container[] = [{ current: null }];
    render(<Probe onContainer={(container) => seen.push(container)} />);
    expect(seen.at(-1)).toBeUndefined();
  });
});
