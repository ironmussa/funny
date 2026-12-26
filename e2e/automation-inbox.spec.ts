import { test, expect, waitForSidebar } from './fixtures';

test.describe('14. Automation Inbox', () => {
  test('14.1 Inbox renders', async ({ authedPage: page }) => {
    await page.goto('/inbox');
    await page.waitForLoadState('networkidle');

    await expect(page.getByTestId('inbox-search-open')).toBeVisible();
    await expect(page.getByTestId('inbox-sort')).toBeVisible();
  });

  test('14.2 Manage automations link', async ({ authedPage: page }) => {
    await page.goto('/inbox');
    await page.waitForLoadState('networkidle');

    const manageBtn = page.getByTestId('inbox-manage-automations');
    if (await manageBtn.isVisible()) {
      await manageBtn.click();
      // They open in a popup over the inbox.
      await expect(page.getByTestId('automations-dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('automations-dialog')).toBeHidden();
      await expect(manageBtn).toBeVisible();
    }
  });

  test('14.3 Status filter of the search', async ({ authedPage: page }) => {
    await page.goto('/inbox');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('inbox-search-open').click();

    await expect(page.getByTestId('inbox-search')).toBeVisible();

    for (const status of ['pending', 'reviewed', 'dismissed']) {
      await page.getByTestId(`inbox-status-${status}`).click();
      await expect(page.getByTestId(`inbox-status-${status}`)).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
  });

  test('14.4 Search filters the list in place', async ({ authedPage: page }) => {
    await page.goto('/inbox');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('inbox-search-open').click();

    await page.getByTestId('inbox-search-input').fill('no automation has this name');
    await expect(page.getByTestId('inbox-empty')).toBeVisible();
  });

  test('14.1b Navigate to inbox via sidebar', async ({ authedPage: page }) => {
    await waitForSidebar(page);

    // Find and click the Automation Inbox button in the sidebar
    const inboxLink = page.getByText('Automation Inbox');
    if (await inboxLink.isVisible().catch(() => false)) {
      await inboxLink.click();
      await expect(page).toHaveURL(/\/inbox/);
    }
  });
});
