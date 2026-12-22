import { expect, test } from '../fixtures/test'
import { appUrl, newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { addEvent, calendarAccount, istanbulContext, today } from '../fixtures/calendar'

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

test('beside Drive the panel shows Calendar’s events, with Calendar’s own saved session where the apps are one site', async ({ browser }) => {
  test.slow()
  const { context, page: calendar } = await calendarAccount(browser, 'sidepaneldrive', PASSWORD)
  await addEvent(calendar, 10, 'From Calendar')
  await calendar.close()

  const page = await openDrive(context)
  const forks: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/auth/forks') forks.push(r.url())
  })
  await page.getByTestId('calendar-panel-toggle').click()
  const panel = page.frameLocator('[data-testid="calendar-panel-frame"]')
  await expect(panel.getByTestId(`calendar-column-${today()}`).getByTestId('calendar-event').filter({ hasText: 'From Calendar' })).toBeVisible({ timeout: 120_000 })
  // Browsers give a frame its site's storage only when the page around it is
  // the same site: on *.kutup.dev or *.kutup.test the panel finds Calendar's
  // saved session; every *.localhost name is a site of its own, so there it
  // asks Drive for a fork.
  const oneSite = !new URL(appUrl('drive')).hostname.endsWith('.localhost')
  if (oneSite) expect(forks).toEqual([])
  else expect(forks.length).toBeGreaterThan(0)

  // Remembered open after a reload.
  await page.reload()
  await expect(panel.getByTestId('panel-close')).toBeVisible({ timeout: 120_000 })
  await context.close()
})
