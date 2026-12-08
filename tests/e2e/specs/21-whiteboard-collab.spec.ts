import { expect, test } from '../fixtures/test'
import { newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { addImage, addRectangle, createWhiteboard, elementCount, hasImage, historyPanel, openWhiteboard, saveState } from '../fixtures/whiteboard'

const PASSWORD = 'Deneme123*WhiteboardCollabPassword'

test('a shape and a pasted image drawn in one tab reach the other', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('wbcollab', PASSWORD))
  const a = await openDrive(context)
  const url = await createWhiteboard(a)
  const b = await openWhiteboard(context, url)

  await addRectangle(a)
  await expect.poll(() => elementCount(b), { timeout: 30_000 }).toBe(1)

  // The image travels as an encrypted asset that tab B fetches and opens.
  await addImage(a)
  await expect.poll(() => hasImage(b), { timeout: 45_000 }).toBe(true)
  await context.close()
})

test('restoring a version in one tab reopens the other on it', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await registerAccount(context, newAccount('wbreset', PASSWORD))
  const a = await openDrive(context)
  const url = await createWhiteboard(a)
  await saveState(a)
  const b = await openWhiteboard(context, url)

  await addRectangle(a)
  await expect.poll(() => elementCount(b), { timeout: 30_000 }).toBe(1)
  await saveState(a)

  await a.getByRole('button', { name: 'History', exact: true }).click()
  const restore = historyPanel(a).getByRole('button', { name: 'Restore', exact: true })
  await expect.poll(() => restore.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
  await restore.last().click()
  await a.getByRole('dialog').getByRole('button', { name: 'Restore only' }).click()
  await expect.poll(() => elementCount(a).catch(() => -1), { timeout: 30_000 }).toBe(0)

  // Nothing is drawn to remove the rectangle: tab B shows the empty scene
  // only because it was told the base was reset and reopened.
  await expect.poll(() => elementCount(b).catch(() => -1), { timeout: 30_000 }).toBe(0)
  await context.close()
})
