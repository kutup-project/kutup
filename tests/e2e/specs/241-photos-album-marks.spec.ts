import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'

// Pin, archive and hide an album (docs/plans/photos-album-marks.md, Ente's
// album menu): your own marks in the Photos library record. A pinned album
// leads the album list; an archived one leaves it for Archive and its photos
// leave the timeline; a hidden one shows only in Hidden, behind its lock.
// The marks come back after a reload.

const PASSWORD = 'Deneme123*PhotosAlbumMarksPassword'
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

const tile = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')},`) })

async function newAlbum(page: Page, name: string, photo?: string) {
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await page.getByRole('dialog').getByRole('textbox').fill(name)
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('link', { name: new RegExp(name) }).first().click({ timeout: 60_000 })
  if (!photo) return
  await expect(page.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('album-upload').click()])
  await chooser.setFiles([{ name: photo, mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByText(`1 photo added to ${name}.`)).toBeVisible({ timeout: 120_000 })
  await expect(tile(page, photo)).toBeVisible({ timeout: 60_000 })
}

async function markAlbum(page: Page, name: string, action: 'album-pin' | 'album-archive' | 'album-hide', done: string) {
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('link', { name: new RegExp(name) }).first().click({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Album actions' }).click({ timeout: 60_000 })
  const stored = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records')
  await page.getByTestId(action).click()
  expect((await stored).status()).toBe(200)
  await expect(page.getByText(done)).toBeVisible({ timeout: 30_000 })
}

test('an album pinned, archived and hidden: the list, the timeline, Archive and Hidden follow', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('palbummarks', PASSWORD))
  const page = await context.newPage()
  await newAlbum(page, 'Trip', 'trip-1.png')
  await newAlbum(page, 'Secret', 'secret-1.png')
  await newAlbum(page, 'Alps')

  await page.goto(appUrl('photos'))
  await expect(tile(page, 'trip-1.png')).toBeVisible({ timeout: 60_000 })
  await expect(tile(page, 'secret-1.png')).toBeVisible()

  // Pinned: first in the list, though Alps and Secret changed after it.
  await markAlbum(page, 'Trip', 'album-pin', 'Trip pinned to the top of Albums.')
  await page.goto(appUrl('photos', '/albums'))
  const cards = page.getByTestId('album-card')
  await expect(cards.first()).toContainText('Trip', { timeout: 60_000 })
  await expect(cards.first().getByTestId('album-pinned')).toBeVisible()

  // Archived: out of the list and its photo out of the timeline; listed in Archive.
  await markAlbum(page, 'Alps', 'album-archive', 'Alps archived: its photos are out of the timeline and Places.')
  await markAlbum(page, 'Trip', 'album-archive', 'Trip archived: its photos are out of the timeline and Places.')
  await page.goto(appUrl('photos', '/albums'))
  await expect(cards).toHaveCount(1, { timeout: 60_000 })
  await expect(cards.first()).toContainText('Secret')
  await page.goto(appUrl('photos'))
  await expect(tile(page, 'secret-1.png')).toBeVisible({ timeout: 60_000 })
  await expect(tile(page, 'trip-1.png')).toHaveCount(0, { timeout: 30_000 })
  await page.goto(appUrl('photos', '/archive'))
  const archived = page.getByTestId('archive-albums')
  await expect(archived.getByTestId('album-card')).toHaveCount(2, { timeout: 60_000 })
  // Opened, an archived album shows its photos.
  await archived.getByRole('link', { name: /Trip/ }).click()
  await expect(tile(page, 'trip-1.png')).toBeVisible({ timeout: 60_000 })

  // Hidden: out of the list, its photo out of the timeline and search; in Hidden after the lock.
  await markAlbum(page, 'Secret', 'album-hide', 'Secret hidden: find it in Hidden.')
  await expect(page).toHaveURL(/\/albums$/)
  await expect(page.getByText('No albums here')).toBeVisible({ timeout: 60_000 })
  await expect(cards).toHaveCount(0)

  // After a reload, read back from the record.
  await page.goto(appUrl('photos'))
  await page.reload()
  await expect(page.getByRole('button', { name: 'Upload', exact: true }).first()).toBeVisible({ timeout: 120_000 })
  await expect(tile(page, 'secret-1.png')).toHaveCount(0, { timeout: 60_000 })
  await expect(tile(page, 'trip-1.png')).toHaveCount(0)
  await page.goto(appUrl('photos', '/search?q=secret'))
  await expect(page.getByTestId('photos-search-albums')).toHaveCount(0, { timeout: 30_000 })
  await expect(tile(page, 'secret-1.png')).toHaveCount(0)

  await page.goto(appUrl('photos', '/hidden'))
  const gate = page.getByTestId('hidden-gate')
  await gate.getByTestId('hidden-gate-password').fill(PASSWORD, { timeout: 120_000 })
  await gate.getByTestId('hidden-gate-open').click()
  await expect(gate).toHaveCount(0, { timeout: 60_000 })
  const hidden = page.getByTestId('hidden-albums')
  await expect(hidden.getByTestId('album-card')).toHaveCount(1, { timeout: 60_000 })
  await hidden.getByRole('link', { name: /Secret/ }).click()
  await expect(tile(page, 'secret-1.png')).toBeVisible({ timeout: 60_000 })

  // Unhidden, it is back in the list.
  await page.getByRole('button', { name: 'Album actions' }).click()
  await page.getByTestId('album-unhide').click()
  await expect(page.getByText('Secret is back in Albums.')).toBeVisible({ timeout: 30_000 })
  await page.goto(appUrl('photos', '/albums'))
  await expect(cards).toHaveCount(1, { timeout: 60_000 })
  await expect(cards.first()).toContainText('Secret')
  await context.close()
})
