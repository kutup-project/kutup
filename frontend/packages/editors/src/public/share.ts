// A public link (docs/plans/drive-file-sharing.md): a folder's files or one
// file, readable without an account. Everything is opened here with the key
// from the link's fragment; the server only ever serves ciphertext. Drive
// lists a folder's link, Office shows a document reached by one.

import {
  openDriveObject,
  openFileMetadataV1,
  openFileRecordV1,
  openPublicLinkCollectionKeyV1,
  openPublicLinkFileKeyV1,
  resolveServed,
  REVISION_CONTENT_HEADER,
  REVISION_HEADER,
  type ContentCommitment,
  type DriveObjectExpected,
} from '@kutup/crypto'
import { openFolderBelowV1, type FolderBelowWireV1 } from '@kutup/crypto/folderTree'
import { unlockCollectionKeyring, type EpochLinkV1 } from '@kutup/crypto/collectionKeyring'
import { fileKeyAtV1 } from '@kutup/crypto/fileKeyring'
import { editorKindFor } from '@kutup/drive-core/editorKind'
import { openPublicPlayback, type Playback, type PlaybackFallback } from '@kutup/drive-core/playback'
import { fetchAsset } from '@kutup/collab/whiteboardAssets'
import { fetchDecryptedChunks } from '@kutup/files/download/fetchDecrypt'
import { streamDownload } from '@kutup/files/download/streamDownload'
import { saveZip, treeEntries } from '@kutup/files/zipDownload'
import { driveStreamLimits } from '@kutup/files/stream/limits'
import { isListName, stateToListJson } from '@kutup/map/list'
import { resolveApiBase } from '@kutup/session/apiBase'
import type { FileKeyHistoryEntry } from '@kutup/session/api-types'
import api from '@kutup/session/client'
import { getAccessToken } from '@kutup/session/store'
import { apiErrorCode } from '@kutup/ui/lib/apiError'
import { parseLinkFragment } from '@kutup/crypto/linkFragment'
import { goToLinkHome } from '@kutup/session/apps'
import { forgetLink, linkHeaders, linkKeyOf, linkPasswordFailure, linkRetryAfter, unlockLink } from '@kutup/drive-core/publicLinkPassword'
import { embeddingKind, exportWithPictures, type ExportedFile } from '../files/exported'

interface ShareInfo {
  id: string
  /** The link key's revision; a protected link's key envelope is bound to it. */
  keyRevision: number
  /** A protected link opened with its password: the link key under the password (docs/plans/drive-link-password.md). */
  passwordLinkKeyEnvelope?: string
  /** 'collection': a folder's files; 'file': one file (docs/plans/drive-file-sharing.md). */
  shareType: 'collection' | 'file'
  targetId: string
  collectionKeyEnvelope: string
  collectionKeyEpoch: number
  ownerAccountId: string
  /** Who shared it (`alice@example.org`): the page says so. */
  ownerAccount: string
  /** Signs the folder's key history. */
  ownerAuthorityPublicKey: string
  expiresAt?: string | null
  /** A link to one file: the file (its key is `collectionKeyEnvelope`, of generation `collectionKeyEpoch`). */
  file?: PublicFileRow
  /** A collection's kind: `album` is Photos'. */
  collectionKind?: string
  /** Whether a folder's link also opens the folders below (docs/plans/drive-shared-subfolders.md). */
  includeSubfolders?: boolean
}

export interface PublicFileRow {
  id: string
  collectionId: string
  metadataEnvelope: string
  fileKeyEnvelope: string
  keyEpoch: number
  keyGeneration: number
  metadataRevision: number
  createdAt: string
  /** The key generation of what a download serves (docs/plans/drive-move.md). */
  contentKeyGeneration: number
  keyHistory?: FileKeyHistoryEntry[]
}

export interface PublicFile {
  row: PublicFileRow
  /** The key the downloaded content opens with (of `row.contentKeyGeneration`). */
  fileKey: Uint8Array | null
  /** The file's current key (of `row.keyGeneration`), to reach any older one. */
  currentKey: Uint8Array | null
  name: string | null
  mimeType: string
  size: number
  /** The current content its metadata commits to (docs/plans/drive-block-format.md §2); null when it did not open. */
  content: ContentCommitment | null
  /** A note's or place list's latest saved state, as its metadata names it; null when none (or it did not open). */
  stateRevisionId: string | null
}

