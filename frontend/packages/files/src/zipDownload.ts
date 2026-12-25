import { Zip, ZipPassThrough } from 'fflate'
import { fetchDecryptedChunks } from './download/fetchDecrypt'
import { BlobDownloadTooLarge, openDownloadSink } from './download/streamDownload'
import { driveStreamLimits } from './stream/limits'
import { streamingAvailable } from './stream/page'
import type { DriveObjectToOpen } from '@kutup/crypto'
import { resolveApiBase } from '@kutup/session/apiBase'

// 2 GB — ZIP32 max; Windows Explorer and most real-world readers cap here.
const SPLIT_BYTES = 2 * 1024 * 1024 * 1024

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

export type ProgressCallback = (done: number, total: number, part: number, parts: number) => void

const hasFSA = () => typeof (window as any).showSaveFilePicker === 'function'

function partition(files: ZipFile[]): ZipFile[][] {
  const parts: ZipFile[][] = [[]]
  let current = 0
  for (const f of files) {
    if (current + f.size > SPLIT_BYTES && current > 0) {
      parts.push([])
      current = 0
    }
    parts[parts.length - 1].push(f)
    current += f.size
  }
  return parts
}

function toBuffer(chunk: Uint8Array): ArrayBuffer {
  return chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
}

// pumpFileIntoZip — fetch + decrypt one member file chunk-by-chunk and feed
// each plaintext chunk into a fresh ZipPassThrough entry incrementally, so
// neither the encrypted blob nor the plaintext is ever fully buffered. After
// each pushed chunk it calls `flush()` — the caller's sink-specific drain of
// the ZIP-format chunks fflate has emitted (write to disk, or accumulate for
// the blob path). RAM stays ~constant regardless of file size.
async function pumpFileIntoZip(
  zip: Zip,
  f: ZipFile,
  base: string,
  accessToken: string,
  flush: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const entry = new ZipPassThrough(f.name)
  zip.add(entry)
  if (f.plain) {
    entry.push(f.plain, true)
    await flush()
    return
  }
  // Fetched content opens only against what it must be: never without it.
  if (!f.expected || !f.fileKey) throw new Error('a fetched ZIP entry needs its committed content')
  const { expected, fileKey } = f
  const url = f.contentPath
    ? `${base}${f.contentPath}`
    : f.isRemote
      ? `${base}/drive/federation/folder-shares/${f.remoteShareId}/files/${f.id}/content`
      : `${base}/drive/files/${f.id}/download`
  let pushed = false
  for await (const { plain, isFinal } of fetchDecryptedChunks(
    url,
    fileKey,
    expected,
    accessToken,
    signal,
  )) {
    signal?.throwIfAborted()
    entry.push(plain, isFinal)
    pushed = true
    await flush()
  }
  if (!pushed) entry.push(new Uint8Array(0), true) // 0-byte file → finalise the entry
  await flush()
}

/** Where a ZIP's bytes go: a picked file, or a download sink. */
interface ZipTarget {
  write(bytes: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(): Promise<void>
}

const pickedFile = (writable: FileSystemWritableFileStream): ZipTarget => ({
  write: (bytes) => writable.write(toBuffer(bytes)),
  close: () => writable.close(),
  // Not close(): that would leave a cut ZIP looking finished.
  abort: () => writable.abort(),
})

// Streams one ZIP to its target as its files are read.
async function streamPart(
  files: ZipFile[],
  target: ZipTarget,
  partDone: number,
  total: number,
  onProgress: ProgressCallback,
  partIdx: number,
  parts: number,
  base: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<void> {
  const pending: Uint8Array[] = []
  const zip = new Zip((err, chunk) => {
    if (err) throw err
    pending.push(chunk)
  })
  const flush = async () => {
    for (const c of pending) await target.write(c)
    pending.length = 0
  }
  try {
    for (let i = 0; i < files.length; i++) {
      signal?.throwIfAborted()
      await pumpFileIntoZip(zip, files[i], base, accessToken, flush, signal)
      onProgress(partDone + i + 1, total, partIdx + 1, parts)
    }
    zip.end()
    await flush()
    await target.close()
  } catch (e) {
    await target.abort().catch(() => {})
    throw e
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

  const base = await resolveApiBase()
  const totalSize = files.reduce((n, f) => n + f.size, 0)
  const groups = partition(files)
  const total = files.length

  let partDone = 0

  if (!hasFSA()) {
    // Firefox and Safari: each ZIP is a download of its own, collected in
    // memory while small, then streamed to disk by the service worker.
    const { blobFallbackMaxBytes } = await driveStreamLimits()
    if (totalSize > blobFallbackMaxBytes && !(await streamingAvailable())) throw new FsaRequiredError()
    for (let i = 0; i < groups.length; i++) {
      signal?.throwIfAborted()
      const filename = groups.length === 1 ? `${folderName}.zip` : `${folderName}_part${i + 1}.zip`
      const sink = await openDownloadSink({ filename, mimeType: 'application/zip', blobFallbackMaxBytes })
      try {
        const target = { write: (bytes: Uint8Array) => sink.write(bytes), close: () => sink.finalize(), abort: () => sink.abort() }
        await streamPart(groups[i], target, partDone, total, onProgress, i, groups.length, base, accessToken, signal)
      } catch (error) {
        throw error instanceof BlobDownloadTooLarge ? new FsaRequiredError() : error
      }
      partDone += groups[i].length
    }
    return
  }

  if (groups.length === 1) {
    const handle = await (window as any).showSaveFilePicker({
      suggestedName: `${folderName}.zip`,
      types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
    })
    const writable = await handle.createWritable()
    await streamPart(groups[0], pickedFile(writable), 0, total, onProgress, 0, 1, base, accessToken, signal)
  } else {
    const dir = await (window as any).showDirectoryPicker({ mode: 'readwrite' })
    for (let i = 0; i < groups.length; i++) {
      signal?.throwIfAborted()
      const name = `${folderName}_part${i + 1}.zip`
      const handle = await dir.getFileHandle(name, { create: true })
      const writable = await handle.createWritable()
      await streamPart(groups[i], pickedFile(writable), partDone, total, onProgress, i, groups.length, base, accessToken, signal)
      partDone += groups[i].length
    }
  }
}
