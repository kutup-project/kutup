// Your own marks on photos (docs/plans/photos.md): a favourite is stored as
// the account's Photos library record (an account record of this account,
// docs/plans/w1-account-record.md) and comes back after a reload, and the next
// mark is that record's successor.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'
import { acceptShare } from '../fixtures/drive'

const PASSWORD = 'correct horse battery staple 121'
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

test('a favourite is kept in the library record and survives a reload', async ({ browser }) => {
  test.slow()
  const account = newAccount('marks', PASSWORD)
  const context = await browser.newContext()
  await registerAccount(context, account)
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })

  const names = ['first.png', 'second.png']
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(names.map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  const tile = (name: string) => page.getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')},`) })
  const heart = (name: string) => tile(name).locator('xpath=..').getByLabel('Favourite', { exact: true })
  const favourite = async (name: string) => {
    await page.getByRole('checkbox', { name: `Select ${name}` }).click()
    const stored = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records')
    await page.getByRole('button', { name: 'Favourite', exact: true }).click()
    expect((await stored).status()).toBe(200)
    await expect(page.getByText('Added to favourites')).toBeVisible()
    await page.keyboard.press('Escape')
  }

  // The first mark starts the record; the second is its successor.
  await expect(tile(names[0])).toBeVisible({ timeout: 60_000 })
  await favourite(names[0])
  await expect(heart(names[0])).toBeVisible()
  await favourite(names[1])

  // Read back from the server and opened with the account's key.
  await page.reload()
  await expect(tile(names[0])).toBeVisible({ timeout: 60_000 })
  await expect(heart(names[0])).toBeVisible({ timeout: 30_000 })
  await expect(heart(names[1])).toBeVisible()

  // The Favourites page lists both.
  await page.goto(appUrl('photos', '/favourites'))
  await expect(tile(names[0])).toBeVisible({ timeout: 30_000 })
  await expect(tile(names[1])).toBeVisible()

  // Hidden, the first is out of the timeline.
  await page.goto(appUrl('photos'))
  await page.getByRole('checkbox', { name: `Select ${names[0]}` }).click({ timeout: 60_000 })
  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  const hidden = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records')
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click()
  expect((await hidden).status()).toBe(200)
  await expect(tile(names[0])).toHaveCount(0)

  // While the marks load it doesn't show either, nor when they can't be read.
  let ask = () => {}
  const asked = new Promise<void>((resolve) => (ask = resolve))
  let refuse = () => {}
  const refused = new Promise<void>((resolve) => (refuse = resolve))
  await page.route('**/api/v1/account/records/photosLibrary*', async (route) => {
    ask()
    await refused
    await route.abort()
  })
  const listed = page.waitForResponse((r) => /\/drive\/collections\/[^/]+\/files$/.test(new URL(r.url()).pathname))
  await page.reload()
  await Promise.all([asked, listed])
  await page.waitForTimeout(3_000)
  await expect(page.getByRole('button', { name: /\.png,/ })).toHaveCount(0)
  refuse()
  await expect(page.getByText('Your library could not be loaded')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('button', { name: /\.png,/ })).toHaveCount(0)

  await page.unroute('**/api/v1/account/records/photosLibrary*')
  await page.reload()
  await expect(tile(names[1])).toBeVisible({ timeout: 60_000 })
  await expect(tile(names[0])).toHaveCount(0)
  await context.close()
})

