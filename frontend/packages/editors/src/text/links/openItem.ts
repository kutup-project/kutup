// Opening a linked item where it opens: a folder's page, or the file's
// address as the source gives it (Kutup: Drive, Office, Maps or Pass; a page
// of this app is navigated to, another app left for).

import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useDriveSource } from '@kutup/drive-source/context'
import { folderPath } from '@kutup/drive-source/routes'
import type { LinkItem } from './itemLookup'

export function useOpenItem(): (item: LinkItem) => void {
  const navigate = useNavigate()
  const source = useDriveSource()
  return useCallback(
    (item: LinkItem) => {
      if (item.type === 'folder') {
        void navigate(folderPath(item.folder))
        return
      }
      const address = source.fileAddress(item.folder, { id: item.file?.id ?? item.id, name: item.name })
      if (address.kind === 'page') void navigate(address.path)
      else window.location.assign(address.url)
    },
    [navigate, source],
  )
}
