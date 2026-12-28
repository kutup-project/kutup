import { expect, test } from '../fixtures/test'
import { appUrl, hasSecondaryServer, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { backFromEditor, createFolder, createNote, item, itemAction, noteLive, openItem, openSection } from '../fixtures/drive'

// Sharing a folder with someone on another server shares the folders below
// it (docs/plans/drive-shared-subfolders.md, slice 4): they open them, edit
// and add to them live through their own server, until the owner turns the
// subfolders off.

const PASSWORD = 'Deneme123*FederatedSubfoldersPassword'

test('a folder shared across servers opens with the folders below it', async ({ browser }) => {
  test.skip(!hasSecondaryServer(), 'set E2E_SECONDARY_APP_ORIGIN for the isolated federation topology')
  test.slow()
  const alice = newAccount('fedtreealice', PASSWORD)
  const bob = newAccount('fedtreebob', PASSWORD, 'secondary')
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  await Promise.all([registerAccount(contextA, alice), registerAccount(contextB, bob)])

  const a = await openDrive(contextA)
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
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  const link = dialog.getByRole('textbox', { name: 'Invite link' })
  await expect(link).toHaveValue(/capability=/, { timeout: 30_000 })
  const invite = await link.inputValue()

  const b = await openDrive(contextB, 'secondary')
  await openSection(b, 'Shared with me')
  await b.getByRole('button', { name: 'Add from invite link' }).first().click()
  await b.getByRole('dialog').getByLabel('Invite link').fill(invite)
  await b.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click()
  await expect(item(b, 'Trip')).toBeVisible({ timeout: 60_000 })
  await expect(item(b, 'Days')).toHaveCount(0)
  await openItem(b, 'Trip')
  // Their list comes from the other server, beside the page.
  await expect(item(b, 'Days')).toBeVisible({ timeout: 60_000 })
  await openItem(b, 'Days')
  const path = b.getByRole('navigation', { name: 'Breadcrumb' })
  await expect(path).toContainText('Trip')
  await expect(path).toContainText('Days')
  await openItem(b, note)
  await noteLive(b)
  await backFromEditor(b)

  // What he adds below, its owner opens; and his page of the folder opens by itself.
  await b.reload()
  await expect(item(b, note)).toBeVisible({ timeout: 60_000 })
  const [chooser] = await Promise.all([
    b.waitForEvent('filechooser'),
    b
      .getByRole('button', { name: 'New' })
      .first()
      .click()
      .then(() => b.getByRole('menuitem', { name: 'Upload files' }).click()),
  ])
  await chooser.setFiles({ name: 'reply.txt', mimeType: 'text/plain', buffer: Buffer.from('from another server') })
  await expect(item(b, 'reply.txt')).toBeVisible({ timeout: 60_000 })
  await a.goto(appUrl('drive', '/'))
  await openItem(a, 'Trip')
  await openItem(a, 'Days')
  await expect(item(a, 'reply.txt')).toBeVisible({ timeout: 60_000 })

  // Off: Bob keeps Trip alone, and Days gets a new key.
  await a.goto(appUrl('drive', '/'))
  const rekeyed = a.waitForResponse((r) => r.ok() && /\/drive\/collections\/[^/]+\/rotate$/.test(new URL(r.url()).pathname), { timeout: 60_000 })
  await itemAction(a, 'Trip', 'Share')
  await dialog.getByRole('button', { name: /^What .* can do$/ }).click()
  await a.getByRole('menuitemcheckbox', { name: 'Include subfolders' }).click()
  await expect(dialog.getByText('without subfolders')).toBeVisible({ timeout: 30_000 })
  await rekeyed
  await b.goto(appUrl('drive', '/', 'secondary'))
  await openSection(b, 'Shared with me')
  await openItem(b, 'Trip')
  await expect(b.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Trip', { timeout: 60_000 })
  await expect(item(b, 'Days')).toHaveCount(0)

  await contextA.close()
  await contextB.close()
})
