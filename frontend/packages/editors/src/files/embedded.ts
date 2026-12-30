// Pictures kept inside a file (a Markdown note's pasted pictures, a
// whiteboard's images): per-file assets, sealed under the file's key and
// bound to its id (docs/plans/drive-thumbnails.md, notes). A copy is a new
// file, so its pictures are sealed anew for it; a download carries them
// along (`exported`).

import { fetchAsset, uploadAsset } from '@kutup/collab/whiteboardAssets'
import { fileKeyAt } from '@kutup/drive-core/keyring'
import { collabBase, fileLocation, type DriveFile, type Folder } from '@kutup/drive-core/model'
import { embeddedAssetIds, embeddingKind, exportWithPictures, type ExportedFile } from './exported'

export { embeddedAssetIds, embeddingKind }

/** Where a file's asset calls go: here, or its relay for a file on another server. */
function baseOf(folder: Folder, fileId: string): string {
  return collabBase(fileLocation(folder), fileId)
}

/** The file's assets that open, by id (one that is gone or does not open is left out). */
async function readAssets(folder: Folder, file: DriveFile, ids: string[]): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>()
  if (!file.fileKey) return out
  const fileKey = file.fileKey
  for (const assetId of ids) {
    try {
      out.set(
        assetId,
        await fetchAsset(
          { fileId: file.id, assetId, generation: file.keyGeneration },
          fileKey,
          (generation) => fileKeyAt(file, generation),
          baseOf(folder, file.id),
        ),
      )
    } catch {
      // Gone, or unreadable: the copy or download goes on without it.
    }
  }
  return out
}

/** A new file, as an upload made it: where its assets are sealed. */
export interface CreatedFile {
  fileId: string
  fileKey: Uint8Array
  keyGeneration: number
}

/**
 * A copy's pictures: each of the source's, sealed for the copy (its id and
 * key) and stored with it, on its server. Returns how many were copied.
 */
export async function copyEmbedded(
  source: { folder: Folder; file: DriveFile },
  text: string,
  dest: Folder,
  created: CreatedFile,
): Promise<number> {
  const kind = embeddingKind(source.file.name)
  if (!kind) return 0
  const assets = await readAssets(source.folder, source.file, embeddedAssetIds(kind, text))
  for (const [assetId, bytes] of assets) {
    await uploadAsset(
      { fileId: created.fileId, assetId, generation: created.keyGeneration },
      bytes,
      created.fileKey,
      baseOf(dest, created.fileId),
    )
  }
  return assets.size
}

/** The file as it should leave Kutup, with its pictures; null when there is nothing to carry. */
export function exportEmbedded(folder: Folder, file: DriveFile, text: string): Promise<ExportedFile[] | null> {
  return exportWithPictures(file.name ?? '', text, (ids) => readAssets(folder, file, ids))
}
