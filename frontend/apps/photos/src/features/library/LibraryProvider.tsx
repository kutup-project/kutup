import { useMemo, type ReactNode } from 'react'
import { useRequiredSession } from '@kutup/session/store'
import { useAlbumMarkedPhotos } from '../albums/albums'
import { useCompleteJoinRequests } from '../albums/joinRequests'
import { useUploadPhotos } from '../upload/useUploadPhotos'
import { useLibraryCatchUp } from './catchUp'
import { useLibrary } from './library'
import { LibraryContext } from './libraryContext'
import { useMarks } from './marks'

/** The library, read once for the whole app, and kept up to date in the background. */
export function LibraryProvider({ children }: { children: ReactNode }) {
  const session = useRequiredSession()
  const library = useLibrary()
  const upload = useUploadPhotos(library.photos, library.preferences)
  const marks = useMarks()
  const { inArchivedAlbums, inHiddenAlbums } = useAlbumMarkedPhotos(marks.archivedAlbums, marks.hiddenAlbums, library.index, library.photos)
  useLibraryCatchUp(library.photos, session.accountId, !library.loading)
  // People who asked to join this account's albums from their links get a share.
  useCompleteJoinRequests()
  const value = useMemo(
    () => ({ ...library, upload, marks, inArchivedAlbums, inHiddenAlbums }),
    [library, upload, marks, inArchivedAlbums, inHiddenAlbums],
  )
  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>
}