export interface PublicShare {
  shareType: 'collection' | 'file'
  /** Who shared it (`alice@example.org`). */
  ownerAccount: string
  /** The folder's files (of the folder asked for), or the one file. */
  files: PublicFile[]
  /** The folders below the shared one that the link opens; none for a file's link. */
  folders: PublicFolder[]
  /** The folder `files` are in; null for the shared one itself. */
  folderId: string | null
}

/** A folder below a link's folder. */
export interface PublicFolder {
  id: string
  /** The folder it is in; null when that is the shared folder itself. */
  parentId: string | null
  name: string
  createdAt: string
}

/** A folder this page holds the key of. */
interface OpenFolder {
  id: string
  key: Uint8Array
  keyEpoch: number
}

export type PublicFailure =
  | 'missingKey'
  | 'newerLink'
  | 'notFound'
  | 'expired'
  | 'removed'
  | 'blocked'
  | 'blockedLegal'
  | 'sharingOff'
  | 'signInRequired'
  | 'badKey'
  | 'waiting'
  | 'passwordRequired'
  | 'passwordWrong'
  | 'passwordLocked'
  | 'other'

export class PublicLinkError extends Error {
  constructor(
    readonly failure: PublicFailure,
    /** A locked link's wait, in seconds (`Retry-After`). */
    readonly retryAfter: number | null = null,
  ) {
    super(failure)
  }
}

/** How long a locked link asks to wait, in seconds; null when not said. */
export function publicRetryAfter(error: unknown): number | null {
  return error instanceof PublicLinkError ? error.retryAfter : null
}

/** Why a link did not open, for the page to say. */
export function publicFailure(error: unknown): PublicFailure {
  return error instanceof PublicLinkError ? error.failure : 'other'
}

/** The link's secret lives only in the fragment (`#v1.…`), which browsers never send to a server. */
export function linkKey(): Uint8Array | null {
  const fragment = parseLinkFragment(window.location.hash)
  if (fragment.kind === 'newer') throw new PublicLinkError('newerLink')
  return fragment.kind === 'key' ? fragment.key : null
}

/**
 * Why the server refused a link: unknown, expired, or taken down (by an
 * administrator, or with its owner's account: `410` `linkRemoved`).
 */
export function linkFailure(error: unknown): PublicFailure {
  const password = linkPasswordFailure(error)
  if (password) return password
  const response = (error as { response?: { status?: number; data?: { code?: unknown } } }).response
  // The server's controls on public links (docs/plans/server-personal-data.md, A11).
  const code = response?.data?.code
  if (code === 'linkBlocked') return response?.status === 451 ? 'blockedLegal' : 'blocked'
  if (code === 'sharingOff') return 'sharingOff'
  if (code === 'signInRequired') return 'signInRequired'
  if (apiErrorCode(error) === 'notFound') return 'notFound'
  if (response?.status !== 410) return 'other'
  return response.data?.code === 'linkRemoved' ? 'removed' : 'expired'
}

const shareBase = (token: string) => `/drive/public-links/${encodeURIComponent(token)}`

/**
 * The viewer's own sign-in, when they have one here: a server whose links
 * open only for signed-in viewers asks for it on every request
 * (docs/plans/server-personal-data.md, A11). Anyone else is anonymous.
 */
export function viewerToken(): string {
  return getAccessToken() ?? ''
}

/**
 * The link's files, opened with the key from its fragment. A protected link
 * answers `passwordRequired` until `password` is given (the page asks for
 * it); the password is then remembered for this page's later reads. `folderId`:
 * the files of a folder below the shared one, when the link opens those.
 */
export async function loadShare(token: string, password?: string, folderId?: string | null): Promise<PublicShare> {
  const { share, key } = await openShare(token, password)
  // An album's link shows in Photos: opened on Drive or Office, it goes
  // there (docs/plans/api-surface.md §7). Office's documents in a shared
  // folder (`/s/<token>/<fileId>`) stay where they are.
  if (share.collectionKind === 'album' && (await goToLinkHome('photos', token))) {
    return new Promise<PublicShare>(() => undefined)
  }
  const { shareType, ownerAccount } = share
  if (shareType === 'file') return { shareType, ownerAccount, files: [await loadFile(share, key)], folders: [], folderId: null }
  return { shareType, ownerAccount, ...(await loadFolder(token, share, key, folderId ?? null)) }
}