// The viewer zooms (Ente's photoswipe): a double click zooms in and back,
// + and 0 from the keyboard; a new photo opens whole.
test('the viewer zooms in and back out', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('zoom', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(['one.png', 'two.png'].map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  // The first photo in the grid: → has one after it.
  await page.getByRole('button', { name: /\.png,/ }).first().click()
  const stage = page.getByTestId('viewer-zoom')
  const shown = page.locator('img[data-viewer-image]')
  const first = await shown.getAttribute('alt', { timeout: 30_000 })
  await expect(stage).toHaveAttribute('data-scale', '1.00', { timeout: 60_000 })
  await stage.dblclick()
  await expect(stage).toHaveAttribute('data-scale', '2.50')
  await stage.dblclick()
  await expect(stage).toHaveAttribute('data-scale', '1.00')
  await page.keyboard.press('+')
  await expect(stage).toHaveAttribute('data-scale', '1.50')
  await page.keyboard.press('0')
  await expect(stage).toHaveAttribute('data-scale', '1.00')
  await page.keyboard.press('+')
  await page.keyboard.press('ArrowRight')
  await expect(stage).toHaveAttribute('data-scale', '1.00')

  // ? lists the viewer's keys; Escape closes the list, not the viewer.
  await page.keyboard.press('?')
  const keys = page.getByTestId('shortcuts-dialog')
  await expect(keys).toBeVisible()
  await expect(keys).toContainText('Full screen')
  await page.keyboard.press('Escape')
  await expect(keys).toBeHidden()
  await expect(stage).toBeVisible()

  // A slideshow goes on by itself and stops at the last photo.
  await page.keyboard.press('ArrowLeft')
  await expect(shown).toHaveAttribute('alt', first!, { timeout: 30_000 })
  await page.getByTestId('viewer-slideshow').click()
  await expect(shown).not.toHaveAttribute('alt', first!, { timeout: 15_000 })
  await expect(page.getByTestId('viewer-slideshow')).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 })
  await context.close()
})

// Search in Photos (Ente's search bar): on the device, over each photo's
// name, caption, camera, kind and date; "/" goes to the box, and clearing
// it goes back.
test('search finds photos by their words', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('psearch', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(['beach-kas.png', 'mountain.png'].map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  await page.keyboard.press('/')
  const box = page.getByTestId('photos-search')
  await expect(box).toBeFocused()
  await box.fill('KAŞ')
  await expect.poll(() => new URL(page.url()).pathname).toBe('/search')
  await expect(page.getByRole('button', { name: /^beach-kas\.png,/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: /^mountain\.png,/ })).toHaveCount(0)
  await box.fill('photo mountain')
  await expect(page.getByRole('button', { name: /^mountain\.png,/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: /^beach-kas\.png,/ })).toHaveCount(0)
  await box.fill('')
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  await context.close()
})

// Fixing the date of many photos at once (Ente's "Fix time"): selected, one
// time set for all, sealed in each record; search then finds them by it.
test('many photos get one date at once', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('pfix', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const names = ['a.png', 'b.png']
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(names.map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  for (const name of names) await page.getByRole('checkbox', { name: `Select ${name}` }).click()
  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByTestId('selection-fix').click()
  const dialog = page.getByTestId('fix-details')
  await dialog.getByTestId('fix-date-set').check()
  await dialog.getByTestId('fix-when').fill('2019-03-04T10:00')
  await dialog.getByTestId('fix-apply').click()
  await expect(page.getByText('2 photos changed.')).toBeVisible({ timeout: 60_000 })

  await page.getByTestId('photos-search').fill('2019 march')
  for (const name of names) await expect(page.getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')},`) })).toBeVisible({ timeout: 60_000 })
  await context.close()
})

// Upload into an album (Ente's): into the library first, then into the
// album once the library lists them.
test('photos uploaded from an album land in it', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('palbumup', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await page.getByRole('dialog').getByRole('textbox').fill('Trip')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('link', { name: /Trip/ }).first().click({ timeout: 60_000 })
  await expect(page.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })

  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('album-upload').click()])
  await chooser.setFiles(['trip-1.png', 'trip-2.png'].map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('2 photos added to Trip.')).toBeVisible({ timeout: 120_000 })
  for (const name of ['trip-1.png', 'trip-2.png']) {
    await expect(page.getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')},`) })).toBeVisible({ timeout: 60_000 })
  }

  // Ente's "Download album": the album as one ZIP named after it, both photos
  // in it. Without a save picker the browser saves the small ZIP itself.
  await page.evaluate(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
  })
  await page.getByRole('button', { name: 'Album actions' }).click()
  const [zip] = await Promise.all([page.waitForEvent('download'), page.getByTestId('album-download').click()])
  expect(zip.suggestedFilename()).toBe('Trip.zip')
  const bytes = await (await zip.createReadStream()).toArray()
  const body = Buffer.concat(bytes).toString('latin1')
  expect(body).toContain('trip-1.png')
  expect(body).toContain('trip-2.png')
  await context.close()
})

