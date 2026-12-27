import { expect, test } from 'bun:test';

import { render, screen } from '@testing-library/react';

import { ProjectSettingRow } from '@/components/general-settings-project/setting-primitives';

// "Default Model" has two pickers, wider than what a phone leaves beside the text, and
// was drawn over it. There is no layout in this DOM, so the test holds what lets the row
// wrap: the row itself, a text with a width of its own and a control no wider than the row.
test('a control that does not fit beside its text goes under it', () => {
  render(
    <ProjectSettingRow settingId={null} title="Default Model" description="For new threads">
      <button data-testid="control" />
    </ProjectSettingRow>,
  );
  const control = screen.getByTestId('control').parentElement;
  expect(control).toHaveClass('max-w-full');
  expect(control?.parentElement).toHaveClass('flex-wrap');
  expect(control?.previousElementSibling).toHaveClass('basis-40', 'flex-1');
});
