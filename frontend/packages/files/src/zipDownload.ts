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
   * a version by its id (and the key generation it is sealed under).
   */
  expected: DriveObjectToOpen
  name: string
  size: number
  /** The key `expected` opens under. */
  fileKey: Uint8Array
  isRemote?: boolean
  remoteShareId?: string
  /** Where the encrypted blob is, under the API base, when it is not the
   *  file's own upload (an editor's latest saved version). */
  contentPath?: string
}

export type ProgressCallback = (done: number, total: number) => void

/** One member file's content, decrypted block by block. */
async function* contentOf(f: ZipFile, base: string, accessToken: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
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
  /**
   * Instead of `content`, for a file that leaves with others (a note and its
   * pictures), known once it is read: itself first, at `path`, then the
   * others, each at its own path beside it.
   */
  members?: () => Promise<{ path: string; bytes: Uint8Array }[]>
}

/** How many folders' lists a ZIP asks for at a time. */
const LISTS_AT_ONCE = 4

/**
 * Files and folders as an archive's entries, each folder with all below it;
 * a taken name gets a number. `skipped`: what could not be opened (`null`
 * for a file's entry or a folder's name) and is not in it.
 */
export async function treeEntries<Folder, File>(
  top: { files: File[]; folders: Folder[] },
  tree: {
    nameOf: (folder: Folder) => string | null
    below: (folder: Folder) => Folder[]
    filesIn: (folder: Folder) => Promise<File[]>
    entry: (file: File) => ({ name: string } & Pick<ZipEntry, 'content' | 'members'>) | null
  },
): Promise<{ entries: ZipEntry[]; skipped: number }> {
  let skipped = 0
  const entries: ZipEntry[] = []
  const used = new Set<string>()
  /** `name` in `dir` (`''` or ending in `/`), numbered when the archive already has it. */
  const pathIn = (dir: string, name: string) => {
    const safe = entryName(name)
    const dot = safe.lastIndexOf('.')
    let path = dir + safe
    for (let n = 1; used.has(path.toLowerCase()); n++) path = dir + (dot > 0 ? `${safe.slice(0, dot)} (${n})${safe.slice(dot)}` : `${safe} (${n})`)
    used.add(path.toLowerCase())
    return path
  }
  const addFiles = (files: File[], dir: string) => {
    for (const file of files) {
      const made = tree.entry(file)
      if (!made) skipped++
      else entries.push({ path: pathIn(dir, made.name), content: made.content, members: made.members })
    }
  }
  addFiles(top.files, '')
  const folders: { folder: Folder; path: string }[] = []
  const addFolder = (folder: Folder, dir: string) => {
    const name = tree.nameOf(folder)
    if (name === null) {
      skipped++
      return
    }
    const path = pathIn(dir, name)
    folders.push({ folder, path })
    for (const child of tree.below(folder)) addFolder(child, `${path}/`)
  }
  for (const folder of top.folders) addFolder(folder, '')
  for (let at = 0; at < folders.length; at += LISTS_AT_ONCE) {
    const some = folders.slice(at, at + LISTS_AT_ONCE)
    const lists = await Promise.all(some.map(({ folder }) => tree.filesIn(folder)))
    some.forEach(({ path }, n) => {
      entries.push({ path })
      addFiles(lists[n], `${path}/`)
    })
  }
  return { entries, skipped }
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
    const total = list.filter((e) => e.content || e.members).length
    const clean = (path: string) => path.split('/').map(entryName).join('/')
    const written = new Set(list.map((e) => clean(e.path).toLowerCase()))
    const members = async function* () {
      let done = 0
      for (const { path, content, members: several } of list) {
        signal?.throwIfAborted()
        const name = clean(path)
        if (several) {
          const [itself, ...beside] = await several()
          yield { name, input: itself.bytes }
          for (const other of beside) {
            const at = clean(path.slice(0, path.lastIndexOf('/') + 1) + other.path)
            // Two notes with the same picture: it is there already.
            if (written.has(at.toLowerCase())) continue
            written.add(at.toLowerCase())
            yield { name: at, input: other.bytes }
          }
          onProgress(++done, total)
          continue
        }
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
