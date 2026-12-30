// Files as one ZIP, streamed to disk as they are read and decrypted: to the
// save picker's file in Chrome and Edge, through the download sink elsewhere
// (memory while small, then the service worker; download/streamDownload.ts).
// client-zip writes it, as in Proton Drive: stored, not compressed, and ZIP64
// where a file or the archive passes 4 GB. Memory stays constant.

import { makeZip } from 'client-zip'
import type { DriveObjectToOpen } from '@kutup/crypto'
import { resolveApiBase } from '@kutup/session/apiBase'
import { fetchDecryptedChunks } from './download/fetchDecrypt'
import { BlobDownloadTooLarge, openDownloadSink } from './download/streamDownload'
import { driveStreamLimits } from './stream/limits'

/** This browser can only assemble the ZIP in memory (no save picker, no service worker) and it is too large for that. */
export class FsaRequiredError extends Error {
  code = 'NO_FSA'
  constructor() { super('this browser cannot save a ZIP this large') }
}

export interface ZipFile {
  id: string
  /**
   * What the object must be: the current content its metadata commits to, or
   * a version by its id (and the key generation it is sealed under). Absent
   * only for `plain` content, which is never fetched or opened.
   */
  expected?: DriveObjectToOpen
  name: string
  size: number
  /** The key `expected` opens under; absent only for `plain` content. */
  fileKey?: Uint8Array
  isRemote?: boolean
  remoteShareId?: string
  /** Where the encrypted blob is, under the API base, when it is not the
   *  file's own upload (an editor's latest saved version). */
  contentPath?: string
  /** Content already decrypted by the caller; nothing is fetched. */
  plain?: Uint8Array
}

export type ProgressCallback = (done: number, total: number) => void

/** One member file's content, decrypted block by block. */
async function* contentOf(f: ZipFile, base: string, accessToken: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (f.plain) {
    yield f.plain
    return
  }
  // Fetched content opens only against what it must be: never without it.
  if (!f.expected || !f.fileKey) throw new Error('a fetched ZIP entry needs its committed content')
  const url = f.contentPath
    ? `${base}${f.contentPath}`
    : f.isRemote
      ? `${base}/drive/federation/folder-shares/${f.remoteShareId}/files/${f.id}/content`
      : `${base}/drive/files/${f.id}/download`
  for await (const { plain } of fetchDecryptedChunks(url, f.fileKey, f.expected, accessToken, signal)) yield plain
}

/**
 * One name as it goes in an archive: no separator, and nothing that means a
 * folder above, so what somebody else named can't be unpacked elsewhere
 * (Proton's sanitizeEntryName).
 */
export function entryName(name: string): string {
  const safe = name.replace(/[/\\]/g, '_')
  return /^\.*$/.test(safe) ? '_' : safe
}

/** An entry of an archive: a file with its content, or a folder (which may be empty) without. */
export interface ZipEntry {
  /** Its path in the archive, `/` between folders. */
  path: string
  content?: () => AsyncIterable<Uint8Array>
}

/**
 * Writes `archive`.zip. The save picker comes first (it needs the click's
 * activation); only then does `entries` say what goes in. With none, nothing
 * is saved.
 */
export async function saveZip(
  archive: string,
  entries: () => Promise<ZipEntry[]>,
  opts: { expectedPlainSize?: number; blobFallbackMaxBytes: () => Promise<number>; onProgress: ProgressCallback; signal?: AbortSignal },
): Promise<'empty' | 'done'> {
  const { signal, onProgress } = opts
  let sink
  try {
    sink = await openDownloadSink({
      filename: `${archive}.zip`,
      mimeType: 'application/zip',
      expectedPlainSize: opts.expectedPlainSize,
      blobFallbackMaxBytes: opts.blobFallbackMaxBytes,
    })
  } catch (error) {
    throw error instanceof BlobDownloadTooLarge ? new FsaRequiredError() : error
  }

  try {
    const list = await entries()
    if (list.length === 0) {
      await sink.abort()
      return 'empty'
    }
    const total = list.filter((e) => e.content).length
    const members = async function* () {
      let done = 0
      for (const { path, content } of list) {
        signal?.throwIfAborted()
        const name = path.split('/').map(entryName).join('/')
        if (!content) {
          yield { name: `${name}/` }
          continue
        }
        yield { name, input: content() }
        // Asked for the next one: this one is written.
        onProgress(++done, total)
      }
    }
    // Not `for await` over the stream: Safari can't.
    const reader = makeZip(members()).getReader()
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) await sink.write(next.value)
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    }
    await sink.finalize()
    return 'done'
  } catch (error) {
    await sink.abort().catch(() => {})
    throw error instanceof BlobDownloadTooLarge ? new FsaRequiredError() : error
  }
}

export async function downloadAsZip(
  files: ZipFile[],
  folderName: string,
  accessToken: string,
  onProgress: ProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  if (files.length === 0) return
  await saveZip(
    folderName,
    async () => {
      const base = await resolveApiBase()
      return files.map((f) => ({ path: f.name, content: () => contentOf(f, base, accessToken, signal) }))
    },
    {
      expectedPlainSize: files.reduce((n, f) => n + f.size, 0),
      blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes,
      onProgress,
      signal,
    },
  )
}
