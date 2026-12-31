import { expect, test, type Page } from '../fixtures/test'
import { appUrl, signInAsAdmin } from '../fixtures/apps'
import { calendarAccount, istanbulContext, openSharing } from '../fixtures/calendar'

// An administrator blocks one calendar link and one booking page by their
// addresses (docs/plans/server-personal-data.md, A11): visitors are told, and
// so is the owner; lifted, they open again.

const PASSWORD = 'Deneme123*CalendarBlockedPassword'

/** Finds the address on the Reports page and blocks it under a legal order. */
async function block(page: Page, address: string, reference: string) {
  await page.getByLabel("The link's address").fill(address)
  await page.getByRole('button', { name: 'Find', exact: true }).click()
  await page.getByTestId('found-link').getByRole('button', { name: 'Block link' }).click({ timeout: 30_000 })
  const dialog = page.getByRole('alertdialog')
  await dialog.getByLabel('Reference (optional)').fill(reference)
  await dialog.getByRole('button', { name: 'Block link' }).click()
  await expect(page.getByTestId('blocked-link').filter({ hasText: reference })).toBeVisible({ timeout: 30_000 })
}

test('an administrator blocks a calendar link and a booking page by address', async ({ browser }) => {
  test.slow()
  const { context, page } = await calendarAccount(browser, 'calblock', PASSWORD, 'Office')
  const sharing = await openSharing(page, 'Office')
  await sharing.getByRole('tab', { name: 'Links' }).click()
  const dialog = page.getByTestId('link-dialog')
  await sharing.getByTestId('link-create').click()
  await dialog.getByTestId('link-kind-busy').check()
  await dialog.getByTestId('link-create-submit').click()
  const link = await dialog.getByTestId('link-url-page').inputValue({ timeout: 60_000 })
  await dialog.getByRole('button', { name: 'Done' }).click()
  await page.keyboard.press('Escape')

  await page.getByTestId('booking-new').click()
  const editor = page.getByTestId('booking-editor')
  await editor.getByTestId('booking-title').fill('Consulting')
  await editor.getByTestId('booking-save').click()
  const booking = await editor.getByTestId('booking-made-link').inputValue({ timeout: 30_000 })
  await editor.getByRole('button', { name: 'Done' }).click()

  const visitorContext = await istanbulContext(browser)
  const visitor = await visitorContext.newPage()
  await visitor.goto(link)
  await expect(visitor.getByTestId('public-calendar')).toBeVisible({ timeout: 60_000 })

  const adminContext = await browser.newContext()
  await signInAsAdmin(adminContext)
  const admin = await adminContext.newPage()
  await admin.goto(appUrl('account', '/admin/reports'))
  await admin.getByRole('tab', { name: 'Block a link' }).click()
  const order = `Order ${Date.now()}`
  await block(admin, link, `${order}-calendar`)
  await block(admin, booking, `${order}-booking`)

  for (const address of [link, booking]) {
    // From another page: between two addresses of one page only the hash may change.
    await visitor.goto('about:blank')
    await visitor.goto(address)
    await expect(visitor.getByText('This link is unavailable for legal reasons')).toBeVisible({ timeout: 60_000 })
  }

  // The owner sees both.
  await page.reload()
  await expect(page.getByTestId('booking-page-row').filter({ hasText: 'Consulting' })).toContainText('Blocked', { timeout: 60_000 })
  const again = await openSharing(page, 'Office')
  await again.getByRole('tab', { name: 'Links' }).click()
  await expect(again.getByText("blocked this calendar's links")).toBeVisible({ timeout: 30_000 })

  for (const which of ['calendar', 'booking']) {
    const card = admin.getByTestId('blocked-link').filter({ hasText: `${order}-${which}` })
    await card.getByRole('button', { name: 'Lift the block' }).click()
    await expect(card).toHaveCount(0, { timeout: 30_000 })
  }
  await visitor.goto('about:blank')
  await visitor.goto(booking)
  await expect(visitor.getByTestId('booking-public')).toBeVisible({ timeout: 60_000 })
  await adminContext.close()
  await visitorContext.close()
  await context.close()
})
