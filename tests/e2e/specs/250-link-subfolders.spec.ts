import { expect, test } from '../fixtures/test'
import { appOrigin, appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { createFolder, createNote, item, itemAction, noteLive, openItem, typeAtEnd } from '../fixtures/drive'

// A folder's link opens the folders below it (docs/plans/drive-shared-subfolders.md):
// each from its parent's key, three deep, a document in one on Office and
// back; the owner turns it off, and the folders below get new keys.

const PASSWORD = 'Deneme123*LinkSubfoldersPassword'

test("a folder's link opens the folders below until its owner turns that off", async ({ browser }) => {
  test.slow()
  const alice = newAccount('linktree', PASSWORD)
  const owner = await browser.newContext()
  await registerAccount(owner, alice)
  const drive = await openDrive(owner)
  await createFolder(drive, 'Trip')
  await openItem(drive, 'Trip')
  await createFolder(drive, 'Days')
  await openItem(drive, 'Days')
  await createFolder(drive, 'Monday')
  await openItem(drive, 'Monday')
  const note = await createNote(drive)
  await noteLive(drive)
  await typeAtEnd(drive, 'Ferry at nine')
  const saved = drive.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/v1\/drive\/files\/[^/]+\/versions$/.test(new URL(r.url()).pathname))
  await drive.keyboard.press('Control+s')
  expect((await saved).ok()).toBe(true)
  await drive.goto(appUrl('drive', '/'))
  await itemAction(drive, 'Trip', 'Get public link')
  const field = drive.getByRole('dialog').getByRole('textbox')
  await expect(field).toHaveValue(/#v1\./, { timeout: 30_000 })
  const link = await field.inputValue()
  await drive.keyboard.press('Escape')

  const visitor = await browser.newContext()
  const page = await visitor.newPage()
  await page.goto(link)
  await openItem(page, 'Days')
  await openItem(page, 'Monday')
  const path = page.getByTestId('public-path')
  await expect(path).toContainText('Shared folder')
  await expect(path.locator('[aria-current="page"]')).toHaveText('Monday')
  await openItem(page, note)
  await expect(page).toHaveURL(new RegExp(`^${appOrigin('office')}/s/[^/]+/[^/?#]+\\?folder=[^#]+#v1\\.`), { timeout: 60_000 })
  await expect(page.locator('.prose')).toBeVisible({ timeout: 60_000 })
  await page.getByRole('link', { name: 'Back to the shared folder' }).click()
  await expect(page).toHaveURL(new RegExp(`^${appOrigin('drive')}/s/[^/?#]+\\?folder=[^#]+#v1\\.`), { timeout: 60_000 })
  await expect(item(page, note)).toBeVisible({ timeout: 60_000 })
  // The way back up, by the path and by the browser.
  await path.getByRole('button', { name: 'Shared folder' }).click()
  await expect(item(page, 'Days')).toBeVisible()
  await expect(path).toHaveCount(0)

  // Everything the link shows as one ZIP: the folders below, and the note as
  // it is now, not as it was made. Without a save picker the browser saves it.
  await page.evaluate(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
  })
  const download = page.getByTestId('public-download')
  await expect(download).toHaveText('Download all')
  const [zip] = await Promise.all([page.waitForEvent('download'), download.click()])
  // Named after the one folder that is all there is.
  expect(zip.suggestedFilename()).toBe('Days.zip')
  // Stored, not compressed: names and text are in it as they are.
  const body = Buffer.concat((await (await zip.createReadStream()).toArray()) as Buffer[])
  expect(body.includes(Buffer.from(`Days/Monday/${note}`))).toBe(true)
  expect(body.includes(Buffer.from('Ferry at nine'))).toBe(true)
  await page.goBack()
  await expect(item(page, note)).toBeVisible({ timeout: 60_000 })

  // Off: the folders below leave the link and get new keys.
  const rekeyed: string[] = []
  drive.on('response', (r) => {
    if (r.ok() && /\/drive\/collections\/[^/]+\/rotate$/.test(new URL(r.url()).pathname)) rekeyed.push(r.url())
  })
  await itemAction(drive, 'Trip', 'Share')
  await drive.getByRole('button', { name: 'Settings for this link' }).click()
  const toggle = drive.getByTestId('link-subfolders-toggle')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await drive.getByTestId('link-settings-save').click()
  await expect(drive.getByTestId('link-settings')).toHaveCount(0, { timeout: 30_000 })
  await expect.poll(() => rekeyed.length, { timeout: 60_000 }).toBe(2)
  await page.reload()
  await expect(page.getByText('This link does not exist')).toBeVisible({ timeout: 60_000 })
  await page.goto(link)
  await expect(page.getByText('No files', { exact: true })).toBeVisible({ timeout: 60_000 })

  // The owner still opens what is inside, under the new keys.
  await drive.goto(appUrl('drive', '/'))
  await openItem(drive, 'Trip')
  await openItem(drive, 'Days')
  await openItem(drive, 'Monday')
  await expect(item(drive, note)).toBeVisible({ timeout: 60_000 })

  await visitor.close()
  await owner.close()
})
