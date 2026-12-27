import { describe, expect, spyOn, test, vi } from 'bun:test';

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { ShieldCheck } from 'lucide-react';

import {
  PromptOptionsMenu,
  type PromptOptionSection,
} from '@/components/prompt-input/PromptOptionsMenu';
import { MOBILE_QUERY } from '@/hooks/use-mobile';

import { renderWithProviders } from '../../helpers/render';

function modeSection(onChange: (value: string) => void): PromptOptionSection {
  return {
    id: 'mode',
    testId: 'prompt-mode-select',
    title: 'Mode',
    icon: ShieldCheck,
    value: 'autoEdit',
    options: [
      { value: 'autoEdit', label: 'Auto Edit', testId: 'prompt-mode-option-autoEdit' },
      { value: 'plan', label: 'Plan', testId: 'prompt-mode-option-plan' },
    ],
    onChange,
  };
}

function mockMobileViewport() {
  const real = window.matchMedia.bind(window);
  return spyOn(window, 'matchMedia').mockImplementation((query) => ({
    ...real(query),
    matches: query === MOBILE_QUERY,
  }));
}

describe('PromptOptionsMenu', () => {
  test('on desktop the + menu attaches a file and names each setting’s choice', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const onAttach = vi.fn();
    renderWithProviders(
      <PromptOptionsMenu
        sections={[modeSection(vi.fn())]}
        onAttach={onAttach}
        attachDisabled={false}
      />,
    );
    fireEvent.click(screen.getByTestId('prompt-options'));
    const mode = await screen.findByTestId('prompt-mode-select');
    expect(mode).toHaveTextContent('Mode');
    expect(mode).toHaveTextContent('Auto Edit');
    await act(async () => {
      fireEvent.click(screen.getByTestId('prompt-attach'));
    });
    expect(onAttach).toHaveBeenCalledTimes(1);
  });

  test('on mobile one drawer holds the attachment and every setting', async () => {
    const matchMedia = mockMobileViewport();
    const onAttach = vi.fn();
    const onChange = vi.fn();
    try {
      renderWithProviders(
        <PromptOptionsMenu
          sections={[modeSection(onChange)]}
          onAttach={onAttach}
          attachDisabled={false}
        />,
      );
      fireEvent.click(screen.getByTestId('prompt-options'));
      await screen.findByTestId('prompt-selection-drawer');
      expect(screen.getByTestId('prompt-attach')).toBeInTheDocument();
      expect(screen.getByTestId('prompt-mode-option-autoEdit')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      fireEvent.click(screen.getByTestId('prompt-mode-option-plan'));
      expect(onChange).toHaveBeenCalledWith('plan');
      await waitFor(() =>
        expect(screen.queryByTestId('prompt-selection-drawer')).not.toBeInTheDocument(),
      );
    } finally {
      matchMedia.mockRestore();
    }
  });
});
