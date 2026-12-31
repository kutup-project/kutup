import { expect, type Page, type Response } from '@playwright/test'
import { appOrigin, appUrl } from './apps'

/** Drive's primary navigation: My files, Shared, Trash, … */
export async function openSection(page: Page, name: 'My files' | 'Shared with me' | 'Shared by me' | 'Trash') {
  // Its name goes on with how many invitations wait, when some do.
  await page.getByRole('link', { name: new RegExp(`^${name}`) }).first().click()
}

/** The item called `name` in the current listing (list or grid view). */
export function item(page: Page, name: string) {
  return page.getByRole('button', { name: `Actions for ${name}`, exact: true })
}

/**
 * Accepts what someone here shared (docs/plans/drive-invitations.md): on
 * Drive's Shared with me, or Photos' Albums, it waits above the list until then.
 */
export async function acceptShare(page: Page, name: string) {
  const accept = page.getByRole('button', { name: `Accept “${name}”`, exact: true })
  await accept.click({ timeout: 120_000 })
  await expect(accept).toHaveCount(0, { timeout: 30_000 })
}

/** Runs one of an item's actions from its menu (Rename, Move to trash, …). */
export async function itemAction(page: Page, name: string, action: string) {
  await item(page, name).click()
  await page.getByRole('menuitem', { name: action, exact: true }).click()
}

/** Opens an item: a folder shows its listing, a file its editor or viewer. */
export async function openItem(page: Page, name: string) {
  await page.getByText(name, { exact: true }).first().dblclick()
}

/**
 * Waits for a file's page: in Office for what is edited (notes, office
 * documents, PDFs, whiteboards), in Drive for anything else.
 */
export async function waitForFilePage(page: Page, app: 'office' | 'drive' = 'office') {
  await page.waitForURL((url) => url.origin === appOrigin(app) && url.pathname.startsWith('/file/'), { timeout: 60_000 })
}

async function createFromMenu(page: Page, entry: string) {
  await page.getByRole('button', { name: 'New' }).first().click()
  await page.getByRole('menuitem', { name: entry, exact: true }).click()
}

/**
 * Creates a note in the current folder and opens it (in Office); returns its
 * name as the editor shows it.
 */
export async function createNote(page: Page): Promise<string> {
  await createFromMenu(page, 'Note')
  await waitForFilePage(page)
  await expect(page.locator('.cm-content')).toBeVisible({ timeout: 60_000 })
  const title = page.getByRole('button', { name: /\.md$/ }).first()
  await expect(title).toBeVisible()
  return (await title.textContent())!.trim()
}

/** Leaves the editor (in Office) for the Drive folder it was opened from. */
export async function backFromEditor(page: Page) {
  await page.getByRole('link', { name: /^Back to / }).click()
  await expect(page.getByRole('group', { name: 'View' })).toBeVisible({ timeout: 60_000 })
}

export async function createFolder(page: Page, name: string) {
  await createFromMenu(page, 'Folder')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(item(page, name)).toBeVisible({ timeout: 30_000 })
}

/**
 * Renames through the item's menu and waits for the new name. When the new
 * name never shows, it says what happened, in counts and statuses only (no
 * names: the sanitized CI reporter passes `DRIVE DIAGNOSTIC` lines): the
 * spec line that called it, the rename request's status, the listings
 * fetched after it, and whether the list shows the new name, the old one,
 * the new name typed after the old one, or a row it could not open
 * ("Encrypted item"). Spec 50 failed here on CI only.
 */
export async function renameItem(page: Page, name: string, to: string) {
  const at = /specs\/([\w-]+\.spec\.ts):(\d+)/.exec(new Error().stack ?? '')
  const writes: string[] = []
  const listings: string[] = []
  let renamed = false
  const seen = (response: Response) => {
    const method = response.request().method()
    const path = new URL(response.url()).pathname
    const write = /^\/api\/v1\/drive\/(files|collections)\/[^/]+$/.exec(path)
    if (method === 'PUT' && write) {
      writes.push(`${write[1] === 'files' ? 'file' : 'folder'}:${response.status()}`)
      renamed = true
    } else if (renamed && method === 'GET' && /^\/api\/v1\/drive\/collections(\/[^/]+\/files)?$/.test(path)) {
      listings.push(`${path.endsWith('/files') ? 'files' : 'folders'}:${response.status()}`)
    }
  }
  page.on('response', seen)
  try {
    await itemAction(page, name, 'Rename')
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Name').fill(to)
    await dialog.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect(dialog).toBeHidden({ timeout: 15_000 })
    await expect(item(page, to)).toBeVisible({ timeout: 30_000 })
  } catch (error) {
    const count = (locator: ReturnType<Page['getByRole']>) => locator.count().catch(() => -1)
    console.log(
      `DRIVE DIAGNOSTIC rename at=${at ? `${at[1]}:${at[2]}` : 'unknown'}`
        + ` writes=${writes.join(',') || 'none'} listingsAfter=${listings.join(',') || 'none'}`
        + ` newShown=${await count(item(page, to))} oldShown=${await count(item(page, name))}`
        + ` afterOld=${await count(item(page, name + to))}`
        + ` unopened=${await count(page.getByRole('button', { name: 'Actions for Encrypted item', exact: true }))}`,
    )
    throw error
  } finally {
    page.off('response', seen)
  }
}

export function driveUrl(path = '/') {
  return appUrl('drive', path)
}

/** Opens a note's editor at `url` and waits until it is live. */
export async function openNote(context: import('@playwright/test').BrowserContext, url: string): Promise<Page> {
  const page = await context.newPage()
  await page.goto(url)
  await noteLive(page)
  return page
}

/** The note editor is connected and its document loaded. */
export async function noteLive(page: Page) {
  await expect(page.locator('.cm-content')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible({ timeout: 60_000 })
}

/**
 * The note as drawn. Live preview hides Markdown marks (a heading's `#`)
 * away from the cursor, so compare words, not marks. The hint an empty note
 * shows ("Start writing…") is not its text: '' then.
 */
export async function noteText(page: Page): Promise<string> {
  return page.locator('.cm-content').evaluate((el) => (el.querySelector('.cm-placeholder') ? '' : (el as HTMLElement).innerText))
}

/** Types at the end of a note, as a person would. */
export async function typeAtEnd(page: Page, text: string) {
  await page.bringToFront()
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text, { delay: 20 })
}
