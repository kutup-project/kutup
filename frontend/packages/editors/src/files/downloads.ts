import { fetchDecryptedChunks } from '@kutup/files/download/fetchDecrypt'
import { driveStreamLimits } from '@kutup/files/stream/limits'
import { openDownloadSink } from '@kutup/files/download/streamDownload'
import { FsaRequiredError, saveZip, treeEntries } from '@kutup/files/zipDownload'
import { resolveApiBase } from '@kutup/session/apiBase'
import { freshAccessToken } from '@kutup/session/client'
import { currentContent, readFile, readRevision, versionToOpen, type RevisionToRead } from '../content'
import { embeddingKind, exportEmbedded } from './embedded'
import type { ExportedFile } from './exported'
import { loadFolderFiles } from '@kutup/drive-core/files'
import { currentContentOf } from '@kutup/drive-core/keyring'
import type { FileContent } from '../content'
import { contentPath, fileLocation, type DriveFile, type Folder } from '@kutup/drive-core/model'

/**
 * Save one file: decrypted as it streams, straight to disk where the browser
 * allows (Chromium's save picker), otherwise assembled in memory. Cancelling
 * the save picker rejects with an AbortError the caller ignores.
 *
 * A file an editor has saved is downloaded as its latest version, not as
 * the original upload (see currentContent).
 */
export async function downloadFile(folder: Folder, file: DriveFile): Promise<void> {
  if (!file.fileKey || !file.name) throw new Error('file is not open')
  // A note or whiteboard with pictures of its own leaves with them.
  if (embeddingKind(file.name)) {
    const exported = await exportEmbedded(folder, file, await (await readFile(folder, file)).text())
    if (exported) return saveExported(file, exported)
  }
  // The save picker needs the click's user activation: ask for it first.
  const sink = await openDownloadSink({
    filename: file.name,
    mimeType: file.mimeType,
    expectedPlainSize: file.size,
    blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes,
  })
  try {
    const base = await resolveApiBase()
    const content = await currentContent(folder, file)
    if (content.kind === 'plain') {
      await sink.write(content.bytes)
    } else {
      const url = content.kind === 'version' ? `${base}${content.path}` : `${base}${contentPath(fileLocation(folder), file.id)}`
      // Opened with the key generation of the content served (a file
      // re-keyed since keeps older content under its older key), against
      // what it must be: a version by its id, the file's own content by
      // what its metadata commits to.
      const opened = await openedContent(file, content)
      for await (const { plain, size } of fetchDecryptedChunks(url, opened.fileKey, opened.expected, await freshAccessToken())) {
        await sink.write(plain, size)
      }
    }
    await sink.finalize()
  } catch (err) {
    await sink.abort().catch(() => {})
    throw err
  }
}

export { FsaRequiredError }

function openedContent(file: DriveFile, content: FileContent) {
  return content.kind === 'version' ? versionToOpen(file, content) : currentContentOf(file)
}

/**
 * A file with its pictures: one file (a whiteboard, pictures inline) is
 * saved as itself; a note and its pictures as a ZIP named after the note.
 */
async function saveExported(file: DriveFile, exported: ExportedFile[]): Promise<void> {
  if (exported.length === 1) {
    const only = exported[0]
    const sink = await openDownloadSink({ filename: file.name ?? only.path, mimeType: file.mimeType })
    try {
      await sink.write(only.bytes)
      await sink.finalize()
    } catch (err) {
      await sink.abort().catch(() => {})
      throw err
    }
    return
  }
  await saveZip((file.name ?? 'note').replace(/\.[^.]+$/, ''), () => Promise.resolve([{ path: exported[0].path, members: () => Promise.resolve(exported) }]), {
    expectedPlainSize: exported.reduce((n, e) => n + e.bytes.length, 0),
    blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes,
    onProgress: () => {},
  })
}

