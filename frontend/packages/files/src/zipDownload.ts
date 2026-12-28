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

export async function downloadAsZip(
  files: ZipFile[],
  folderName: string,
  accessToken: string,
  onProgress: ProgressCallback,
  signal?: AbortSignal,
): Promise<void> {
  if (files.length === 0) return
  let sink
  try {
    // The save picker needs the click's activation: before anything else.
    sink = await openDownloadSink({
      filename: `${folderName}.zip`,
      mimeType: 'application/zip',
      expectedPlainSize: files.reduce((n, f) => n + f.size, 0),
      blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes,
    })
  } catch (error) {
    throw error instanceof BlobDownloadTooLarge ? new FsaRequiredError() : error
  }

  try {
    const base = await resolveApiBase()
    const entries = async function* () {
      for (const [i, f] of files.entries()) {
        signal?.throwIfAborted()
        yield { name: f.name, input: contentOf(f, base, accessToken, signal) }
        // Asked for the next one: this one is written.
        onProgress(i + 1, files.length)
      }
    }
    // Not `for await` over the stream: Safari can't.
    const reader = makeZip(entries()).getReader()
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) await sink.write(next.value)
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    }
    await sink.finalize()
  } catch (error) {
    await sink.abort().catch(() => {})
    throw error instanceof BlobDownloadTooLarge ? new FsaRequiredError() : error
  }
}