/** The link as the server has it now, and the key it opens with. */
async function openShare(token: string, password?: string): Promise<{ share: ShareInfo; key: Uint8Array }> {
  const secret = linkKey()
  if (!secret) throw new PublicLinkError('missingKey')
  let share: ShareInfo
  try {
    if (password) await unlockLink(token, secret, password)
    share = (await api.get<ShareInfo>(shareBase(token), { headers: linkHeaders(token) })).data
  } catch (error) {
    const failure = linkFailure(error)
    if (failure === 'passwordWrong' || failure === 'passwordRequired') forgetLink(token)
    throw new PublicLinkError(failure, linkRetryAfter(error))
  }
  let key: Uint8Array
  try {
    key = await linkKeyOf(token, share, secret)
  } catch {
    throw new PublicLinkError('badKey')
  }
  if (share.expiresAt && Date.parse(share.expiresAt) < Date.now()) throw new PublicLinkError('expired')
  return { share, key }
}

type OpenedFolder = Pick<PublicShare, 'files' | 'folders' | 'folderId'>

/** The shared folder itself, opened with the link's key. */
async function openTop(share: ShareInfo, key: Uint8Array): Promise<OpenFolder> {
  let collectionKey: Uint8Array
  try {
    collectionKey = await openPublicLinkCollectionKeyV1(share.collectionKeyEnvelope, key, {
      collectionId: share.targetId,
      ownerAccountId: share.ownerAccountId,
      epoch: share.collectionKeyEpoch,
    })
  } catch {
    throw new PublicLinkError('badKey')
  }
  return { id: share.targetId, key: collectionKey, keyEpoch: share.collectionKeyEpoch }
}

async function loadFolder(token: string, share: ShareInfo, key: Uint8Array, asked: string | null): Promise<OpenedFolder> {
  const top = await openTop(share, key)
  const below = share.includeSubfolders ? await loadFoldersBelow(token, share, top) : []
  const folderId = asked === share.targetId ? null : asked
  const at = folderId ? below.find((f) => f.id === folderId) : top
  // Moved out, trashed, or never the link's.
  if (!at) throw new PublicLinkError('notFound')
  return {
    folderId,
    folders: below.map(({ id, parentId, name, createdAt }) => ({ id, parentId, name, createdAt })),
    files: await loadFiles(token, share, at),
  }
}

/** Every key of `folder`, by epoch: the older ones through its owner-signed history, fetched only if needed. */
function keysOf(token: string, share: ShareInfo, folder: OpenFolder): (epoch: number) => Promise<Uint8Array> {
  let keyring: Promise<Uint8Array[]> | null = null
  return (epoch) => {
    if (epoch === folder.keyEpoch) return Promise.resolve(folder.key)
    keyring ??= api
      .get<EpochLinkV1[]>(`${shareBase(token)}/epochs`, { headers: linkHeaders(token), params: folderParam(share, folder) })
      .then(({ data: chain }) => {
        if (chain.length !== folder.keyEpoch) throw new Error('incomplete folder key history')
        return unlockCollectionKeyring(folder.key, folder.id, share.ownerAccountId, share.ownerAuthorityPublicKey, chain)
      })
    return keyring.then((keys) => {
      const key = keys[epoch - 1]
      if (!key) throw new Error('no such folder key epoch')
      return key
    })
  }
}

const folderParam = (share: ShareInfo, folder: OpenFolder) => (folder.id === share.targetId ? undefined : { folder: folder.id })

/**
 * The folders below the shared one, each opened from its parent's key. One
 * that does not open is left out, and so is what is below it: its key can't
 * be reached.
 */
async function loadFoldersBelow(token: string, share: ShareInfo, top: OpenFolder): Promise<(PublicFolder & OpenFolder)[]> {
  const { data } = await api.get<(FolderBelowWireV1 & { createdAt: string })[]>(`${shareBase(token)}/folders`, { headers: linkHeaders(token) })
  const children = new Map<string, typeof data>()
  for (const row of data) children.set(row.parentId, [...(children.get(row.parentId) ?? []), row])
  const owner = { accountId: share.ownerAccountId, authorityPublicKey: share.ownerAuthorityPublicKey }
  const opened: (PublicFolder & OpenFolder)[] = []
  let level: OpenFolder[] = [top]
  while (level.length > 0) {
    const next = await Promise.all(
      level.flatMap((parent) => {
        const keyAt = keysOf(token, share, parent)
        const rows = children.get(parent.id) ?? []
        // Each folder once, whatever the list says: a loop ends here.
        children.delete(parent.id)
        return rows.map((row) =>
          keyAt(row.parentKeyEpoch)
            .then((parentKey) => openFolderBelowV1(row, parentKey, owner))
            .then(({ key, name }) => ({
              id: row.id,
              parentId: row.parentId === top.id ? null : row.parentId,
              name,
              createdAt: row.createdAt,
              key,
              keyEpoch: row.keyEpoch,
            }))
            .catch(() => null),
        )
      }),
    )
    const found = next.filter((f) => f !== null)
    opened.push(...found)
    level = found
  }
  return opened
}

