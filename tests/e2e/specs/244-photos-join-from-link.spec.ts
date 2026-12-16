import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'

// Joining an album from its link (docs/plans/photos-join-from-link.md): the
// owner lets people with the link join; a signed-in person asks on the
// link's page; the owner's Photos, open, adds them with an ordinary signed
// share, and the album is then in their own Albums.

const PASSWORD = 'Deneme123*PhotosJoinFromLinkPassword'
// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')

test('a person with the link asks to join, and the owner’s Photos adds them', async ({ browser }) => {
  test.slow()
  const aliceContext = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  // The new link is copied for her: read back from the clipboard.
  await aliceContext.grantPermissions(['clipboard-read', 'clipboard-write'])
  await registerAccount(aliceContext, newAccount('pjoinowner', PASSWORD))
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

  // A link, then its settings: people with the link can join.
  await alice.getByRole('button', { name: 'Album actions' }).click()
  await alice.getByRole('menuitem', { name: 'Share album' }).click()
  const dialog = alice.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(dialog.getByTestId('link-settings-open')).toBeVisible({ timeout: 60_000 })
  const url = await alice.evaluate(() => navigator.clipboard.readText())
  expect(url).toMatch(/#v1\./)
  await dialog.getByTestId('link-settings-open').first().click()
  const form = alice.getByTestId('link-settings')
  const toggle = form.getByTestId('link-joining-toggle')
  await expect(toggle).toHaveAttribute('data-state', 'unchecked')
  await toggle.click()
  await form.getByTestId('link-settings-save').click()
  await expect(form).toBeHidden({ timeout: 60_000 })
  await alice.keyboard.press('Escape')

  // Bob, signed in, opens the link and asks to join.
  const bobContext = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await registerAccount(bobContext, newAccount('pjoiner', PASSWORD))
  const bob = await bobContext.newPage()
  // Photos once, so this origin has his session.
  await bob.goto(appUrl('photos'))
  await expect(bob.getByRole('button', { name: 'Upload', exact: true }).first()).toBeVisible({ timeout: 120_000 })
  await bob.goto(url)
  await expect(bob.getByRole('heading', { name: 'Picnic' })).toBeVisible({ timeout: 120_000 })
  await bob.getByTestId('public-join').click({ timeout: 60_000 })
  await expect(bob.getByTestId('public-join-requested')).toBeVisible({ timeout: 30_000 })

  // Alice's Photos (open) adds him: it reads requests on focus and every minute.
  await alice.bringToFront()
  await alice.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(alice.getByRole('button', { name: 'Album actions' })).toBeVisible()

  // His page says he's a member, and the album is in his own Albums.
  await expect(async () => {
    await bob.reload()
    await expect(bob.getByTestId('public-join-member')).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 120_000 })
  await bob.goto(appUrl('photos', '/albums'))
  await expect(bob.getByTestId('album-card').filter({ hasText: 'Picnic' })).toBeVisible({ timeout: 60_000 })
  await aliceContext.close()
  await bobContext.close()
})
