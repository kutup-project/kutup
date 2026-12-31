// Kutup's PublicSource (docs/plans/drive-source.md, "PR 2"): today's public link code,
// unchanged. The link's key stays in the URL fragment and in this code; the page only
// gets the views, the decisions and the actions.

import type { PublicFileView, PublicSource } from '@kutup/drive-source/public'
import { publicDocumentUrl } from '@kutup/editors/paths'
import {
  downloadPublicFile,
  downloadPublicZip,
  linkKey,
  loadShare,
  openPublicFilePlayback,
  publicFailure,
  publicRetryAfter,
  readPublicFile,
  type PublicFile,
} from '@kutup/editors/public/share'
import { BlobDownloadTooLarge } from '@kutup/files/download/streamDownload'
import { FsaRequiredError } from '@kutup/files/zipDownload'
import { loadAppDirectory } from '@kutup/session/apps'
import { leavePendingLink } from '@kutup/drive-core/pendingLink'
import { reportPublicLink } from '@kutup/drive-core/linkReports'

// The page only ever holds files this source gave it: Kutup's own objects.
const kutup = (file: PublicFileView) => file as PublicFile

export const kutupPublicSource: PublicSource = {
  // The app origins first: a document's address on Office comes from them.
  loadShare: async (token, password, folderId) => (await loadAppDirectory(), loadShare(token, password, folderId)),
  failure: publicFailure,
  retryAfter: publicRetryAfter,
  readable: (file) => Boolean(kutup(file).fileKey),
  playable: (file) => Boolean(kutup(file).fileKey && kutup(file).content),
  read: (token, file, signal) => readPublicFile(token, kutup(file), signal),
  download: (token, file) => downloadPublicFile(token, kutup(file)),
  downloadZip: (token, { files, folders }, archive, onProgress) => downloadPublicZip(token, { files: files.map(kutup), folders }, archive, onProgress),
  downloadFailure: (error) => (error instanceof FsaRequiredError ? 'zipTooLarge' : error instanceof BlobDownloadTooLarge ? 'fileTooLarge' : 'other'),
  openPlayback: (token, file, signal, onProgress, onFallback) => openPublicFilePlayback(token, kutup(file), signal, onProgress, onFallback),
  // Office reads the document with the link's key, from the fragment.
  documentUrl: (token, file, folderId) => publicDocumentUrl(token, file.row.id, window.location.hash, folderId),
  // Drive's Shared with me takes it from this tab and asks (docs/plans/drive-saved-links.md).
  save: (token, share) => {
    const key = linkKey()
    const name = share.shareType === 'file' ? (share.files[0]?.name ?? null) : null
    return key && leavePendingLink({ token, key, kind: share.shareType, owner: share.ownerAccount, name }) ? '/shared' : null
  },
  report: reportPublicLink,
}
