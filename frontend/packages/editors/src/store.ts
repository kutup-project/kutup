// What the editors load and save a document through, whatever stores it
// (docs/plans/drive-source.md, "3d"): types only, like
// `@kutup/drive-source/source`. The app passes one store at the top
// (`DocumentStoreProvider`); the file page and the editors read it with
// `useDocumentStore()`. Kutup's is `@kutup/editors/kutupStore` (sealed, with
// its keyring, metadata commits and thumbnail queue); another app passes a
// plain one, and Kutup's is then not in its bundle.
//
// The store is about content only: loading, saving, versions and assets. Who
// shared the folder is the source's (`DriveSource.FileHeaderBanner`).
//
// As with the screens, the store receives back the objects it made
// (`OpenDocument`) and narrows them.

import type { FileView, FolderView } from '@kutup/drive-source/source'
import type { MadeThumbnails } from '@kutup/files/thumbnails'
import type { CollabCrypto } from '@kutup/collab/crypto'
import type { CollabStates, SaveStateOptions, StatePosition } from '@kutup/collab/states'

/**
 * A file opened for editing: what the store needs to load and save it
 * (Kutup: its keys and generation, its metadata target, its relay base).
 * Opaque to the editors.
 */
export interface OpenDocument {
  readonly fileId: string
  /** View-only: nothing is saved, the history is only shown. */
  readonly readOnly: boolean
  /** Earlier versions can be deleted from the history (Kutup: files on this server). */
  readonly mayDeleteVersions: boolean
}

/** Where a whole-file editing session started: the version (null: the original) and its log position. */
export interface SessionBase {
  versionId: string | null
  seq: number
}

/** What a file holds and where it came from: the version and log position a whole-file session starts at. */
export interface DocumentContent {
  bytes: Uint8Array
  base: SessionBase
}

/** A version of a document, as the history shows it (Kutup's version rows have these fields and more). */
export interface DocumentVersion {
  id: string
  /** `file`: the whole file; `yjs`: a note's (or code file's) saved state. */
  kind: 'file' | 'yjs'
  createdAt: string
  /** Bytes it takes. */
  sizeBytes: number
  label: string | null
  keepForever: boolean
  /** The log position it covers (0 for an editor without a log). */
  seqAtSnapshot: number
  /** The document key it was saved under, shown in the history (Kutup); null where there is none. */
  docKeyId: number | null
}

/** Where a live whole-file editor is in its log: every edit up to `seq` is in what it saves. */
export type LogPosition = StatePosition

export interface FileVersionOptions {
  label?: string
  keepForever?: boolean
  position?: LogPosition | null
  /** Stored only while the file still holds this version (an id, or `original`); otherwise `VersionConflictError`. */
  basedOn?: string
}

export type StateVersionOptions = SaveStateOptions

/** What `open` can say instead of a document. */
export type OpenRefusal =
  /** It cannot be read here (Kutup: its key did not open). */
  | 'undecryptable'
  /** Access is on its way (Kutup: a file shared by itself whose keys have not arrived). */
  | 'waitingForOwner'

export interface DocumentStore {
  /**
   * Prepares a file for editing or viewing (Kutup: its keys; a file its folder
   * rotated past is re-keyed first, and comes back as `rekeyed`, to be opened
   * again from the listing that now holds it).
   */
  open(folder: FolderView, file: FileView, opts: { editor: boolean; readOnly: boolean }): Promise<OpenDocument | OpenRefusal | { rekeyed: FileView }>

  /** Its current content: the newest version, or the original. */
  loadCurrent(doc: OpenDocument): Promise<DocumentContent>
  /** A version's content (null: the original). */
  loadAt(doc: OpenDocument, versionId: string | null): Promise<DocumentContent>
  /** The file's content as stored, before any saved state: what a note that was never edited starts from. */
  loadFile(doc: OpenDocument): Promise<Uint8Array>
  /** A note's saved states: what its collaboration session loads, saves and claims. */
  states(doc: OpenDocument): CollabStates
  /**
   * How live editing seals, opens and trusts the file's frames, and who this
   * tab is in the room: what every editor's relay session uses.
   */
  crypto(doc: OpenDocument): CollabCrypto

  /** A whole file as a new version. `basedOn`: refused with the store's conflict error if the file moved on. */
  saveFile(doc: OpenDocument, bytes: Uint8Array, opts: FileVersionOptions): Promise<{ id: string; seqAtSnapshot: number }>

  versions(doc: OpenDocument): Promise<DocumentVersion[]>
  labelVersion(doc: OpenDocument, versionId: string, patch: { label?: string; keepForever?: boolean }): Promise<DocumentVersion>
  /** Deletes an earlier version for good (never the newest). */
  deleteVersion(doc: OpenDocument, versionId: string): Promise<void>

  /**
   * Stores the thumbnails drawn from a saved version. `draw` runs when the
   * store gets to it (Kutup: queued per file, sealed for the version) and
   * gives null when there was nothing to draw.
   */
  storeThumbnails(doc: OpenDocument, versionId: string, draw: () => Promise<MadeThumbnails | null>): void

  /**
   * A file's own pictures, by id: a whiteboard's (Excalidraw's file id) and a
   * note's (written in it as `kutup:asset/<id>`, `./text/noteImages`). `get`
   * opens one stored under any of the file's keys.
   */
  assets: {
    put(doc: OpenDocument, assetId: string, bytes: Uint8Array): Promise<void>
    get(doc: OpenDocument, assetId: string): Promise<Uint8Array>
  }

  /** After a save: refresh what shows the file (Kutup: the folder's listing). */
  saved(doc: OpenDocument): void
  /** Over quota: autosave stops and says so. */
  isQuotaExceeded(error: unknown): boolean
  /**
   * Whether the server answers ordinary requests: asked when live editing's
   * sockets keep failing, to tell a blocked socket from an outage.
   */
  reachable(): Promise<boolean>
  /** OnlyOffice's origin (Kutup: `editor.<domain>`); null: office files are not opened here. */
  readonly officeOrigin: string | null
}
