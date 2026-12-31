import { fileURLToPath } from 'node:url'
import type { Locator } from '@playwright/test'
import { expect, test } from '../fixtures/test'
import { newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { item, itemAction, openItem } from '../fixtures/drive'

// Chromium draws neither HEIC nor RAW: Drive converts them on the device, in
// Quick Look and on the file's page.

const PASSWORD = 'Deneme123*HeicRawPassword'
const fixture = (name: string) => fileURLToPath(new URL(`../../../frontend/packages/files/src/media/fixtures/${name}`, import.meta.url))

async function drawn(picture: Locator) {
  await expect(picture).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), { timeout: 30_000 }).toBe(true)
}

test('HEIC and RAW pictures open in Quick Look and on the file's page', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('heicraw', PASSWORD))
  const page = await openDrive(context)
  await page.getByRole('button', { name: 'New' }).first().click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Upload files' }).click()])
  await chooser.setFiles(['small.heic', 'fake.dng'].map(fixture))

  for (const name of ['small.heic', 'fake.dng']) {
    await expect(item(page, name)).toBeVisible({ timeout: 60_000 })
    await itemAction(page, name, 'Quick look')
    const look = page.getByRole('dialog')
    await drawn(look.getByRole('img', { name, exact: true }))
    await page.keyboard.press('Escape')
    await expect(look).toHaveCount(0)
  }

  // The file's own page.
  await openItem(page, 'small.heic')
  await drawn(page.getByRole('img', { name: 'small.heic', exact: true }))
  await context.close()
})
