import { expect, test, type BrowserContext } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'

// Your own colour for an event (docs/plans/calendar-event-colours.md): set
// from its popover, kept in your encrypted records, shown on the grid
// instead of the calendar's after a reload, and set back to the calendar's.

const PASSWORD = 'Deneme123*CalendarEventColoursPassword'
const WEEK = '/?view=week&date=2026-10-29'

async function istanbul(context: BrowserContext) {
  await context.addInitScript(() => {
    localStorage.setItem('kutup.calendar.prefs', JSON.stringify({ zone: 'Europe/Istanbul', weekStart: 1, hour12: false }))
  })
}

test('an event gets a colour of your own, kept after a reload, and goes back to the calendar’s', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await istanbul(context)
  await registerAccount(context, newAccount('evcolour', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('calendar', WEEK))
  await expect(page.getByTestId('calendar-list-item').filter({ hasText: 'My calendar' })).toBeVisible({ timeout: 120_000 })

  await page.getByTestId('calendar-slot-2026-10-29-18').click()
  await page.getByTestId('create-popover-title').fill('Standup')
  await page.getByTestId('create-popover-save').click()
  const chip = page.getByTestId('calendar-column-2026-10-29').getByTestId('calendar-event').filter({ hasText: 'Standup' })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  // The calendar's colour first (the first calendar is #8080ff).
  await expect(chip).toHaveCSS('border-left-color', 'rgb(128, 128, 255)')

  // From the popover: the palette's pink, stored in the account's records.
  await chip.click()
  const colour = page.getByTestId('event-popover-colour')
  await expect(colour.getByTestId('event-colour-calendar')).toHaveAttribute('aria-pressed', 'true')
  const stored = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/account/records')
  await colour.getByTestId('event-colour-ec3e7c').click()
  expect((await stored).status()).toBe(200)
  await expect(colour.getByTestId('event-colour-ec3e7c')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(chip).toHaveCSS('border-left-color', 'rgb(236, 62, 124)', { timeout: 30_000 })

  // Read back from the record after a reload.
  await page.reload()
  await expect(chip).toHaveCSS('border-left-color', 'rgb(236, 62, 124)', { timeout: 120_000 })

  // Back to the calendar's colour.
  await chip.click()
  await page.getByTestId('event-popover-colour').getByTestId('event-colour-calendar').click()
  await page.keyboard.press('Escape')
  await expect(chip).toHaveCSS('border-left-color', 'rgb(128, 128, 255)', { timeout: 30_000 })
  await context.close()
})
