import { test, expect, waitForSidebar } from './fixtures';

test('app loads and shows sidebar', async ({ authedPage: page }) => {
  await waitForSidebar(page);
  await expect(page.getByTestId('app-sidebar-preferences')).toBeVisible();
  await expect(page.getByTestId('sidebar-add-project')).toBeVisible();
});
