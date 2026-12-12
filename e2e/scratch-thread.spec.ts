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

    // No git tools for scratch threads: the launcher does not offer them.
    // The workbench (synced per user) may already hold tabs: show it, then open a New tab.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    if (!(await page.getByTestId('workbench-new-tab').isVisible())) {
      await page.keyboard.press('Control+Alt+b');
    }
    if (!(await page.getByTestId('tool-launcher').isVisible())) {
      await page.getByTestId('workbench-new-tab').click();
    }
    await expect(page.getByTestId('tool-launcher')).toBeVisible();
    await expect(page.getByTestId('tool-launcher-item-changes')).toHaveCount(0);

    // Branch picker / project context should NOT be rendered.
    await expect(page.getByTestId('new-thread-branch-picker')).toHaveCount(0);
  });
});
