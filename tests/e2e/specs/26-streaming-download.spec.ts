// A 12 MB file uploaded through tus, downloaded through the streaming
// decryptor, and compared byte for byte. The File System Access picker is
// removed so the download takes the browser's download path: collected in
// memory while small, and past 64 MiB streamed to disk by the service worker
// (`/sw/download/…`), the path of Firefox and Safari. Runs on all three
// engines (suites/webkit.txt, suites/firefox.txt).

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../fixtures/test'
import { newAccount, openDrive, registerAccount } from '../fixtures/apps'
import { createFolder, item, itemAction, openItem, openSection } from '../fixtures/drive'

const PASSWORD = 'Deneme123*StreamDownloadPassword'
const FILE_BYTES = 12 * 1024 * 1024

test('a 12 MB upload downloads back byte for byte', async ({ browser }) => {
  test.slow()
  const context = await browser.newContext()
  await context.addInitScript(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
  })
  await registerAccount(context, newAccount('download', PASSWORD))
  const page = await openDrive(context)

  const name = `roundtrip-12mb-${Date.now()}.bin`
  const original = Buffer.alloc(FILE_BYTES)
  for (let i = 0; i < FILE_BYTES; i++) original[i] = (i * 31 + 7) & 0xff
  let chunks = 0
  page.on('response', (response) => {
    if (response.request().method() === 'PATCH' && /^\/api\/v1\/drive\/uploads\/[^/]+$/.test(new URL(response.url()).pathname) && response.ok()) chunks += 1
  })
  await page.getByRole('button', { name: 'New' }).first().click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Upload files' }).click()])
  await chooser.setFiles({ name, mimeType: 'application/octet-stream', buffer: original })
  // 12 MiB is three sealed 4 MiB blocks and a PATCH carries two (above S3's
  // 5 MiB minimum part; spec 25): two PATCHes, the last one finalising it.
  await expect.poll(() => chunks, { timeout: 90_000 }).toBeGreaterThanOrEqual(2)
  // The listing from the server, not the upload's optimistic row.
  await page.reload()
  await expect(item(page, name)).toBeVisible({ timeout: 60_000 })

  const download = page.waitForEvent('download', { timeout: 90_000 })
  await itemAction(page, name, 'Download')
  const saved = await (await download).path()
  const bytes = await readFile(saved)
  expect(bytes.length).toBe(FILE_BYTES)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(createHash('sha256').update(original).digest('hex'))
  await context.close()
})

const LARGE_BLOCKS = 23
const LARGE_BYTES = LARGE_BLOCKS * 4 * 1024 * 1024 - 1234

/** A 92 MB file on disk (Playwright takes no buffer this large), every block different; its SHA-256. */
async function largeFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  const file = await open(path, 'w')
  let left = LARGE_BYTES
  for (let n = 0; left > 0; n++) {
    const block = Buffer.alloc(Math.min(left, 4 * 1024 * 1024))
    for (let i = 0; i + 4 <= block.length; i += 4) block.writeUInt32LE((Math.imul(i + 1, 2654435761) ^ (n * 40503)) >>> 0, i)
    hash.update(block)
    await file.write(block)
    left -= block.length
  }
  await file.close()
  return hash.digest('hex')
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const part of createReadStream(path)) hash.update(part as Buffer)
  return hash.digest('hex')
}

async function upload(page: Page, path: string, name: string) {
  await page.getByRole('button', { name: 'New' }).first().click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Upload files' }).click()])
  await chooser.setFiles(path)
  // Encrypting 92 MB takes Firefox over a minute on a busy machine.
  await expect(item(page, name)).toBeVisible({ timeout: 180_000 })
  // The upload's own row can come before its last byte.
  await expect(async () => {
    await page.reload()
    await expect(item(page, name)).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 120_000 })
}

test('a file and a ZIP too large for memory are streamed to disk by the service worker', async ({ browser }, info) => {
  test.setTimeout(480_000)
  const name = `large-${info.project.name}-${Date.now()}.bin`
  const path = join(tmpdir(), name)
  const digest = await largeFile(path)
  const context = await browser.newContext()
  await context.addInitScript(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker
  })
  try {
    await registerAccount(context, newAccount('largedownload', PASSWORD))
    const page = await openDrive(context)
    await createFolder(page, 'Büyük')
    await openItem(page, 'Büyük')
    await upload(page, path, name)

    const single = page.waitForEvent('download', { timeout: 90_000 })
    await itemAction(page, name, 'Download')
    const file = await single
    expect(new URL(file.url()).pathname).toMatch(/^\/sw\/download\//)
    expect(file.suggestedFilename()).toBe(name)
    expect(await file.failure()).toBeNull()
    expect(await sha256(await file.path())).toBe(digest)

    await openSection(page, 'My files')
    const zipped = page.waitForEvent('download', { timeout: 90_000 })
    await itemAction(page, 'Büyük', 'Download as ZIP')
    const zip = await zipped
    expect(new URL(zip.url()).pathname).toMatch(/^\/sw\/download\//)
    expect(zip.suggestedFilename()).toBe('Büyük.zip')
    expect(await zip.failure()).toBeNull()
    // Stored, not compressed: the file whole, and the archive's end record.
    const zipPath = await zip.path()
    expect((await stat(zipPath)).size).toBeGreaterThan(LARGE_BYTES)
    expect((await readFile(zipPath)).subarray(-22, -18).toString('latin1')).toBe('PK\x05\x06')
  } finally {
    await rm(path, { force: true })
    await context.close()
  }
})
