import type { UploadedFile } from '@kutup/files/upload/streamUpload'
import { thumbnailsOfFile, thumbnailSourceFor } from '@kutup/editors/thumbnails/make'
import { enqueueThumbnail } from '@kutup/drive-core/thumbnailQueue'
import { storeThumbnails } from '@kutup/drive-core/thumbnails'
import { officeThumbnails, wantsOfficePreview } from './officePreview'

/** After an upload: draw its thumbnail from the plaintext still in hand. */
export function thumbnailAfterUpload(uploaded: UploadedFile, file: File): void {
  // An office file: OnlyOffice lays it out in a hidden sandbox (docs/plans/drive-office-previews.md).
  if (wantsOfficePreview(file.name, file.size)) {
    enqueueThumbnail(uploaded.fileId, async () =>
      storeThumbnails(
        { fileId: uploaded.fileId, fileKey: uploaded.fileKey, keyGeneration: uploaded.keyGeneration, revisionId: uploaded.revisionId },
        await officeThumbnails({
          fileId: uploaded.fileId,
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
          fileKey: uploaded.fileKey,
          keyGeneration: uploaded.keyGeneration,
        }),
        uploaded.versionId ?? 'original',
      ),
    )
    return
  }
  if (!thumbnailSourceFor(file.name, file.type)) return
  enqueueThumbnail(uploaded.fileId, async () =>
    storeThumbnails(
      { fileId: uploaded.fileId, fileKey: uploaded.fileKey, keyGeneration: uploaded.keyGeneration, revisionId: uploaded.revisionId },
      await thumbnailsOfFile(file),
      // Drawn from what was uploaded: the file, or the version it became.
      uploaded.versionId ?? 'original',
    ),
  )
}
