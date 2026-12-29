import { describe, expect, test, setDefaultTimeout } from 'bun:test';

/**
 * Issue #597: the dictation spinner was off-center and wobbled. A Button's
 * `[&_svg]:size-4` made the spinner's svg 16px while the box it turns in kept
 * the spinner's own 14px, so it rotated around the box's center, not the
 * glyph's. A spinner in a button now takes the button's icon size, box and
 * svg alike, like the icons it replaces.
 */
import { screen } from '@testing-library/react';

import { DictationButton, SendOrStopButton } from '@/components/prompt-input/PromptToolbarButtons';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

import { renderWithProviders } from '../../helpers/render';

setDefaultTimeout(60_000);

/** The size utility an arbitrary variant like `[&_svg]:size-4` gives its targets. */
function variantSize(className: string, target: string): string | undefined {
  const prefix = `[&_${target}]:`;
  return className
    .split(/\s+/)
    .find((c) => c.startsWith(prefix) && c.slice(prefix.length).startsWith('size-'))
    ?.slice(prefix.length);
}

function spinnerParts(container: HTMLElement) {
  const spinner = container.querySelector<HTMLElement>('[data-slot="spinner"]');
  const turn = spinner?.querySelector<HTMLElement>('[data-slot="spinner-turn"]');
  const svg = turn?.querySelector('svg');
  return { spinner, turn, svg };
}

describe('Spinner inside a Button', () => {
  test('gets the same size as the svg icons of a size="icon-sm" button', () => {
    const { container } = renderWithProviders(
      <Button size="icon-sm" data-testid="btn">
        <Spinner size="sm" />
      </Button>,
    );
    const button = screen.getByTestId('btn');
    const iconSize = variantSize(button.className, 'svg');
    expect(iconSize).toBe('size-4');
    expect(variantSize(button.className, '[data-slot=spinner]')).toBe(iconSize);

    const { spinner, turn, svg } = spinnerParts(container);
    // The svg fills the box that turns, whatever an ancestor's `[&_svg]:size-*` says.
    expect(svg?.getAttribute('class')).toContain('size-full!');
    expect(turn?.className).toContain('size-full');
    // The animation stays on the span, never on the svg.
    expect(turn?.className).toContain('animate-spin');
    expect(svg?.getAttribute('class')).not.toContain('animate-spin');
    expect(spinner?.getAttribute('role')).toBe('status');
    expect(spinner?.getAttribute('aria-label')).toBe('Loading');
    expect(spinner?.className).toContain('[content-visibility:auto]');
  });
});

describe('DictationButton states', () => {
  const states = {
    idle: { isRecording: false, isTranscribing: false },
    recording: { isRecording: true, isTranscribing: false },
    transcribing: { isRecording: false, isTranscribing: true },
  } as const;

  test('every state renders the same square button size', () => {
    const sizes = Object.values(states).map((state) => {
      const { unmount } = renderWithProviders(
        <DictationButton {...state} loading={false} onToggleRecording={() => {}} />,
      );
      const button = screen.getByTestId('prompt-dictate');
      const classes = button.className.split(/\s+/);
      const size = classes.find((c) => /^size-\d/.test(c));
      const glyph = variantSize(button.className, 'svg');
      const spinner = variantSize(button.className, '[data-slot=spinner]');
      unmount();
      return { size, glyph, spinner };
    });
    for (const s of sizes)
      expect(s).toEqual({ size: 'size-8', glyph: 'size-4', spinner: 'size-4' });
  });

  test('the transcribing state shows a spinner in place of the mic', () => {
    const { container } = renderWithProviders(
      <DictationButton {...states.transcribing} loading={false} onToggleRecording={() => {}} />,
    );
    const { spinner, svg } = spinnerParts(container);
    expect(spinner).not.toBeNull();
    expect(svg?.getAttribute('class')).toContain('size-full!');
  });
});

describe('SendOrStopButton loading', () => {
  test('its spinner takes the button icon size, like the ArrowUp it replaces', () => {
    const { container } = renderWithProviders(
      <SendOrStopButton
        showStop={false}
        loading
        queueLabel={false}
        onSend={() => {}}
        onStop={() => {}}
      />,
    );
    const { spinner, svg } = spinnerParts(container);
    const button = spinner?.closest('button');
    expect(button).not.toBeNull();
    expect(variantSize(button!.className, '[data-slot=spinner]')).toBe(
      variantSize(button!.className, 'svg'),
    );
    expect(svg?.getAttribute('class')).toContain('size-full!');
  });
});

// They were 28px on a phone.
describe('the prompt buttons on a phone', () => {
  test('send, stop and dictation are touch targets', () => {
    renderWithProviders(
      <>
        <SendOrStopButton showStop={false} loading={false} queueLabel={false} onSend={() => {}} />
        <SendOrStopButton showStop loading={false} queueLabel={false} onSend={() => {}} />
        <DictationButton isRecording={false} isTranscribing={false} loading={false} />
      </>,
    );
    for (const id of ['prompt-send', 'prompt-stop', 'prompt-dictate']) {
      expect(screen.getByTestId(id)).toHaveClass('size-8', 'phone:size-touch');
    }
  });
});
