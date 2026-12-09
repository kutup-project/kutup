// Kutup's DocumentStore (docs/plans/drive-source.md, "3d"): the file page's
// and the editors' loading and saving as Kutup did it before the store, moved,
// not rewritten. Contents are sealed under the file's key (its keyring), each
// whole-file save commits the file's next metadata on top of the last
// (`snapshots`), a note's states are `kutupStates`, thumbnails are sealed and
// queued per file, pictures are the file's sealed assets.
//
// Drive and Office pass it (`kutupDocumentStore(queryClient)`) next to Kutup's
// DriveSource. Nothing else imports this module: another app's bundle has
// none of it.

import type { QueryClient } from '@tanstack/react-query'
import { kutupCrypto } from '@kutup/collab/kutupCrypto'
import { kutupStates } from '@kutup/collab/kutupStates'
import { deleteVersion, listVersions, patchVersion } from '@kutup/collab/api'
import { fetchAsset, uploadAsset } from '@kutup/collab/whiteboardAssets'
import { accountNameOfKey } from '@kutup/drive-core/accountName'
import { filesKey } from '@kutup/drive-core/files'
import { accountAuthorityVerdict } from '@kutup/drive-core/identityPins'
import { currentContentOf, fileKeyAt } from '@kutup/drive-core/keyring'
import { stateCommitter } from '@kutup/drive-core/metadataCommit'
import { collabBase, contentPath, fileLocation, fileMetadataOf, type DriveFile, type FileLocation, type Folder } from '@kutup/drive-core/model'
import { rekeyFile } from '@kutup/drive-core/rekey'
import { enqueueThumbnail } from '@kutup/drive-core/thumbnailQueue'
import { storeThumbnails } from '@kutup/drive-core/thumbnails'
import { getAppDirectory } from '@kutup/session/apps'
import api from '@kutup/session/client'
import { QuotaExceededError } from '@kutup/session/errors'
import { contentAt, currentContent, versionToOpen, type FileContent } from './content'
import { loadVersionBytes, saveFileVersion, type SnapshotTarget } from './snapshots'
import type { DocumentContent, DocumentStore, OpenDocument } from './store'

/** A file opened for editing, as Kutup's store made it. */
interface KutupDocument extends OpenDocument {
  readonly kutup: true
  readonly folder: Folder
  readonly file: DriveFile
  readonly location: FileLocation
  /**
   * Where new saves and frames go: the file's current key and generation, and
   * the metadata each whole-file save commits on top of (each moves it on).
   */
  readonly target: SnapshotTarget
  /** The file key of any generation: older log frames, versions and assets. */
  readonly keyAt: (generation: number) => Promise<Uint8Array>
  /** A file on another server: its route through this server; undefined here. */
  readonly base: string | undefined
  /**
   * The file's current content revision, which its thumbnails are sealed
   * bound to: a whole-file save makes the saved version the content. Null:
   * none are drawn.
   */
  contentRevisionId: string | null
}

/** The document a store call is given back: always one Kutup's store made. */
function kutupDocument(doc: OpenDocument): KutupDocument {
  const narrowed = doc as Partial<KutupDocument>
  if (narrowed.kutup !== true) throw new Error('not a document Kutup\'s store opened')
  return doc as KutupDocument
}

/** The file's current content, opened against what its metadata commits to. */
async function loadFile(location: FileLocation, file: DriveFile): Promise<Uint8Array> {
  return loadVersionBytes(await currentContentOf(file), contentPath(location, file.id))
}

/** A stored content's bytes and the session base it is (the original upload when no version holds it). */
async function contentOf(d: KutupDocument, content: FileContent): Promise<DocumentContent> {
  if (content.kind === 'version') {
    return {
      bytes: await loadVersionBytes(await versionToOpen(d.file, content), content.path),
      base: { versionId: content.versionId, seq: content.seqAtSnapshot },
    }
  }
  if (content.kind === 'plain') return { bytes: content.bytes, base: { versionId: content.versionId, seq: 0 } }
  return { bytes: await loadFile(d.location, d.file), base: { versionId: null, seq: 0 } }
}

