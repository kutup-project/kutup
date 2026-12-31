import { expect, test } from '../fixtures/test'
import { newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { acceptShare, createFolder, item, itemAction, openItem, openSection, renameItem } from '../fixtures/drive'

// An open folder follows what others do in it, without a reload
// (docs/plans/drive-live-updates.md): it asks again every 30 seconds, and an
// unchanged list is answered without a body.

const PASSWORD = 'Deneme123*LiveUpdatesPassword'

test('what someone else adds, renames and deletes shows in an open folder', async ({ browser }) => {
  test.slow()
  const alice = newAccount('livealice', PASSWORD)
  const bob = newAccount('livebob', PASSWORD)
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  await Promise.all([registerAccount(contextA, alice), registerAccount(contextB, bob)])

  const a = await openDrive(contextA)
  await createFolder(a, 'Team')
  await itemAction(a, 'Team', 'Share')
  const dialog = a.getByRole('dialog')
  await dialog.getByLabel('Kutup address').fill(bob.address)
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog).toHaveCount(0, { timeout: 30_000 })
  await openItem(a, 'Team')
  // An upload goes to the folder open now: not before it is this one.
  await expect(a.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Team', { timeout: 30_000 })
  const upload = (name: string) =>
    a.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })
  await upload('first.txt')
  await expect(item(a, 'first.txt')).toBeVisible({ timeout: 60_000 })

  const b = await openDrive(contextB)
  await openSection(b, 'Shared with me')
  await acceptShare(b, 'Team')
  await openItem(b, 'Team')
  await expect(item(b, 'first.txt')).toBeVisible({ timeout: 60_000 })

  // From here Bob only watches: nothing on his page is touched or loaded anew.
  let loads = 0
  b.on('framenavigated', () => (loads += 1))
  const unchanged = b.waitForResponse((r) => /\/drive\/collections\/[^/]+\/files$/.test(new URL(r.url()).pathname) && r.status() === 304, { timeout: 75_000 })
  await unchanged

  await upload('second.txt')
  await createFolder(a, 'Below')
  await expect(item(b, 'second.txt')).toBeVisible({ timeout: 75_000 })
  await expect(item(b, 'Below')).toBeVisible({ timeout: 75_000 })

  await renameItem(a, 'second.txt', 'renamed.txt')
  await itemAction(a, 'first.txt', 'Move to trash')
  await expect(item(b, 'renamed.txt')).toBeVisible({ timeout: 75_000 })
  await expect(item(b, 'second.txt')).toHaveCount(0)
  await expect(item(b, 'first.txt')).toHaveCount(0, { timeout: 75_000 })
  expect(loads).toBe(0)

  // Offline for a while: the list stays, and catches up afterwards.
  const failed = b.waitForEvent('requestfailed', { predicate: (r) => /\/drive\/collections/.test(r.url()), timeout: 75_000 })
  await b.route('**/api/v1/drive/collections**', (route) => route.abort())
  await failed
  await b.waitForTimeout(5_000)
  await expect(item(b, 'renamed.txt')).toBeVisible()
  await upload('third.txt')
  await b.unroute('**/api/v1/drive/collections**')
  await expect(item(b, 'third.txt')).toBeVisible({ timeout: 90_000 })

  await contextA.close()
  await contextB.close()
})
