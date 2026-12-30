import { createContext, useContext, useEffect, useRef } from 'react'
import type { FolderView } from '@kutup/drive-source/source'

/** What the open page does with its dragged items over a folder elsewhere on screen. */
export interface FolderDrop {
  accepts: (dest: FolderView) => boolean
  onDrop: (dest: FolderView) => void
}

/** The page's handler, for the folders in the sidebar; null when no folder is open. */
export const FolderDropContext = createContext<{ current: FolderDrop | null }>({ current: null })

/** The open folder's page: its items may be dropped on the sidebar's folders. */
export function useProvideFolderDrop(drop: FolderDrop | null): void {
  const target = useContext(FolderDropContext)
  const latest = useRef(drop)
  useEffect(() => {
    latest.current = drop
  })
  useEffect(() => {
    const mine: FolderDrop = {
      accepts: (dest) => latest.current?.accepts(dest) ?? false,
      onDrop: (dest) => latest.current?.onDrop(dest),
    }
    target.current = mine
    return () => {
      if (target.current === mine) target.current = null
    }
  }, [target])
}
