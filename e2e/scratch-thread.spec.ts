import { test, expect } from './fixtures';

test.describe('Scratch threads', () => {
  test('user can open the scratch compose form', async ({ authedPage: page }) => {
    // A scratch thread is started from its route (or the keyboard shortcut).
    // No project needed.
    await page.goto('/scratch/new');

    // The compose form must render in scratch mode — only prompt + model.
    const composeRoot = page.getByTestId('new-thread-scratch');
    await expect(composeRoot).toBeVisible();
    await expect(page.getByTestId('new-thread-scratch-prompt')).toBeVisible();

    // No review pane for scratch threads: its rail icon stays, disabled.
    await expect(page.getByTestId('tool-rail-review')).toBeDisabled();

    // Branch picker / project context should NOT be rendered.
    await expect(page.getByTestId('new-thread-branch-picker')).toHaveCount(0);
  });
});