// Ente's album map: an album with a photo taken somewhere offers "Show on
// map", which opens the album's own map with the way back to it. The photo
// is the media tests' fixture, taken in Istanbul (its EXIF has GPS).
test("an album's photos open on its own map", async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('palbummap', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await page.getByRole('dialog').getByRole('textbox').fill('Istanbul')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('link', { name: /Istanbul/ }).first().click({ timeout: 60_000 })
  await expect(page.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })
  const albumUrl = page.url()

  // Without a place, nothing to show.
  await page.getByRole('button', { name: 'Album actions' }).click()
  await expect(page.getByTestId('album-map')).toBeDisabled()
  await page.keyboard.press('Escape')

  const photo = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../frontend/packages/files/src/media/fixtures/photo.jpg'))
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('album-upload').click()])
  await chooser.setFiles([{ name: 'istanbul.jpg', mimeType: 'image/jpeg', buffer: photo }])
  await expect(page.getByText('1 photo added to Istanbul.')).toBeVisible({ timeout: 120_000 })

  await expect
    .poll(
      async () => {
        await page.getByRole('button', { name: 'Album actions' }).click()
        const enabled = await page.getByTestId('album-map').isEnabled()
        await page.keyboard.press('Escape')
        return enabled
      },
      { timeout: 60_000 },
    )
    .toBe(true)
  await page.getByRole('button', { name: 'Album actions' }).click()
  await page.getByTestId('album-map').click()
  await expect(page).toHaveURL(/\/albums\/[^/]+\/places$/)
  // The map, when maps are on here; the way to turn them on otherwise.
  const map = page.getByTestId('places-map')
  const off = page.getByRole('link', { name: 'Turn on maps' })
  await expect(map.or(off)).toBeVisible({ timeout: 60_000 })
  if (await map.isVisible()) {
    await expect(page.getByText('1 photo in view')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('album-places-back').click()
    await expect(page).toHaveURL(albumUrl)
  }
  await context.close()
})

// An album's record (docs/plans/photos-tags-album-details.md): its owner
// sets the order of its photos and its cover, and both come back after a
// reload, sealed under the album's key; the album list's sort is the
// account's, in its library record.
test("an album keeps its owner's order and cover", async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('palbumrec', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await page.getByRole('dialog').getByRole('textbox').fill('Coast')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('link', { name: /Coast/ }).first().click({ timeout: 60_000 })
  await expect(page.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })
  const names = ['coast-1.png', 'coast-2.png', 'coast-3.png']
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('album-upload').click()])
  await chooser.setFiles(names.map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('3 photos added to Coast.')).toBeVisible({ timeout: 120_000 })
  const tiles = page.getByRole('button', { name: /^coast-\d\.png,/ })
  await expect(tiles).toHaveCount(3, { timeout: 60_000 })
  const shown = async () => (await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? ''))).map((label) => label.split(',')[0])
  const newest = await shown()

  await page.getByRole('button', { name: 'Album actions' }).click()
  await page.getByTestId('album-order').click()
  await page.getByRole('menuitemradio', { name: 'Oldest first' }).click()
  await expect.poll(shown, { timeout: 60_000 }).toEqual([...newest].reverse())

  // The cover: not the newest photo, which would be the cover anyway.
  const chosen = newest[2]
  await page.getByRole('checkbox', { name: `Select ${chosen}` }).click()
  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByTestId('album-set-cover').click()
  await expect(page.getByText('Cover set')).toBeVisible({ timeout: 60_000 })

  await page.reload()
  await expect(tiles).toHaveCount(3, { timeout: 120_000 })
  await expect.poll(shown, { timeout: 60_000 }).toEqual([...newest].reverse())
  await page.goto(appUrl('photos', '/albums'))
  await expect(page.getByTestId('album-card')).toHaveAttribute('data-cover', chosen, { timeout: 60_000 })

  // The album list's sort is the account's, kept in its library record.
  await page.getByRole('button', { name: 'New album' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('Alps')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  const cards = page.getByTestId('album-card')
  await expect(cards).toHaveCount(2, { timeout: 60_000 })
  await expect(cards.first()).toContainText('Alps')
  await page.getByTestId('albums-sort').click()
  await page.getByRole('menuitemradio', { name: 'Oldest album first' }).click()
  await expect(cards.first()).toContainText('Coast', { timeout: 60_000 })
  await page.reload()
  await expect(cards).toHaveCount(2, { timeout: 120_000 })
  await expect(cards.first()).toContainText('Coast', { timeout: 60_000 })

  // Proton's album filters: both are yours, neither is shared yet.
  await expect(page.getByTestId('albums-filter-mine')).toContainText('2')
  await page.getByTestId('albums-filter-shared').click()
  await expect(cards).toHaveCount(0)
  await expect(page.getByText("You don't share any of your albums yet.")).toBeVisible()
  await page.getByTestId('albums-filter-mine').click()
  await expect(cards).toHaveCount(2)
  await context.close()
})

