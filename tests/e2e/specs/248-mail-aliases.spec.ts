import { expect, test, type BrowserContext, type Page } from '../fixtures/test'
import { appUrl, newAccount, registerAccount, signInAsAdmin } from '../fixtures/apps'

// Mail aliases (docs/plans/mail-aliases.md), on a server with
// MAIL_ALIAS_DOMAIN: Ada makes one in Settings and hands it to Bob. His
// mail reaches her inbox marked with it; her answer goes from it, and
// nothing Bob gets names her. The composer asks before she gives herself
// away. Turned off it takes no mail; the trash gives it back or ends it.

const PASSWORD = 'Deneme123*MailAliasesPassword'

async function openMail(context: BrowserContext): Promise<Page> {
  const page = await context.newPage()
  await page.goto(appUrl('mail'))
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible({ timeout: 120_000 })
  return page
}

async function compose(page: Page, to: string, subject: string, body: string) {
  await page.getByRole('button', { name: 'New message' }).first().click()
  const composer = page.getByRole('dialog', { name: 'New message' })
  await composer.getByRole('combobox', { name: 'To' }).fill(to)
  await composer.getByRole('combobox', { name: 'To' }).press('Enter')
  await composer.getByRole('textbox', { name: 'Subject' }).fill(subject)
  await page.getByRole('textbox', { name: 'Message' }).fill(body)
}

const sendButton = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })

async function sent(page: Page) {
  // A question over the composer hides its buttons: that is not sent.
  await expect(page.getByTestId('compose-send-check')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Send(ing…)?$/ })).toHaveCount(0, { timeout: 60_000 })
}

/** The open message's text (it has a frame of its own). */
const messageText = (page: Page, text: string) => page.frameLocator('iframe[title="Message"]').last().getByText(text).first()

/** Opens the inbox message with this subject. */
async function read(page: Page, subject: string) {
  await page.goto(appUrl('mail', '/inbox'))
  const row = page.getByText(subject, { exact: true }).first()
  await expect(async () => {
    if (!(await row.isVisible())) await page.reload()
    await expect(row).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 90_000 })
  await row.click()
}

test('an alias takes mail, answers without naming its owner, and stops', async ({ browser }) => {
  test.slow()
  const ada = newAccount('aliasada', PASSWORD)
  const bob = newAccount('aliasbob', PASSWORD)
  const adaContext = await browser.newContext()
  const bobContext = await browser.newContext()
  await Promise.all([registerAccount(adaContext, ada), registerAccount(bobContext, bob)])
  const [adaMail, bobMail] = await Promise.all([openMail(adaContext), openMail(bobContext)])

  // Made in Settings, with what it is for.
  await adaMail.goto(appUrl('mail', '/settings/aliases'))
  await adaMail.getByTestId('alias-make').click()
  const making = adaMail.getByRole('dialog', { name: 'Make an alias' })
  await making.getByLabel('Beginning').fill('shop')
  await making.getByLabel('Site').fill('shop.example')
  await making.getByLabel('Note').fill('Loyalty card')
  const address = (await making.getByTestId('alias-preview').textContent())!.trim()
  expect(address).toMatch(/^shop\..+@.+$/)
  await making.getByRole('button', { name: 'Make alias' }).click()
  await expect(making).toHaveCount(0, { timeout: 60_000 })
  const row = adaMail.locator(`[data-testid="alias-row"][data-address="${address}"]`)
  await expect(row).toContainText('shop.example')

  // The details are the account's record: they open again after a reload.
  await adaMail.reload()
  await expect(row).toContainText('Loyalty card', { timeout: 60_000 })

  // Bob writes to it; Ada sees which alias it came through.
  await compose(bobMail, address, 'Your order', 'It is on its way.')
  await sendButton(bobMail).click()
  await sent(bobMail)
  await read(adaMail, 'Your order')
  await expect(adaMail.getByTestId('read-via-alias')).toContainText(address, { timeout: 60_000 })
  await expect(messageText(adaMail, 'It is on its way.')).toBeVisible()

  // Her answer starts from the alias, and naming herself is asked about.
  await adaMail.getByRole('button', { name: 'Reply', exact: true }).last().click()
  await expect(adaMail.getByRole('combobox', { name: 'From' })).toContainText(address)
  const body = adaMail.getByRole('textbox', { name: 'Message' })
  await body.fill(`Write to ${ada.address}.`)
  await sendButton(adaMail).click()
  await expect(adaMail.getByTestId('compose-send-check')).toContainText(ada.address)
  await adaMail.getByTestId('compose-send-check').getByRole('button', { name: 'Cancel' }).click()
  await body.fill('Thank you.')
  await sendButton(adaMail).click()
  await sent(adaMail)

  // Bob gets it from the alias; its source names Ada nowhere.
  await read(bobMail, 'Re: Your order')
  await expect(messageText(bobMail, 'Thank you.')).toBeVisible({ timeout: 60_000 })
  await expect(bobMail.locator('body')).toContainText(address)
  await bobMail.getByRole('button', { name: 'More actions' }).last().click()
  await bobMail.getByRole('menuitem', { name: 'View headers' }).click()
  const headers = (await bobMail.getByRole('dialog').locator('pre').textContent())!
  expect(headers).toContain(address)
  expect(headers).toMatch(new RegExp(`Message-ID: <[^>]+@${address.split('@')[1].replace(/\./g, '\\.')}>`, 'i'))
  expect(headers.toLowerCase()).not.toContain(ada.username.toLowerCase())
  await bobMail.keyboard.press('Escape')
  await expect(bobMail.locator('body')).not.toContainText(ada.username)

  // Off: it takes nothing, and answering its mail from Ada's address asks.
  await adaMail.goto(appUrl('mail', '/settings/aliases'))
  await expect(row).toContainText('1 received, 1 sent, 0 blocked', { timeout: 60_000 })
  await row.getByRole('button', { name: 'Turn off' }).click()
  await expect(row.getByText('Off', { exact: true })).toBeVisible()
  await read(adaMail, 'Your order')
  await adaMail.getByRole('button', { name: 'Reply', exact: true }).last().click()
  await sendButton(adaMail).click()
  await expect(adaMail.getByTestId('compose-send-check')).toContainText('Not from the alias')
  await adaMail.getByTestId('compose-send-check').getByRole('button', { name: 'Cancel' }).click()
  // Kept as a draft from her address, it asks when opened again too.
  await adaMail.getByRole('textbox', { name: 'Message' }).fill('Kept for later.')
  await expect(adaMail.getByText('Saved', { exact: true })).toBeVisible({ timeout: 60_000 })
  await adaMail.getByRole('button', { name: 'Close and keep the draft' }).click()
  await adaMail.goto(appUrl('mail', '/drafts'))
  await adaMail.getByText('Re: Your order', { exact: true }).first().click()
  await adaMail.getByRole('button', { name: 'Edit draft' }).click()
  await sendButton(adaMail).click()
  await expect(adaMail.getByTestId('compose-send-check')).toContainText('Not from the alias')
  await adaMail.getByTestId('compose-send-check').getByRole('button', { name: 'Cancel' }).click()

  // The trash gives it back; from there it can end for good.
  await adaMail.goto(appUrl('mail', '/settings/aliases'))
  const trash = async () => {
    await row.getByRole('button', { name: `More for ${address}` }).click()
    await adaMail.getByRole('menuitem', { name: 'Move to trash' }).click()
    await expect(row).toHaveCount(0)
    await adaMail.getByRole('tab', { name: 'Trash' }).click()
  }
  await trash()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(row).toHaveCount(0)
  await adaMail.getByRole('tab', { name: 'Aliases' }).click()
  await trash()
  await row.getByRole('button', { name: 'Delete forever' }).click()
  await adaMail.getByRole('alertdialog').getByRole('button', { name: 'Delete forever' }).click()
  await expect(row).toHaveCount(0)

  // The mail it received still opens.
  await read(adaMail, 'Your order')
  // Her draft, the newest, is the open one: unfold Bob's.
  await adaMail.getByRole('button', { name: bob.username }).filter({ hasNotText: 'More about' }).first().click()
  await expect(adaMail.frameLocator('iframe[title="Message"]').first().getByText('It is on its way.').first()).toBeVisible({ timeout: 60_000 })
})

