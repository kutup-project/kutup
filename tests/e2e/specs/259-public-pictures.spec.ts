import { fileURLToPath } from 'node:url'
import type { Locator } from '@playwright/test'
import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { createFolder, item, itemAction, openItem } from '../fixtures/drive'

// Pictures behind a public link are shown on its page, without an account:
// a folder's one after another, and a link to one picture opens on it.

const PASSWORD = 'Deneme123*PublicPicturesPassword'
const fixture = (name: string) => fileURLToPath(new URL(`../../../frontend/packages/files/src/media/fixtures/${name}`, import.meta.url))

async function drawn(picture: Locator) {
  await expect(picture).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 30_000 }).toBe(true)
}

test('a public link shows its pictures', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('pubpics', PASSWORD))
  const page = await openDrive(context)
  await createFolder(page, 'Trip')
  await openItem(page, 'Trip')
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Trip', { timeout: 30_000 })
  await page.getByRole('button', { name: 'New' }).first().click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Upload files' }).click()])
  await chooser.setFiles(['photo.jpg', 'small.heic'].map(fixture))
  for (const name of ['photo.jpg', 'small.heic']) await expect(item(page, name)).toBeVisible({ timeout: 60_000 })

  // A link to one picture, from its page.
  await openItem(page, 'photo.jpg')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create a public link' }).click()
  const link = dialog.getByTestId('new-file-link')
  await expect(link).toBeVisible({ timeout: 30_000 })
  const visitor = await browser.newContext()
  const one = await visitor.newPage()
  await one.goto(await link.inputValue())
  await drawn(one.getByRole('dialog').getByRole('img', { name: 'photo.jpg', exact: true }))
  await expect(one.getByRole('button', { name: 'Next file' })).toHaveCount(0)
  // Closed, it stays closed; the file is listed behind it.
  await one.keyboard.press('Escape')
  await expect(one.getByRole('dialog')).toHaveCount(0)
  await expect(item(one, 'photo.jpg')).toBeVisible()

  // The folder's link: from one picture to the next and back.
  await page.goto(appUrl('drive', '/'))
  await itemAction(page, 'Trip', 'Get public link')
  const field = page.getByRole('dialog').getByRole('textbox')
  await expect(field).toHaveValue(/#v1\./, { timeout: 30_000 })
  const all = await visitor.newPage()
  await all.goto(await field.inputValue())
  await expect(item(all, 'photo.jpg')).toBeVisible({ timeout: 60_000 })
  await expect(all.getByRole('dialog')).toHaveCount(0)
  await all.goto(`${all.url().replace('#', '?sort=name&dir=asc#')}`)
  await expect(item(all, 'photo.jpg')).toBeVisible({ timeout: 60_000 })
  await itemAction(all, 'photo.jpg', 'View')
  const shown = all.getByRole('dialog')
  await drawn(shown.getByRole('img', { name: 'photo.jpg', exact: true }))
  await expect(shown.getByRole('button', { name: 'Previous file' })).toBeDisabled()
  await all.keyboard.press('ArrowRight')
  await drawn(shown.getByRole('img', { name: 'small.heic', exact: true }))
  await expect(shown.getByRole('button', { name: 'Next file' })).toBeDisabled()
  await shown.getByRole('button', { name: 'Previous file' }).click()
  await drawn(shown.getByRole('img', { name: 'photo.jpg', exact: true }))
  await visitor.close()
  await context.close()
})
