import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { createFolder, createNote, item, itemAction, noteLive, openItem, typeAtEnd } from '../fixtures/drive'

// A ZIP has everything below its folder, and a note leaves with the pictures
// kept in it: from the owner's Drive, and from a public link, alone or in a ZIP.

const PASSWORD = 'Deneme123*ZipWithEverythingPassword'
// One transparent pixel.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/** The bytes of what a click saves. ZIPs are stored, not compressed: names and contents are in them as they are. */
async function saved(page: Page, click: () => Promise<void>): Promise<{ name: string; body: Buffer }> {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), click()])
  return { name: download.suggestedFilename(), body: Buffer.concat((await (await download.createReadStream()).toArray()) as Buffer[]) }
}

function hasNoteWithPicture(body: Buffer, dir: string, note: string) {
  expect(body.includes(Buffer.from(`${dir}${note}`))).toBe(true)
  expect(body.includes(Buffer.from('Ferry at nine'))).toBe(true)
  // Its picture beside it, and the note's link pointing there.
  expect(body.toString('latin1')).toMatch(new RegExp(`${dir}assets/[0-9a-f]{16}\\.png`))
  expect(body.toString('latin1')).toMatch(/!\[map\]\(assets\/[0-9a-f]{16}\.png\)/)
  expect(body.includes(Buffer.from('kutup:asset/'))).toBe(false)
  expect(body.includes(Buffer.from(PNG, 'base64'))).toBe(true)
}

async function pastePicture(content: Locator) {
  await content.evaluate((el, base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'map.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, PNG)
}

test('a folder is saved with the folders below it and the pictures in its notes', async ({ browser }) => {
  test.slow()
  const owner = await browser.newContext()
  const visitor = await browser.newContext()
  // Saved through the browser's own download, not the save picker.
  for (const context of [owner, visitor])
    await context.addInitScript(() => {
      delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
    })
  await registerAccount(owner, newAccount('zipall', PASSWORD))
  const drive = await openDrive(owner)
  await createFolder(drive, 'Trip')
  await openItem(drive, 'Trip')
  await createFolder(drive, 'Days')
  await openItem(drive, 'Days')
  const note = await createNote(drive)
  await noteLive(drive)
  await typeAtEnd(drive, 'Ferry at nine ')
  const stored = drive.waitForResponse((r) => r.ok() && /\/assets\/img-[0-9a-f]+$/.test(new URL(r.url()).pathname) && r.request().method() !== 'GET')
  await pastePicture(drive.locator('.cm-content'))
  await stored
  const kept = drive.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/v1\/drive\/files\/[^/]+\/versions$/.test(new URL(r.url()).pathname))
  await drive.keyboard.press('Control+s')
  expect((await kept).ok()).toBe(true)

  // The folder above, from its owner's Drive.
  await drive.goto(appUrl('drive', '/'))
  const own = await saved(drive, () => itemAction(drive, 'Trip', 'Download as ZIP'))
  expect(own.name).toBe('Trip.zip')
  hasNoteWithPicture(own.body, 'Days/', note)

  await itemAction(drive, 'Trip', 'Get public link')
  const field = drive.getByRole('dialog').getByRole('textbox')
  await expect(field).toHaveValue(/#v1\./, { timeout: 30_000 })
  const page = await visitor.newPage()
  await page.goto(await field.inputValue())
  await expect(item(page, 'Days')).toBeVisible({ timeout: 60_000 })
  hasNoteWithPicture((await saved(page, () => page.getByTestId('public-download').click())).body, 'Days/', note)

  // The note by itself: a ZIP of it and its picture.
  await openItem(page, 'Days')
  const alone = await saved(page, () => itemAction(page, note, 'Download'))
  expect(alone.name).toBe(note.replace(/\.md$/, '.zip'))
  hasNoteWithPicture(alone.body, '', note)

  await visitor.close()
  await owner.close()
})