async function loadFiles(token: string, share: ShareInfo, folder: OpenFolder): Promise<PublicFile[]> {
  const keyAt = keysOf(token, share, folder)
  const { data } = await api.get<PublicFileRow[]>(`${shareBase(token)}/files`, { headers: linkHeaders(token), params: folderParam(share, folder) })
  return Promise.all(
    data.map(async (row) => {
      const opened = await keyAt(row.keyEpoch)
        .then((key) => openFileRecordV1(row, key))
        .catch(() => null)
      // What a download serves may be sealed under a key the file left
      // behind at a re-key; the file's own chain reaches it.
      const contentKey = opened
        ? await fileKeyAtV1(opened.fileKey, row.id, row.keyGeneration, row.keyHistory ?? [], row.contentKeyGeneration)
            .catch(() => null)
        : null
      return {
        row,
        fileKey: contentKey,
        currentKey: opened?.fileKey ?? null,
        name: opened?.metadata.name ?? null,
        mimeType: opened?.metadata.mimeType ?? 'application/octet-stream',
        size: opened?.metadata.size ?? 0,
        content: opened?.metadata.content ?? null,
        stateRevisionId: opened?.metadata.stateRevisionId ?? null,
      }
    }),
  )
}

/** A link to one file: its key from the link, then its name and content by its own key. */
async function loadFile(share: ShareInfo, key: Uint8Array): Promise<PublicFile> {
  const row = share.file
  if (!row) throw new PublicLinkError('notFound')
  let fileKey: Uint8Array
  try {
    fileKey = await openPublicLinkFileKeyV1(share.collectionKeyEnvelope, key, {
      fileId: share.targetId,
      ownerAccountId: share.ownerAccountId,
      generation: share.collectionKeyEpoch,
    })
  } catch {
    throw new PublicLinkError('badKey')
  }
  // The file moved to a newer key the owner has not handed to the link yet.
  if (share.collectionKeyEpoch !== row.keyGeneration) throw new PublicLinkError('waiting')
  const metadata = await openFileMetadataV1(row, fileKey).catch(() => null)
  const contentKey = await fileKeyAtV1(fileKey, row.id, row.keyGeneration, row.keyHistory ?? [], row.contentKeyGeneration).catch(() => null)
  return {
    row,
    fileKey: contentKey,
    currentKey: fileKey,
    name: metadata?.name ?? null,
    mimeType: metadata?.mimeType ?? 'application/octet-stream',
    size: metadata?.size ?? 0,
    content: metadata?.content ?? null,
    stateRevisionId: metadata?.stateRevisionId ?? null,
  }
}

/** What the file's current content must be: the revision and digest its metadata commits to, and its size. */
function currentExpected(file: PublicFile): DriveObjectExpected {
  if (!file.content) throw new Error('file is not open')
  return { fileId: file.row.id, generation: file.row.contentKeyGeneration, content: file.content, size: file.size }
}

/** The file key of `generation`, through the file's own key chain. */
export function publicFileKeyAt(file: PublicFile, generation: number): Promise<Uint8Array> {
  if (!file.currentKey) return Promise.reject(new Error('file is not open'))
  return fileKeyAtV1(file.currentKey, file.row.id, file.row.keyGeneration, file.row.keyHistory ?? [], generation)
}

/** Where a file's own calls go through the link: its pictures (`/assets/…`). */
export function publicFileBase(token: string, fileId: string): string {
  return `${shareBase(token)}/files/${fileId}`
}

/**
 * A note's text or a place list's places as last saved. Their edits are Yjs
 * state, not whole-file versions, so the download alone is the upload. Null
 * for other files, or when nothing was saved since the upload.
 *
 * The state read is the one the file's sealed metadata names
 * (`stateRevisionId`, committed with each saved state): the page asks for
 * it by id and refuses any other the server serves, so it can't be handed
 * an older genuine state under the current metadata
 * (docs/plans/drive-block-format.md §8).
 */