// Save a photo shared with you into your own library (Proton's "Save to my
// photos"): a new photo of yours, beside the one in the album.
test('a photo in an album shared with you is saved into your own library', async ({ browser }) => {
  test.slow()
  const bobAccount = newAccount('psaveb', PASSWORD)
  const bobContext = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(bobContext, bobAccount)
  const aliceContext = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(aliceContext, newAccount('psavea', PASSWORD))

  const alice = await aliceContext.newPage()
  await alice.goto(appUrl('photos', '/albums'))
  await alice.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await alice.getByRole('dialog').getByRole('textbox').fill('Picnic')
  await alice.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await alice.getByRole('link', { name: /Picnic/ }).first().click({ timeout: 60_000 })
  await expect(alice.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })
  const [chooser] = await Promise.all([alice.waitForEvent('filechooser'), alice.getByTestId('album-upload').click()])
  await chooser.setFiles([{ name: 'picnic.png', mimeType: 'image/png', buffer: PNG }])
  await expect(alice.getByText('1 photo added to Picnic.')).toBeVisible({ timeout: 120_000 })
  await alice.getByRole('button', { name: 'Album actions' }).click()
  await alice.getByRole('menuitem', { name: 'Share album' }).click()
  const dialog = alice.getByRole('dialog')
  await dialog.getByLabel('Kutup address').fill(bobAccount.address)
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(alice.getByText(`Shared with ${bobAccount.username}`, { exact: false }).first()).toBeVisible({ timeout: 60_000 })

  const bob = await bobContext.newPage()
  await bob.goto(appUrl('photos', '/albums'))
  await acceptShare(bob, 'Picnic')
  await bob.getByRole('link', { name: /Picnic/ }).first().click({ timeout: 120_000 })
  await bob.getByRole('checkbox', { name: 'Select picnic.png' }).click({ timeout: 60_000 })
  await bob.getByRole('button', { name: 'More actions', exact: true }).click()
  await bob.getByTestId('selection-save-to-library').click()
  await expect(bob.getByText('Saved in your library.')).toBeVisible({ timeout: 120_000 })
  // Bob's own now: in his timeline, which lists only his photos.
  await bob.goto(appUrl('photos'))
  await expect(bob.getByRole('button', { name: /^picnic\.png,/ })).toBeVisible({ timeout: 60_000 })
  await aliceContext.close()
  await bobContext.close()
})

