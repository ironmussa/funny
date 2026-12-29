/**
 * Every toast has the same bound on its text: a long message (a git hook's
 * whole output on a failed push) is cut at a few lines and long words wrap,
 * instead of the toast filling the screen.
 */
import { afterEach, describe, expect, jest, test } from 'bun:test';

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { toast, Toaster } from '@/components/ui/toast';

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
});

describe('Toaster', () => {
  test("a long toast's title and description are clamped and wrap", async () => {
    const { baseElement } = render(<Toaster />);
    const long = 'src/__tests__/data/background.test.tsx: (pass) loading '.repeat(80);
    act(() => {
      toast.error(long, { description: long });
    });
    await waitFor(() =>
      expect(baseElement.querySelector('[data-slot="toast-title"]')).not.toBeNull(),
    );
    for (const part of ['[data-slot="toast-title"]', '[data-slot="toast-description"]']) {
      const element = baseElement.querySelector(part)!;
      expect(element.className).toContain('line-clamp-4');
      expect(element.className).toContain('break-words');
    }
  });

  test("a thread's toast shows its title as the thread lists do", async () => {
    const { findByTestId } = render(<Toaster />);
    act(() => {
      toast.success(<ThreadTitle thread={{ title: '/improve-from-telemetry' }} variant="toast" />);
    });
    const chip = await findByTestId('thread-title-slash-command');
    expect(chip).toHaveTextContent(/^improve-from-telemetry$/);
    expect(chip.closest('[data-slot="toast-title"]')).not.toBeNull();
  });

  test('renders an inline close button that dismisses the toast', async () => {
    const { baseElement } = render(<Toaster />);
    act(() => {
      toast.success('Saved changes');
    });
    await waitFor(() => expect(baseElement.querySelector('[data-slot="toast"]')).not.toBeNull());
    const closeBtn = baseElement.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
    expect(closeBtn).not.toBeNull();
    fireEvent.click(closeBtn);
    await waitFor(() => expect(baseElement.querySelector('[data-slot="toast"]')).toBeNull());
  });
});

describe('swiping a toast away', () => {
  // Base UI drops its transform on release: the class for the direction is what throws it out.
  test('on a phone, a toast thrown to the left leaves to the left', async () => {
    const { baseElement } = render(<Toaster position="top" />);
    act(() => {
      toast.error('Push failed');
    });
    const el = await waitFor(() => {
      const found = baseElement.querySelector<HTMLElement>('[data-slot="toast"]');
      if (!found) throw new Error('no toast yet');
      return found;
    });
    const at = (clientX: number) => ({ pointerId: 1, button: 0, clientX, clientY: 10 });
    fireEvent.pointerDown(el, at(200));
    for (const x of [200, 160, 110]) fireEvent.pointerMove(el, at(x));
    expect(el).toHaveAttribute('data-swipe-direction', 'left');
    expect(el.className).toContain(
      'data-ending-style:data-[swipe-direction=left]:[transform:translateX(',
    );
    fireEvent.pointerUp(el, at(110));
    await waitFor(() => expect(el.isConnected).toBe(false));
  });
});

describe('on a phone', () => {
  test('a toast is one line until a tap opens the whole message', async () => {
    const { baseElement, findByTestId } = render(<Toaster position="top" />);
    act(() => {
      toast.error('Push failed', { description: 'The hook refused it' });
    });
    const item = await findByTestId('toast-phone');
    const part = (name: string) => baseElement.querySelector(`[data-slot="toast-${name}"]`);
    expect(part('title')).toHaveClass('truncate');
    expect(part('description')).toHaveClass('sr-only');
    fireEvent.click(item);
    expect(part('title')).not.toHaveClass('truncate');
    expect(part('description')).not.toHaveClass('sr-only');
  });

  test('its text is as large as the rest of the phone screen', async () => {
    const { baseElement, findByTestId } = render(<Toaster position="top" />);
    act(() => {
      toast.success('Thread done', { description: 'All tests pass' });
    });
    await findByTestId('toast-phone');
    const part = (name: string) => baseElement.querySelector(`[data-slot="toast-${name}"]`);
    expect(part('title')).toHaveClass('text-base');
    fireEvent.click(await findByTestId('toast-phone'));
    expect(part('description')).toHaveClass('text-sm');
  });

  test('its buttons are large enough for a finger', async () => {
    const { findByTestId } = render(<Toaster position="top" />);
    act(() => {
      toast.success('Thread done', { action: { label: 'View', onClick() {} } });
    });
    fireEvent.click(await findByTestId('toast-phone'));
    // `touch-target` places its 44px area against the button, so the button is positioned.
    expect(await findByTestId('toast-action')).toHaveClass('touch-target', 'relative', 'h-8');
    expect(await findByTestId('toast-close')).toHaveClass('touch-target', 'relative', 'size-8');
  });

  test('successes leave first, toasts with an action last', () => {
    jest.useFakeTimers();
    try {
      const closed: string[] = [];
      const onClose = (name: string) => ({ onClose: () => closed.push(name) });
      render(<Toaster position="top" duration={5000} />);
      act(() => {
        toast.error('action', { ...onClose('action'), action: { label: 'Undo', onClick() {} } });
        toast.error('error', onClose('error'));
        toast.success('success', onClose('success'));
      });
      act(() => jest.advanceTimersByTime(2600));
      expect(closed).toEqual(['success']);
      act(() => jest.advanceTimersByTime(2500));
      expect(closed).toEqual(['success', 'error']);
      act(() => jest.advanceTimersByTime(20_000));
      expect(closed).toEqual(['success', 'error', 'action']);
    } finally {
      jest.useRealTimers();
    }
  });
});