export async function editedContent(token: string, file: PublicFile): Promise<Uint8Array | null> {
  const name = file.name ?? ''
  const list = isListName(name)
  if (!file.currentKey || (!list && editorKindFor(name) !== 'text')) return null
  // Nothing saved since the upload, as the metadata says: the upload is it.
  const stateRevisionId = file.stateRevisionId
  if (!stateRevisionId) return null
  // A state the metadata names but the server doesn't serve is refused (a 404 too).
  const response = await api.get<ArrayBuffer>(`${shareBase(token)}/files/${file.row.id}/state`, {
    params: { revision: stateRevisionId },
    responseType: 'arraybuffer',
  })
  const generation = Number(response.headers['x-kutup-key-generation'])
  const key = await publicFileKeyAt(file, generation)
  // That state, opened against the sealed record served with it.
  const expected = await resolveServed(key, { fileId: file.row.id, generation, revisionId: stateRevisionId, served: true }, {
    revisionId: typeof response.headers[REVISION_HEADER] === 'string' ? response.headers[REVISION_HEADER] : null,
    revisionContentEnvelope:
      typeof response.headers[REVISION_CONTENT_HEADER] === 'string' ? response.headers[REVISION_CONTENT_HEADER] : null,
  })
  const state = await openDriveObject(new Uint8Array(response.data), key, expected)
  if (list) return stateToListJson(state)
  const Y = await import('yjs')
  const doc = new Y.Doc()
  try {
    Y.applyUpdateV2(doc, state)
    return new TextEncoder().encode(doc.getText('content').toJSON())
  } finally {
    doc.destroy()
  }
}

/** The file as it is now, whole, to show it: its latest edit included. */
export async function readPublicFile(token: string, file: PublicFile, signal?: AbortSignal): Promise<Uint8Array> {
  if (!file.fileKey) throw new Error('file is not open')
  const edited = await editedContent(token, file)
  if (edited) return edited
  const url = `${await resolveApiBase()}${shareBase(token)}/files/${file.row.id}/download`
  const parts: Uint8Array[] = []
  let length = 0
  for await (const { plain } of fetchDecryptedChunks(url, file.fileKey, currentExpected(file), viewerToken(), signal, linkHeaders(token))) {
    parts.push(plain)
    length += plain.length
  }
  const bytes = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return bytes
}

/**
 * A video or song through the link, for its player: streamed by block
 * through the service worker (docs/plans/drive-block-format.md §4) with the
 * link's key and the default limits, or read whole where no worker controls
 * the page.
 */
export async function openPublicFilePlayback(
  token: string,
  file: PublicFile,
  signal?: AbortSignal,
  onProgress?: (read: number) => void,
  onFallback?: (next: PlaybackFallback) => void,
): Promise<Playback> {
  const fileKey = file.fileKey
  if (!fileKey) throw new Error('file is not open')
  return openPublicPlayback(
    {
      url: `${await resolveApiBase()}${shareBase(token)}/files/${file.row.id}/download`,
      size: file.size,
      mimeType: file.mimeType,
      content: () => Promise.resolve({ fileKey, expected: currentExpected(file) }),
      accessToken: viewerToken(),
      headers: linkHeaders(token),
      readWhole: (readSignal) => readPublicFile(token, file, readSignal),
    },
    signal,
    onProgress,
    onFallback,
  )
}

/** One picture kept inside a file (a note's, a whiteboard's), through the link. */
export async function publicPicture(token: string, file: PublicFile, assetId: string): Promise<Uint8Array> {
  if (!file.currentKey) throw new Error('file is not open')
  return fetchAsset(
    { fileId: file.row.id, assetId, generation: file.row.keyGeneration },
    file.currentKey,
    (generation) => publicFileKeyAt(file, generation),
    publicFileBase(token, file.row.id),
  )
}

/** The file with its pictures, as it leaves Kutup; null when it has none. One that does not open stays out. */
function withPictures(token: string, file: PublicFile, bytes: Uint8Array): Promise<ExportedFile[] | null> {
  return exportWithPictures(file.name ?? '', new TextDecoder().decode(bytes), async (ids) => {
    const pictures = new Map<string, Uint8Array>()
    for (const id of ids) {
      try {
        pictures.set(id, await publicPicture(token, file, id))
      } catch {
        // Gone, or unreadable: the download goes on without it.
      }
    }
    return pictures
  })
}

