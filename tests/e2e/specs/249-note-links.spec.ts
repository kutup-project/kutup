import { expect, test, type Page } from '../fixtures/test'
import { appOrigin, appUrl, newAccount, registerAccount } from '../fixtures/apps'

/** A new note from Office's home; its page's address and its name. */
async function newNote(page: Page): Promise<{ url: string; name: string }> {
  await page.goto(appUrl('office'))
  await page.getByTestId('office-new-note').click()
  await page.waitForURL((url) => url.origin === appOrigin('office') && url.pathname.startsWith('/file/'), { timeout: 60_000 })
  await expect(page.getByRole('link', { name: 'Back to Office' })).toBeVisible({ timeout: 120_000 })
  await expect(page.locator('.cm-content').first()).toBeVisible()
  const name = (await page.getByTitle('Rename', { exact: true }).textContent())?.trim() ?? ''
  expect(name).not.toBe('')
  return { url: page.url(), name }
}

test('a note links to another with [[, shows it by name, and the switcher opens it', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  await registerAccount(context, newAccount('notelinks', 'Deneme123*NoteLinksPassword'))
  const page = await context.newPage()
  const target = await newNote(page)
  const note = await newNote(page)
  expect(note.url).not.toBe(target.url)

  // `[[` offers the drive's items by name; picking one writes a link to it.
  const content = page.locator('.cm-content').first()
  await content.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('See [[', { delay: 5 })
  const option = page.locator('.cm-tooltip-autocomplete li').filter({ hasText: target.name }).first()
  await expect(option).toBeVisible({ timeout: 30_000 })
  await option.click()
  await page.keyboard.type('\n\nAfter.', { delay: 5 })

  // Off its line, the link is a chip with the item's current name (found through the source's
  // lookup: an unknown one would be a missing chip) and opens it.
  const chip = page.locator('.cm-lp-chip-file').filter({ hasText: target.name })
  await expect(chip).toBeVisible({ timeout: 30_000 })
  await chip.click()
  await page.waitForURL(target.url, { timeout: 60_000 })

  // The switcher (Ctrl+O) finds an item by its name and opens it.
  await page.goto(note.url)
  await expect(page.locator('.cm-content').first()).toBeVisible({ timeout: 120_000 })
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+o')
  const find = page.getByRole('combobox', { name: 'Find a file or folder…' })
  await expect(find).toBeVisible()
  await find.fill(target.name)
  await expect(page.getByRole('option', { name: target.name })).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Enter')
  await page.waitForURL(target.url, { timeout: 60_000 })
  await context.close()
})