test('an administrator finds whose a reported alias is, and stops it', async ({ browser }) => {
  test.slow()
  const ada = newAccount('aliasrep', PASSWORD)
  const adaContext = await browser.newContext()
  await registerAccount(adaContext, ada)
  const mail = await openMail(adaContext)
  await mail.goto(appUrl('mail', '/settings/aliases'))
  await mail.getByTestId('alias-make').click()
  const making = mail.getByRole('dialog', { name: 'Make an alias' })
  await expect(making.getByRole('combobox')).toHaveText(/@/, { timeout: 60_000 })
  // Random reads new options; the address shown stays the one that is made.
  const again = mail.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/mail/aliases/options'))
  await making.getByRole('button', { name: 'Random' }).click()
  const address = (await making.getByTestId('alias-preview').textContent())!.trim()
  await (await again).finished()
  await making.getByLabel('Note').fill('Only Ada reads this')
  await expect(making.getByTestId('alias-preview')).toHaveText(address)
  await making.getByRole('button', { name: 'Make alias' }).click()
  await expect(making).toHaveCount(0, { timeout: 60_000 })

  const adminContext = await browser.newContext()
  await signInAsAdmin(adminContext)
  const admin = await adminContext.newPage()
  await admin.goto(appUrl('account', '/admin/mail'))
  const trace = admin.getByTestId('alias-trace')
  const lookUp = async (what: string) => {
    await trace.getByLabel('Alias address').fill(what)
    await trace.getByRole('button', { name: 'Look up' }).click()
  }
  await lookUp(`never.${address}`)
  await expect(trace.getByText('No account here has that alias.')).toBeVisible({ timeout: 60_000 })
  await lookUp(address)
  await expect(trace.getByRole('link', { name: `belongs to ${ada.username}` })).toBeVisible()
  await expect(trace).not.toContainText('Only Ada reads this')
  await trace.getByRole('button', { name: 'Stop this alias' }).click()
  await expect(trace.getByText('Stopped', { exact: true })).toBeVisible()

  // Ada sees it, and can't turn it on.
  await mail.reload()
  const row = mail.locator(`[data-testid="alias-row"][data-address="${address}"]`)
  await expect(row.getByText('Stopped by an administrator')).toBeVisible({ timeout: 60_000 })
  await expect(row.getByRole('button', { name: 'Turn on' })).toHaveCount(0)

  // From her page: all of them, and new ones refused.
  await trace.getByRole('link', { name: `belongs to ${ada.username}` }).click()
  const card = admin.getByTestId('account-aliases')
  await card.getByRole('button', { name: 'Stop all aliases' }).click()
  await expect(card.getByRole('button', { name: 'Let them go on' })).toBeVisible({ timeout: 60_000 })
  await mail.getByTestId('alias-make').click()
  await making.getByLabel('Beginning').fill('again')
  await making.getByRole('button', { name: 'Make alias' }).click()
  await expect(making.getByText('An administrator stopped this.')).toBeVisible({ timeout: 60_000 })
})
