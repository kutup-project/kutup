import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, registerAccount } from '../fixtures/apps'
import { istanbulContext, today } from '../fixtures/calendar'

// The Calendar side panel (docs/plans/calendar-side-panel.md): Calendar
// itself beside Mail. In a browser where Calendar was never opened the panel
// has no session of its own, so it asks Mail, which mints a fork for
// Calendar only; an event made in the panel is Calendar's; the panel closes
// itself through Mail.

const PASSWORD = 'Deneme123*CalendarSidePanelPassword'

test('Calendar opens beside Mail, signs in through Mail, and an event made there is in Calendar', async ({ browser }) => {
  test.slow()
  const context = await istanbulContext(browser)
  await registerAccount(context, newAccount('sidepanel', PASSWORD))
  const page = await context.newPage()
  await page.goto(appUrl('mail', '/'))
  const toggle = page.getByTestId('calendar-panel-toggle')
  await expect(toggle).toBeVisible({ timeout: 120_000 })
  const forked = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/auth/forks')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  // Mail minted the panel's session (Calendar had none in this browser).
  expect((await forked).status()).toBe(200)

  const panel = page.frameLocator('[data-testid="calendar-panel-frame"]')
  // The panel's own controls stand in for the user menu.
  await expect(panel.getByTestId('panel-close')).toBeVisible({ timeout: 120_000 })
  const slot = panel.getByTestId(`calendar-slot-${today()}-20`)
  await expect(slot).toBeVisible({ timeout: 120_000 })
  await slot.click()
  await panel.getByTestId('create-popover-title').fill('Beside the inbox')
  await panel.getByTestId('create-popover-save').click()
  await expect(panel.getByTestId(`calendar-column-${today()}`).getByTestId('calendar-event').filter({ hasText: 'Beside the inbox' })).toBeVisible({ timeout: 30_000 })

  // The same event in Calendar in a tab of its own.
  const calendar = await context.newPage()
  await calendar.goto(appUrl('calendar', `/?view=day&date=${today()}`))
  await expect(calendar.getByTestId(`calendar-column-${today()}`).getByTestId('calendar-event').filter({ hasText: 'Beside the inbox' })).toBeVisible({ timeout: 120_000 })
  await calendar.close()

  // Closed from inside, through Mail; remembered closed.
  await panel.getByTestId('panel-close').click()
  await expect(page.getByTestId('calendar-panel-frame')).toBeHidden()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await page.reload()
  await expect(page.getByTestId('calendar-panel-toggle')).toHaveAttribute('aria-pressed', 'false', { timeout: 120_000 })
  await expect(page.getByTestId('calendar-panel-frame')).toHaveCount(0)
  await context.close()
})