/** The file as it is now (its latest edit), block by block. */
async function* fileContent(folder: Folder, file: DriveFile): AsyncGenerator<Uint8Array> {
  const content = await currentContent(folder, file)
  if (content.kind === 'plain') {
    yield content.bytes
    return
  }
  const url = `${await resolveApiBase()}${content.kind === 'version' ? content.path : contentPath(fileLocation(folder), file.id)}`
  const opened = await openedContent(file, content)
  for await (const { plain } of fetchDecryptedChunks(url, opened.fileKey, opened.expected, await freshAccessToken())) yield plain
}

/** A file and the folder it is in. */
interface Placed {
  folder: Folder
  file: DriveFile
}

/** A file's place in a ZIP: a note or whiteboard with its pictures, as a single download has them. */
function zipEntry({ folder, file }: Placed) {
  const { name } = file
  if (!file.fileKey || !name) return null
  if (!embeddingKind(name)) return { name, content: () => fileContent(folder, file) }
  return {
    name,
    members: async () => {
      const bytes = new Uint8Array(await (await readFile(folder, file)).arrayBuffer())
      return (await exportEmbedded(folder, file, new TextDecoder().decode(bytes))) ?? [{ path: name, bytes }]
    },
  }
}

/** The folders below a folder, as the folder index has them (`FolderIndex`). */
export type FoldersBelow = (folderId: string) => Folder[]

const filesIn = async (folder: Folder): Promise<Placed[]> => (await loadFolderFiles(folder)).map((file) => ({ folder, file }))

/**
 * Files and folders as `archive`.zip, each folder with all below it, read and
 * opened as they are written. With no file in any of them, 'empty': nothing
 * is saved. `skipped`: files and folders this account could not open.
 */
async function saveTreeZip(
  archive: string,
  top: () => Promise<{ files: Placed[]; folders: Folder[] }>,
  below: FoldersBelow,
  onProgress: (done: number, total: number) => void,
): Promise<{ result: 'empty' | 'done'; skipped: number }> {
  let skipped = 0
  const result = await saveZip(
    archive,
    async () => {
      const made = await treeEntries(await top(), {
        nameOf: (folder: Folder) => (folder.key ? (folder.name ?? 'folder') : null),
        below: (folder) => below(folder.id),
        filesIn,
        entry: zipEntry,
      })
      skipped = made.skipped
      return made.entries.some((e) => e.content || e.members) ? made.entries : []
    },
    { blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes, onProgress },
  )
  return { result, skipped }
}

/** A folder as one ZIP: its files at the top, and each folder below it with all of its own. */
export function downloadFolderZip(folder: Folder, below: FoldersBelow, onProgress: (done: number, total: number) => void) {
  return saveTreeZip(folder.name ?? 'folder', async () => ({ files: await filesIn(folder), folders: below(folder.id) }), below, onProgress)
}

/** Several selected items as one ZIP named `archive`: files at the top, each folder with all below it under its name. */
export function downloadSelectionZip(
  items: ({ folder: Folder; file?: undefined } | Placed)[],
  below: FoldersBelow,
  archive: string,
  onProgress: (done: number, total: number) => void,
) {
  const files = items.filter((item): item is Placed => item.file !== undefined)
  const folders = items.filter((item) => !item.file).map((item) => item.folder)
  return saveTreeZip(archive, () => Promise.resolve({ files, folders }), below, onProgress)
}

/**
 * Save one revision from a file's history under the file's name, decrypted
 * as it streams (straight to disk where the browser allows).
 */
export async function downloadRevision(file: DriveFile, revision: RevisionToRead): Promise<void> {
  if (!file.fileKey || !file.name) throw new Error('file is not open')
  const sink = await openDownloadSink({
    filename: file.name,
    mimeType: file.mimeType,
    blobFallbackMaxBytes: async () => (await driveStreamLimits()).blobFallbackMaxBytes,
  })
  try {
    await readRevision(file, revision, { onPlain: (plain) => sink.write(plain), keep: false })
    await sink.finalize()
  } catch (err) {
    await sink.abort().catch(() => {})
    throw err
  }
}
