import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { acceptShare, createFolder, item, itemAction, openSection } from '../fixtures/drive'

// What someone here shares is an invitation (docs/plans/drive-invitations.md):
// it waits above Shared with me, opens nothing until accepted, and can be
// declined, or left once accepted.

const PASSWORD = 'Deneme123*ShareInvitationsPassword'

test('a shared folder waits for an answer: declined, accepted, left', async ({ browser }) => {
  test.slow()
  const alice = newAccount('invalice', PASSWORD)
  const bob = newAccount('invbob', PASSWORD)
  const contextA = await browser.newContext()
  const contextB = await browser.newContext()
  await Promise.all([registerAccount(contextA, alice), registerAccount(contextB, bob)])

  const a = await openDrive(contextA)
  await createFolder(a, 'Plans')
  await createFolder(a, 'Junk')
  const dialog = a.getByRole('dialog')
  for (const name of ['Plans', 'Junk']) {
    await itemAction(a, name, 'Share')
    await dialog.getByLabel('Kutup address').fill(bob.address)
    await dialog.getByRole('button', { name: 'Share', exact: true }).click()
    await expect(dialog).toHaveCount(0, { timeout: 30_000 })
  }
  // Alice sees that he has not answered.
  await itemAction(a, 'Plans', 'Share')
  await expect(dialog.getByText('invited, not accepted yet')).toBeVisible({ timeout: 30_000 })
  await a.keyboard.press('Escape')

  // Bob: both wait, named, counted in the sidebar, and neither is in the list.
  const b = await openDrive(contextB)
  await expect(b.getByTestId('invitation-count').first()).toContainText('2', { timeout: 60_000 })
  await b.goto(appUrl('drive', '/shared'))
  const waiting = b.getByTestId('share-invitation')
  await expect(waiting).toHaveCount(2, { timeout: 60_000 })
  await expect(waiting.filter({ hasText: 'Plans' })).toContainText('from ')
  await expect(item(b, 'Plans')).toHaveCount(0)

  // Declined: asked first, then gone, here and after a reload.
  await b.getByRole('button', { name: 'Decline “Junk”' }).click()
  await b.getByRole('alertdialog').getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(waiting).toHaveCount(1, { timeout: 30_000 })
  await acceptShare(b, 'Plans')
  await expect(item(b, 'Plans')).toBeVisible({ timeout: 60_000 })
  await expect(b.getByTestId('invitation-count')).toHaveCount(0)
  await b.reload()
  await expect(item(b, 'Plans')).toBeVisible({ timeout: 60_000 })
  await expect(item(b, 'Junk')).toHaveCount(0)
  await expect(waiting).toHaveCount(0)

  // Alice sees him without the mark now.
  await a.reload()
  await itemAction(a, 'Plans', 'Share')
  await expect(dialog.getByRole('button', { name: /^What .* can do$/ })).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByText('invited, not accepted yet')).toHaveCount(0)
  await a.keyboard.press('Escape')

  // Left: gone from Bob's list, still Alice's.
  await itemAction(b, 'Plans', 'Leave')
  await b.getByRole('alertdialog').getByRole('button', { name: 'Leave', exact: true }).click()
  await expect(item(b, 'Plans')).toHaveCount(0, { timeout: 30_000 })
  await openSection(a, 'My files')
  await expect(item(a, 'Plans')).toBeVisible({ timeout: 30_000 })

  await contextA.close()
  await contextB.close()
})

// Drive's settings offer notices of new shares (slice 2). A real push needs a
// browser vendor's push service, so what one shows is tested against the
// worker (drive-kutup push-sw.test.ts); here, that the setting is reachable
// and follows the browser's permission.
test('Drive offers to say when someone shares something', async ({ browser }) => {
  const context = await browser.newContext()
  await registerAccount(context, newAccount('notified', PASSWORD))
  const page = await openDrive(context, 'primary', '/settings')
  const setting = page.getByTestId('drive-notifications')
  await expect(setting).toBeVisible({ timeout: 60_000 })
  await context.grantPermissions(['notifications'], { origin: new URL(page.url()).origin })
  await page.reload()
  const shares = page.getByRole('checkbox', { name: 'When someone shares something with me' })
  await expect(shares).toBeChecked({ timeout: 60_000 })
  await shares.click()
  await page.reload()
  await expect(shares).not.toBeChecked({ timeout: 60_000 })
  await context.close()
})