// The right-click menu (Ente's): the selection's actions for one photo.
test('a right click on a photo offers its actions', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('pctx', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles([{ name: 'menu.png', mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })
  const tile = page.getByRole('button', { name: /^menu\.png,/ })
  await tile.click({ button: 'right', timeout: 60_000 })
  const menu = page.getByTestId('photo-context-menu')
  await expect(menu.getByRole('menuitem', { name: 'Download' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Favourite' }).click()
  await expect(page.getByText('Added to favourites')).toBeVisible({ timeout: 60_000 })
  await context.close()
})

// Album links, downloads off (docs/plans/photos-link-downloads.md, Ente's):
// the link's page shows the photos and offers no download until its owner
// turns downloads back on.
test("an album link's page offers downloads only while its owner allows them", async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await registerAccount(context, newAccount('plinkdl', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos', '/albums'))
  await page.getByRole('button', { name: 'New album' }).click({ timeout: 120_000 })
  await page.getByRole('dialog').getByRole('textbox').fill('Seaside')
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
  await page.getByRole('link', { name: /Seaside/ }).first().click({ timeout: 60_000 })
  await expect(page.getByTestId('album-upload')).toBeEnabled({ timeout: 60_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('album-upload').click()])
  await chooser.setFiles([{ name: 'seaside.png', mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByText('1 photo added to Seaside.')).toBeVisible({ timeout: 120_000 })

  await page.getByRole('button', { name: 'Album actions' }).click()
  await page.getByRole('menuitem', { name: 'Share album' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(dialog.getByTestId('link-settings-open')).toBeVisible({ timeout: 60_000 })
  const url = await page.evaluate(() => navigator.clipboard.readText())
  expect(url).toMatch(/#v1\./)

  const setDownloads = async (on: boolean) => {
    await dialog.getByTestId('link-settings-open').first().click()
    const form = page.getByTestId('link-settings')
    const toggle = form.getByTestId('link-downloads-toggle')
    await expect(toggle).toBeVisible()
    if (((await toggle.getAttribute('data-state')) === 'checked') !== on) await toggle.click()
    await form.getByTestId('link-settings-save').click()
    await expect(form).toBeHidden({ timeout: 60_000 })
  }
  const viewer = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  const visit = async () => {
    const pub = await viewer.newPage()
    await pub.goto(url)
    await pub.getByRole('button', { name: /^seaside\.png,/ }).click({ timeout: 120_000 })
    await expect(pub.getByRole('dialog', { name: 'seaside.png' })).toBeVisible()
    return pub
  }

  // On by default; off hides the button, and the photo still shows.
  let pub = await visit()
  await expect(pub.getByTestId('public-download')).toBeVisible()
  await pub.close()
  await setDownloads(false)
  pub = await visit()
  await expect(pub.getByTestId('public-download')).toHaveCount(0)
  await pub.close()
  await setDownloads(true)
  pub = await visit()
  await expect(pub.getByTestId('public-download')).toBeVisible()
  await viewer.close()
  await context.close()
})

// Duplicates already in the library (Ente's): the same content under two
// names is one group; one copy stays, the other goes to the trash.
test('duplicates are found and one copy kept', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('pdups', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(['first.png', 'again.png'].map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  await page.goto(appUrl('photos', '/settings'))
  await page.getByTestId('settings-duplicates').click({ timeout: 60_000 })
  await expect(page.getByTestId('duplicates-group')).toHaveCount(1, { timeout: 60_000 })
  await expect(page.getByTestId('duplicates-group')).toContainText('first.png')
  await page.getByTestId('duplicates-remove').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Move to trash' }).click()
  await expect(page.getByText('1 copy moved to the trash.')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('duplicates-group')).toHaveCount(0, { timeout: 60_000 })
  await context.close()
})

// Large files (Ente's): your photos biggest first; the chosen ones go to
// the trash.
test('large files are listed biggest first and moved to the trash', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('plarge', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  // The same picture, one with 200 kB after its end (decoders stop at IEND).
  const big = Buffer.concat([PNG, Buffer.alloc(200_000)])
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles([
    { name: 'small.png', mimeType: 'image/png', buffer: PNG },
    { name: 'big.png', mimeType: 'image/png', buffer: big },
  ])
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  await page.goto(appUrl('photos', '/settings'))
  await page.getByTestId('settings-large-files').click({ timeout: 60_000 })
  const items = page.getByTestId('large-files-item')
  await expect(items).toHaveCount(2, { timeout: 60_000 })
  await expect(items.first()).toHaveAttribute('data-name', 'big.png')
  await page.getByRole('checkbox', { name: 'Choose big.png' }).click()
  await page.getByTestId('large-files-remove').click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Move to trash' }).click()
  await expect(page.getByText(/^1 file moved to the trash/)).toBeVisible({ timeout: 60_000 })
  await expect(items).toHaveCount(1, { timeout: 60_000 })
  await expect(items.first()).toHaveAttribute('data-name', 'small.png')

  // Ente's "Empty trash": every photo in Photos' trash deleted forever.
  await page.goto(appUrl('photos', '/trash'))
  // Each item says when the trash's sweep takes it (Ente's): the site's
  // retention, 30 days by default, just started.
  await expect(page.getByRole('checkbox', { name: /^Select big\.png,.*deleted forever in 30 days$/ })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('trash-days-left')).toHaveText('30 days')
  await expect(page.getByText('They are deleted forever 30 days after they were moved here.')).toBeVisible()
  await page.getByTestId('trash-empty').click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Empty the trash?')
  await confirm.getByRole('button', { name: 'Empty trash' }).click()
  await expect(page.getByText('No photos in the trash')).toBeVisible({ timeout: 60_000 })
  await page.reload()
  await expect(page.getByText('No photos in the trash')).toBeVisible({ timeout: 60_000 })
  await context.close()
})

// The image editor (Ente's): a photo turned and saved as a copy, which
// lands in the library next to the untouched original.
test('an edited photo is saved as a copy', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('pedit', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles([{ name: 'beach.png', mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  await page.getByRole('button', { name: /^beach\.png,/ }).click()
  await expect(page.locator('img[data-viewer-image]')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: 'More actions' }).last().click()
  await page.getByTestId('viewer-edit').click()
  const editor = page.getByTestId('image-editor')
  await expect(editor.getByTestId('editor-save')).toBeDisabled()
  await editor.getByRole('tab', { name: 'Turn and mirror' }).click()
  await editor.getByTestId('editor-rotateRight').click()
  await editor.getByTestId('editor-save').click()
  await expect(page.getByText('Copy saved in your library.')).toBeVisible({ timeout: 120_000 })
  await expect(editor).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: /^beach \(edited\)\.png,/ })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('button', { name: /^beach\.png,/ })).toBeVisible()
  await context.close()
})

// Google Takeout (Ente's import): a photo with its .json sidecar takes the
// sidecar's date and description; the sidecar itself is not uploaded.
test('a Takeout sidecar gives its photo the date and caption', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('ptakeout', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const sidecar = JSON.stringify({ title: 'sunset.png', description: 'Kaş at sunset', photoTakenTime: { timestamp: '1561975200' }, geoData: { latitude: 0, longitude: 0 } })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles([
    { name: 'sunset.png', mimeType: 'image/png', buffer: PNG },
    { name: 'sunset.png.json', mimeType: 'application/json', buffer: Buffer.from(sidecar) },
  ])
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })
  // 1 July 2019 and its caption: found by both.
  await page.getByTestId('photos-search').fill('2019 july kaş')
  await expect(page.getByRole('button', { name: /^sunset\.png,/ })).toBeVisible({ timeout: 60_000 })
  // The sidecar was read, not uploaded.
  await page.getByTestId('photos-search').fill('')
  await expect(page.getByRole('button', { name: /\.json,/ })).toHaveCount(0)
  await context.close()
})

// Type filters (Proton's row): a chip for each type the library has; one
// chosen shows only those, kept in the address.
test('the timeline filters by type', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(context, newAccount('ptypes', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('photos'))
  const upload = page.getByRole('button', { name: 'Upload', exact: true }).first()
  await expect(upload).toBeVisible({ timeout: 120_000 })
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), upload.click()])
  await chooser.setFiles(['Screenshot 2026-12-02.png', 'garden.png'].map((name) => ({ name, mimeType: 'image/png', buffer: PNG })))
  await expect(page.getByText('Uploads complete')).toBeVisible({ timeout: 120_000 })

  await expect(page.getByTestId('photos-type-screenshots')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('photos-type-videos')).toHaveCount(0)
  await page.getByTestId('photos-type-screenshots').click()
  await expect.poll(() => new URL(page.url()).searchParams.get('type')).toBe('screenshots')
  await expect(page.getByRole('button', { name: /^Screenshot 2026-12-02\.png,/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^garden\.png,/ })).toHaveCount(0)
  await page.getByTestId('photos-type-all').click()
  await expect(page.getByRole('button', { name: /^garden\.png,/ })).toBeVisible()
  await context.close()
})
