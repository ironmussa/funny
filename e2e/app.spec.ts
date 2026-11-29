import { test, expect, waitForSidebar } from './fixtures';

test('app loads and shows sidebar', async ({ authedPage: page }) => {
  await waitForSidebar(page);
  await expect(page.getByTestId('app-sidebar-user-menu')).toBeVisible();
  await expect(page.getByTestId('app-sidebar-project-switcher')).toBeVisible();
});