/** Kutup's store; `queryClient` refreshes the listings a save changes. */
export function kutupDocumentStore(queryClient: QueryClient): DocumentStore {
  return {
    async open(viewFolder, viewFile, { editor, readOnly }) {
      const folder = viewFolder as Folder
      const file = viewFile as DriveFile
      // A file shared by itself has no folder key: its own is enough.
      if ((!folder.key && folder.source !== 'file') || !file.fileKey || !file.name) return 'undecryptable'
      const location = fileLocation(folder)
      // An editor writes only under the folder's current key: a file the
      // folder rotated past moves to it first (docs/plans/drive-share-revocation.md).
      if (editor && location.kind === 'local' && folder.canUpload && file.keyEpoch < folder.keyEpoch) {
        const rekeyed = await rekeyFile(folder, file)
        void queryClient.invalidateQueries({ queryKey: filesKey(folder.id) })
        return { rekeyed }
      }
      const target: SnapshotTarget = {
        fileKey: file.fileKey,
        context: { fileId: file.id, generation: file.keyGeneration },
        // Each whole-file save commits the file's next metadata on top of this.
        file: { collectionId: file.collectionId, metadataRevision: file.metadataRevision, metadata: file.content ? fileMetadataOf(file) : null },
      }
      const doc: KutupDocument = {
        kutup: true,
        fileId: file.id,
        readOnly,
        // Deleting versions is for files on this server; the server checks owner or author.
        mayDeleteVersions: location.kind === 'local',
        folder,
        file,
        location,
        target,
        keyAt: (generation) => fileKeyAt(file, generation),
        base: location.kind === 'local' ? undefined : collabBase(location, file.id),
        // Thumbnails are stored with the file's own server: none from here for a file on another one.
        contentRevisionId: location.kind === 'local' ? (file.content?.revisionId ?? null) : null,
      }
      return doc
    },

    async loadCurrent(doc) {
      const d = kutupDocument(doc)
      // Reopen what was last saved, not the upload.
      return contentOf(d, await currentContent(d.folder, d.file))
    },

    async loadAt(doc, versionId) {
      const d = kutupDocument(doc)
      // A tab joining a live office session loads the version the session started from.
      return contentOf(d, await contentAt(d.file, versionId))
    },

    async loadFile(doc) {
      const d = kutupDocument(doc)
      return loadFile(d.location, d.file)
    },

    states(doc) {
      const d = kutupDocument(doc)
      return kutupStates({
        fileId: d.fileId,
        base: d.base,
        fileKey: d.target.fileKey,
        keyGeneration: d.target.context.generation,
        fileKeyAt: d.keyAt,
        // Each saved state commits with the file's next metadata naming it.
        commitState: stateCommitter(d.target),
      })
    },

    crypto(doc) {
      const d = kutupDocument(doc)
      return kutupCrypto({
        fileId: d.fileId,
        base: d.base,
        fileKey: d.target.fileKey,
        keyGeneration: d.target.context.generation,
        fileKeyAt: d.keyAt,
        // Edits apply only when their sender's devices signed them.
        authority: accountAuthorityVerdict,
        name: accountNameOfKey,
      })
    },

    async saveFile(doc, bytes, opts) {
      const d = kutupDocument(doc)
      const version = await saveFileVersion(d.target, bytes, opts)
      // The saved version is the file's content now: its thumbnails are bound to it.
      if (d.location.kind === 'local') d.contentRevisionId = version.id
      // The position as the server recorded it (never past its log's head).
      return { id: version.id, seqAtSnapshot: version.seqAtSnapshot }
    },

    versions(doc) {
      const d = kutupDocument(doc)
      return listVersions(d.fileId, d.base)
    },

    labelVersion(doc, versionId, patch) {
      const d = kutupDocument(doc)
      return patchVersion(d.fileId, versionId, patch, d.base)
    },

    deleteVersion(doc, versionId) {
      const d = kutupDocument(doc)
      return deleteVersion(d.fileId, versionId)
    },

    storeThumbnails(doc, versionId, draw) {
      const d = kutupDocument(doc)
      const revisionId = d.contentRevisionId
      if (d.readOnly || !revisionId) return
      const target = { fileId: d.fileId, fileKey: d.target.fileKey, keyGeneration: d.target.context.generation, revisionId }
      enqueueThumbnail(d.fileId, async () => {
        const made = await draw()
        if (!made) return false
        return storeThumbnails(target, made, versionId)
      })
    },

    assets: {
      put(doc, assetId, bytes) {
        const d = kutupDocument(doc)
        return uploadAsset({ fileId: d.fileId, assetId, generation: d.target.context.generation }, bytes, d.target.fileKey, d.base)
      },
      get(doc, assetId) {
        const d = kutupDocument(doc)
        return fetchAsset({ fileId: d.fileId, assetId, generation: d.target.context.generation }, d.target.fileKey, d.keyAt, d.base)
      },
    },

    saved(doc) {
      const d = kutupDocument(doc)
      // The file's metadata moved on (its size and content): listings read it again.
      void queryClient.invalidateQueries({ queryKey: filesKey(d.target.file.collectionId) })
    },

    isQuotaExceeded: (error) => error instanceof QuotaExceededError,

    reachable: () =>
      api.get('/auth/settings').then(
        () => true,
        () => false,
      ),

    get officeOrigin() {
      return getAppDirectory().editor
    },
  }
}
