import { expect, test } from '../fixtures/test'
import { newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { createFolder, item, openItem } from '../fixtures/drive'

// My files' folders as a tree in the sidebar: opened a level at a time, each
// a link to its page, and a place to drop what the open folder shows.

test('the sidebar shows the folders, opens them and takes dropped items', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('sidetree', 'Deneme123*SidebarFoldersPassword'))
  const page = await openDrive(context)
  const nav = page.getByRole('navigation').first()
  await createFolder(page, 'Work')
  await createFolder(page, 'Archive 2026')
  await openItem(page, 'Work')
  await createFolder(page, 'Reports')

  // Closed at first; a level at a time.
  await expect(nav.getByRole('link', { name: 'Work' })).toHaveCount(0)
  await nav.getByRole('button', { name: 'Show the folders in My files' }).click()
  await expect(nav.getByRole('link', { name: 'Work' })).toHaveAttribute('aria-current', 'page')
  await expect(nav.getByRole('link', { name: 'Reports' })).toHaveCount(0)
  await nav.getByRole('button', { name: 'Show the folders in Work' }).click()
  await nav.getByRole('link', { name: 'Reports' }).click()
  await expect(nav.getByRole('link', { name: 'Reports' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'My files' })).toHaveCount(0)

  // Dragged from the open folder onto one in the sidebar: moved there.
  await nav.getByRole('link', { name: 'Work' }).click()
  const row = item(page, 'Reports').locator('xpath=ancestor::*[@draggable="true"][1]')
  await row.dragTo(nav.getByRole('link', { name: 'Archive 2026' }))
  await expect(item(page, 'Reports')).toHaveCount(0, { timeout: 30_000 })
  await expect(nav.getByRole('button', { name: /folders in Work$/ })).toHaveCount(0, { timeout: 30_000 })
  await nav.getByRole('button', { name: 'Show the folders in Archive 2026' }).click()
  await expect(nav.getByRole('link', { name: 'Reports' })).toBeVisible()
  await nav.getByRole('link', { name: 'Archive 2026' }).click()
  await expect(item(page, 'Reports')).toBeVisible({ timeout: 30_000 })
  await context.close()
})