/** Save the file as it is now (a note or list with its edits) to this device. */
export async function downloadPublicFile(token: string, file: PublicFile): Promise<void> {
  if (!file.fileKey || !file.name) return
  // A note or whiteboard: as it is now, with the pictures kept in it.
  if (embeddingKind(file.name)) {
    const bytes = await readPublicFile(token, file)
    const exported = await withPictures(token, file, bytes)
    if (!exported || exported.length === 1) return saveBytes(exported?.[0].bytes ?? bytes, file.name, file.mimeType)
    await saveZip(file.name.replace(/\.[^.]+$/, ''), () => Promise.resolve([{ path: exported[0].path, members: () => Promise.resolve(exported) }]), {
      expectedPlainSize: exported.reduce((n, e) => n + e.bytes.length, 0),
      blobFallbackMaxBytes: async () => (await driveStreamLimits({ anonymous: true })).blobFallbackMaxBytes,
      onProgress: () => {},
    })
    return
  }
  // A place list: its saved edits, turned back into the file.
  const edited = await editedContent(token, file)
  if (edited) {
    saveBytes(edited, file.name, file.mimeType)
    return
  }
  await streamDownload({
    url: `${await resolveApiBase()}${shareBase(token)}/files/${file.row.id}/download`,
    fileKey: file.fileKey,
    context: currentExpected(file),
    filename: file.name,
    mimeType: file.mimeType,
    expectedPlainSize: file.size,
    blobFallbackMaxBytes: async () => (await driveStreamLimits({ anonymous: true })).blobFallbackMaxBytes,
    accessToken: viewerToken(),
    headers: linkHeaders(token),
  })
}

/**
 * Files and folders the link shows as one ZIP, each folder with all below
 * it, as they are now (notes and place lists with their edits). `skipped`:
 * files this link's key did not open, which are not in it.
 */
export async function downloadPublicZip(
  token: string,
  items: { files: PublicFile[]; folders: Pick<PublicFolder, 'id'>[] },
  archive: string,
  onProgress: (done: number, total: number) => void,
): Promise<{ result: 'empty' | 'done'; skipped: number }> {
  let skipped = 0
  const entries = async () => {
    const base = await resolveApiBase()
    let folders: (PublicFolder & OpenFolder)[] = []
    let below: typeof folders = []
    let filesIn = (_folder: PublicFolder & OpenFolder): Promise<PublicFile[]> => Promise.resolve([])
    if (items.folders.length > 0) {
      const { share, key } = await openShare(token)
      below = await loadFoldersBelow(token, share, await openTop(share, key))
      folders = items.folders.map(({ id }) => {
        const folder = below.find((f) => f.id === id)
        // Moved out or trashed since the page showed it.
        if (!folder) throw new PublicLinkError('notFound')
        return folder
      })
      filesIn = (folder) => loadFiles(token, share, folder)
    }
    const made = await treeEntries(
      { files: items.files, folders },
      {
        nameOf: (folder) => folder.name,
        below: (folder) => below.filter((f) => f.parentId === folder.id),
        filesIn,
        entry: (file: PublicFile) => {
          const { name } = file
          if (!file.fileKey || !name || !file.content) return null
          if (!embeddingKind(name)) return { name, content: () => publicContent(token, file, base) }
          return {
            name,
            members: async () => {
              const bytes = await readPublicFile(token, file)
              return (await withPictures(token, file, bytes)) ?? [{ path: name, bytes }]
            },
          }
        },
      },
    )
    skipped = made.skipped
    return made.entries
  }
  const result = await saveZip(archive, entries, {
    blobFallbackMaxBytes: async () => (await driveStreamLimits({ anonymous: true })).blobFallbackMaxBytes,
    onProgress,
  })
  return { result, skipped }
}

/** The file as it is now, block by block. */
async function* publicContent(token: string, file: PublicFile, base: string): AsyncGenerator<Uint8Array> {
  if (!file.fileKey) throw new Error('file is not open')
  const edited = await editedContent(token, file)
  if (edited) {
    yield edited
    return
  }
  const url = `${base}${shareBase(token)}/files/${file.row.id}/download`
  for await (const { plain } of fetchDecryptedChunks(url, file.fileKey, currentExpected(file), viewerToken(), undefined, linkHeaders(token))) yield plain
}

function saveBytes(bytes: Uint8Array, filename: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: mimeType }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
