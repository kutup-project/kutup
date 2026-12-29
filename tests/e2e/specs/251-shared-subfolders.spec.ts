import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { acceptShare, backFromEditor, createFolder, createNote, item, itemAction, noteLive, openItem, openSection } from '../fixtures/drive'

// Sharing a folder with someone here shares the folders below it
// (docs/plans/drive-shared-subfolders.md): they open them, add to them and
// find them on the path; a move into it asks first; the owner turns it off
// and the folders below get new keys.

const PASSWORD = 'Deneme123*SharedSubfoldersPassword'

test('a shared folder opens with the folders below it until its owner turns that off', async ({ browser }) => {
  test.slow()
  const alice = newAccount('treealice', PASSWORD)
  const bob = newAccount('treebob', PASSWORD)
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  await Promise.all([registerAccount(contextA, alice), registerAccount(contextB, bob)])

  const a = await openDrive(contextA)
  await createFolder(a, 'Diary')
  await createFolder(a, 'Trip')
  await openItem(a, 'Trip')
  await createFolder(a, 'Days')
  await openItem(a, 'Days')
  const note = await createNote(a)
  await noteLive(a)
  await a.goto(appUrl('drive', '/'))
  await itemAction(a, 'Trip', 'Share')
  const dialog = a.getByRole('dialog')
  await dialog.getByLabel('Kutup address').fill(bob.address)
  await dialog.getByLabel('Can add and edit files').check()
  await dialog.getByLabel('Can delete files they added').check()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })

  // Bob: one entry in Shared with me, the rest inside it.
  const b = await openDrive(contextB)
  await openSection(b, 'Shared with me')
  await acceptShare(b, 'Trip')
  await expect(item(b, 'Trip')).toBeVisible({ timeout: 60_000 })
  await expect(item(b, 'Days')).toHaveCount(0)
  await openItem(b, 'Trip')
  await openItem(b, 'Days')
  const path = b.getByRole('navigation', { name: 'Breadcrumb' })
  await expect(path).toContainText('Trip')
  await expect(path).toContainText('Days')
  await openItem(b, note)
  await noteLive(b)
  await backFromEditor(b)
  // What he adds below, its owner opens.
  const reply = await createNote(b)
  await noteLive(b)
  await backFromEditor(b)
  await expect(item(b, reply)).toBeVisible({ timeout: 60_000 })
  await a.goto(appUrl('drive', '/'))
  await openItem(a, 'Trip')
  await openItem(a, 'Days')
  await expect(item(a, reply)).toBeVisible({ timeout: 60_000 })

  // Who reaches Days, from Days itself.
  await a.goto(appUrl('drive', '/'))
  await openItem(a, 'Trip')
  await itemAction(a, 'Days', 'Share')
  await expect(dialog.getByTestId('access-above')).toContainText('Trip', { timeout: 30_000 })
  await a.keyboard.press('Escape')

  // Moving Diary into Trip lets Bob in: asked first, and No leaves it.
  await a.goto(appUrl('drive', '/'))
  const ask = a.getByRole('alertdialog')
  const moveDiary = async () => {
    await itemAction(a, 'Diary', 'Move to…')
    await dialog.getByRole('button', { name: 'Trip', exact: true }).click()
    await dialog.getByRole('button', { name: 'Move here' }).click()
    await expect(ask.getByTestId('move-audience')).toContainText(bob.address, { timeout: 30_000 })
  }
  await moveDiary()
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(item(a, 'Diary')).toBeVisible()
  await moveDiary()
  await ask.getByRole('button', { name: 'Move here' }).click()
  await expect(item(a, 'Diary')).toHaveCount(0, { timeout: 30_000 })
  await b.goto(appUrl('drive', '/'))
  await openSection(b, 'Shared with me')
  await openItem(b, 'Trip')
  await expect(item(b, 'Diary')).toBeVisible({ timeout: 60_000 })

  // Off: Bob keeps Trip alone, and the two folders below get new keys.
  const rekeyed: string[] = []
  a.on('response', (r) => {
    if (r.ok() && /\/drive\/collections\/[^/]+\/rotate$/.test(new URL(r.url()).pathname)) rekeyed.push(r.url())
  })
  await itemAction(a, 'Trip', 'Share')
  await dialog.getByRole('button', { name: /^What .* can do$/ }).click()
  await a.getByRole('menuitemcheckbox', { name: 'Include subfolders' }).click()
  await expect(dialog.getByText('without subfolders')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => rekeyed.length, { timeout: 60_000 }).toBe(2)
  await b.goto(appUrl('drive', '/'))
  await openSection(b, 'Shared with me')
  await openItem(b, 'Trip')
  await expect(b.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Trip', { timeout: 60_000 })
  await expect(item(b, 'Days')).toHaveCount(0)
  await expect(item(b, 'Diary')).toHaveCount(0)

  // Its owner still opens what is inside.
  await a.goto(appUrl('drive', '/'))
  await openItem(a, 'Trip')
  await openItem(a, 'Days')
  await expect(item(a, note)).toBeVisible({ timeout: 60_000 })

  await contextA.close()
  await contextB.close()
})
