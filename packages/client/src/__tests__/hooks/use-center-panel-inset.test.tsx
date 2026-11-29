/**
 * The full-window board stops at the center panel's edges, so the review pane
 * beside the center stays visible. Dockview mounts the center after the board,
 * so the hook must find it when it appears, not only at mount.
 */
import { describe, expect, test } from 'bun:test';

import { act, render, waitFor } from '@testing-library/react';

import { CENTER_PANEL_ATTR, useCenterPanelInset } from '@/hooks/use-center-panel-inset';

const rect = (right: number, bottom: number) =>
  ({ right, bottom, left: 0, top: 0, width: right, height: bottom, x: 0, y: 0 }) as DOMRect;

function Overlay() {
  const [ref, inset] = useCenterPanelInset();
  return <div ref={ref} data-testid="overlay" data-right={inset.right} />;
}

describe('useCenterPanelInset', () => {
  test('measures the center panel mounted after the overlay', async () => {
    const container = document.createElement('div');
    container.getBoundingClientRect = () => rect(1885, 1080);
    document.body.appendChild(container);
    const { getByTestId } = render(<Overlay />, { container });
    expect(getByTestId('overlay').dataset.right).toBe('0');

    const center = document.createElement('div');
    center.setAttribute(CENTER_PANEL_ATTR, '');
    center.getBoundingClientRect = () => rect(1062, 1080);
    act(() => {
      container.appendChild(center);
    });

    await waitFor(() => expect(getByTestId('overlay').dataset.right).toBe('823'));
    container.remove();
  });
});
