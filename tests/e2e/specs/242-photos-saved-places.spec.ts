import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'

// Saved places (docs/plans/photos-saved-places.md, Ente's location tags): a
// name and a radius around a photo's point, kept encrypted in the Photos
// library record. The place is listed in Places with how many photos are in
// it, found by its name in search, renamed and deleted. The photo is the
// media tests' fixture, taken in Istanbul (its EXIF has GPS).

const PASSWORD = 'Deneme123*PhotosSavedPlacesPassword'

test('a place saved from a photo: listed with its count, found in search, renamed, deleted', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('psavedplace', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const photo = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../frontend/packages/files/src/media/fixtures/photo.jpg'))
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles([{ name: 'istanbul.jpg', mimeType: 'image/jpeg', buffer: photo }])
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  // From the photo's details: save its point as a place, 2 km around it.
  await page.getByRole('button', { name: /^istanbul\.jpg,/ }).click({ timeout: 60_000 })
  // The viewer may open with its details shown or not (the last choice is
  // remembered): open them, checking again after each press.
  const details = page.getByRole('complementary', { name: 'Details' })
  await expect(page.getByRole('button', { name: 'Details' })).toBeVisible({ timeout: 60_000 })
  await expect(async () => {
    if (!(await details.isVisible())) await page.keyboard.press('i')
    await expect(details).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
  const save = page.getByTestId('info-save-place')
  await expect(save).toBeVisible({ timeout: 60_000 })
  await save.click()
  const dialog = page.getByTestId('save-place-dialog')
  await dialog.getByTestId('save-place-name').fill('Old town')
  await dialog.getByTestId('save-place-radius').click()
  await page.getByRole('option', { name: '2 km' }).click()
  const stored = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records')
  await dialog.getByTestId('save-place-submit').click()
  expect((await stored).status()).toBe(200)
  await expect(page.getByText('Old town saved.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('info-in-places')).toHaveText('In Old town')
  await page.keyboard.press('Escape')

  // In Places, after a reload (read back from the record), with its one photo.
  await page.goto(appUrl('photos', '/places'))
  await page.reload()
  const listed = page.getByTestId('saved-place')
  await expect(listed).toHaveCount(1, { timeout: 60_000 })
  await expect(listed).toContainText('Old town')
  await expect(listed).toContainText('1')

  // Search finds it by name, and its photo with it.
  await page.goto(appUrl('photos', '/search?q=old%20town'))
  const found = page.getByTestId('photos-search-places')
  await expect(found.getByRole('link', { name: 'Old town' })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('button', { name: /^istanbul\.jpg,/ })).toBeVisible({ timeout: 30_000 })

  // Its page: renamed, then deleted.
  await found.getByRole('link', { name: 'Old town' }).click()
  await expect(page.getByTestId('saved-place-name')).toHaveText('Old town', { timeout: 60_000 })
  await page.getByTestId('saved-place-edit').click()
  await dialog.getByTestId('save-place-name').fill('Sultanahmet')
  await dialog.getByTestId('save-place-submit').click()
  await expect(page.getByTestId('saved-place-name')).toHaveText('Sultanahmet', { timeout: 30_000 })
  await page.getByTestId('saved-place-delete').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Sultanahmet deleted.')).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(/\/places$/)
  await expect(page.getByTestId('saved-place')).toHaveCount(0)
  await context.close()
})
