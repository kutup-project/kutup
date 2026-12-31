import { expect, test } from '../fixtures/test'
import { newAccount, registerAccount } from '../fixtures/apps'
import { calendarAccount, istanbulContext } from '../fixtures/calendar'

// Booking pages (docs/plans/calendar-booking-pages.md): the owner makes a
// page with hours on one date; a visitor without an account opens its link,
// sees the free times, and asks for one; the owner's Calendar turns the
// request into an event and invites the visitor; the time is then taken.

const PASSWORD = 'Deneme123*CalendarBookingPagesPassword'

test('a visitor books a time on a booking page and the owner’s Calendar makes the event', async ({ browser }) => {
  test.slow()
  // The visitor's address: a Kutup account here, so the invitation stays on this server.
  const guestContext = await istanbulContext(browser)
  const guest = newAccount('bookguest', PASSWORD)
  await registerAccount(guestContext, guest)
  await guestContext.close()

  const { context, page } = await calendarAccount(browser, 'bookowner', PASSWORD)

  // A page: no weekly hours, one date (tomorrow, 09:00–12:00), half-hour times.
  await page.getByTestId('booking-new').click()
  const editor = page.getByTestId('booking-editor')
  await editor.getByTestId('booking-title').fill('Tanışma')
  for (const day of [1, 2, 3, 4, 5]) await editor.getByTestId(`booking-day-${day}`).getByRole('checkbox').click()
  await editor.getByRole('button', { name: 'Add a date' }).click()
  await expect(editor.getByTestId('booking-preview')).toHaveText(/6 times offered/, { timeout: 30_000 })
  await editor.getByTestId('booking-save').click()
  const link = await editor.getByTestId('booking-made-link').inputValue({ timeout: 30_000 })
  expect(link).toMatch(/\/book\/[0-9a-f-]{36}#[A-Za-z0-9_-]{43}$/)
  await editor.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('booking-page-row').filter({ hasText: 'Tanışma' })).toBeVisible()

  // Every notice the owner's page shows from here on: one stays a few
  // seconds, which a busy page can spend before a look at it gets through.
  await page.evaluate(() => {
    const w = window as unknown as { notices: string[] }
    w.notices = []
    new MutationObserver(() => {
      for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
        const text = toast.textContent ?? ''
        if (!w.notices.includes(text)) w.notices.push(text)
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })

  // The visitor: no account, the link only.
  const visitorContext = await istanbulContext(browser)
  const visitor = await visitorContext.newPage()
  await visitor.goto(link)
  const booking = visitor.getByTestId('booking-public')
  await expect(booking.getByRole('heading', { name: 'Tanışma' })).toBeVisible({ timeout: 120_000 })
  await expect(booking.getByTestId('booking-slot')).toHaveCount(6, { timeout: 60_000 })
  await expect(booking.getByTestId('booking-slot').first()).toHaveText(/^09:00/)
  await booking.getByTestId('booking-slot').first().click()
  await booking.getByLabel('Your name').fill('Ayşe Yılmaz')
  await booking.getByLabel('Your email').fill(guest.address)
  await booking.getByTestId('booking-request').click()
  await expect(booking.getByTestId('booking-requested')).toBeVisible({ timeout: 30_000 })

  // The owner's Calendar completes it when it next looks (on focus here).
  await page.bringToFront()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { notices: string[] }).notices), { timeout: 90_000 })
    .toEqual([expect.stringContaining(`Booking added to your calendar; ${guest.address} is invited.`)])

  // The event now holds the time: the visitor sees five times left.
  await visitor.reload()
  await expect(booking.getByTestId('booking-slot')).toHaveCount(5, { timeout: 60_000 })
  await expect(booking.getByTestId('booking-slot').first()).toHaveText(/^09:30/)

  // A wrong secret opens nothing (a new load: a fragment change alone doesn't reload).
  await visitor.goto('about:blank')
  await visitor.goto(link.replace(/#.*$/, '#AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))
  await expect(visitor.getByText("This booking page isn't available")).toBeVisible({ timeout: 60_000 })

  await visitorContext.close()
  await context.close()
})
