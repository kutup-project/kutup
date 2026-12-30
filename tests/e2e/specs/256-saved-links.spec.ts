import { expect, test } from '../fixtures/test'
import { appOrigin, appUrl, newAccount, openDrive, registerAccount, submitThroughRateLimit } from '../fixtures/apps'
import { createFolder, item, itemAction, openItem } from '../fixtures/drive'

// A public link saved to one's own Drive (docs/plans/drive-saved-links.md):
// asked first, signing in on the way, one row per link, opened, renamed and
// removed; the server never gets the link's token or name in it.

const PASSWORD = 'Deneme123*SavedLinksPassword'

test('a link is saved after signing in, opened, renamed and removed', async ({ browser }) => {
  test.slow()
  const alice = newAccount('savalice', PASSWORD)
  const bob = newAccount('savbob', PASSWORD)
  const [owner, setup] = await Promise.all([browser.newContext(), browser.newContext()])
  await Promise.all([registerAccount(owner, alice), registerAccount(setup, bob)])
  await setup.close()
  const drive = await openDrive(owner)
  await createFolder(drive, 'Trip')
  await openItem(drive, 'Trip')
  await createFolder(drive, 'Days')
  await drive.goto(appUrl('drive', '/'))
  await itemAction(drive, 'Trip', 'Get public link')
  const field = drive.getByRole('dialog').getByRole('textbox')
  await expect(field).toHaveValue(/#v1\./, { timeout: 30_000 })
  const link = await field.inputValue()
  const token = new URL(link).pathname.split('/').pop()!

  // Bob, not signed in here: the link, Save, the sign-in, then the question.
  const visitor = await browser.newContext()
  const page = await visitor.newPage()
  const sent: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records') sent.push(r.postData() ?? '')
  })
  await page.goto(link)
  await expect(item(page, 'Days')).toBeVisible({ timeout: 60_000 })
  await page.getByTestId('public-save').click()
  await expect(page).toHaveURL(new RegExp(`^${appOrigin('account')}/`), { timeout: 60_000 })
  await page.getByLabel('Username', { exact: true }).fill(bob.username)
  await page.getByLabel('Password', { exact: true }).fill(bob.password)
  const dialog = page.getByRole('dialog', { name: 'Save this link to your Drive?' })
  await submitThroughRateLimit(page, 'Sign in', dialog)
  await expect(dialog).toContainText(alice.address)
  // Nothing is kept until he says so.
  expect(sent).toEqual([])
  await expect(dialog.getByRole('textbox')).toHaveValue(`Files from ${alice.address}`)
  await dialog.getByRole('textbox').fill('Trip photos')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  const rows = page.getByTestId('saved-link')
  await expect(rows).toHaveCount(1, { timeout: 30_000 })
  await expect(rows).toContainText('Trip photos')
  await expect(rows).toContainText(`Public link from ${alice.address}`)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('savedLinks')
  expect(sent[0]).not.toContain(token)
  expect(sent[0]).not.toContain('Trip')

  // Read back from the server's copy after a reload, asked no more, and it opens.
  await page.reload()
  await expect(rows).toHaveCount(1, { timeout: 60_000 })
  await expect(dialog).toHaveCount(0)
  await rows.getByRole('button', { name: 'Trip photos', exact: true }).click()
  await expect(item(page, 'Days')).toBeVisible({ timeout: 60_000 })
  expect(page.url()).toBe(link)

  // Saved again: the same row, under the new name.
  await page.getByTestId('public-save').click()
  await dialog.getByRole('textbox').fill('Trip again', { timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(rows).toContainText('Trip again', { timeout: 30_000 })
  await expect(rows).toHaveCount(1)

  await page.getByRole('button', { name: 'Actions for Trip again' }).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('Holiday')
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
  await expect(rows).toContainText('Holiday', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Actions for Holiday' }).click()
  await page.getByRole('menuitem', { name: 'Remove from my Drive' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove from my Drive' }).click()
  await expect(rows).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByText('Nothing shared with you yet')).toBeVisible()

  await visitor.close()
  await owner.close()
})
