// The app's parts of the file page (docs/plans/drive-source.md, "3f"): its mark beside the
// back button and where that button leads. Like the frame of the Drive screens, they are the
// app's, given to the page as a prop (`FileEditorPage`'s `chrome`), not part of a source.

import { createContext, useContext, type ComponentType } from 'react'
import type { FolderView } from '@kutup/drive-source/source'

/** The file page's way back: a route of this app (`to`) or a page of another (`href`). */
export type FileBack = ({ to: string; href?: never } | { href: string; to?: never }) & {
  /** The header's back button, said aloud: "Back to Reports". */
  label: string
  /** The button on a page that cannot open the file: "Back to Drive". */
  shortLabel: string
}

export interface FileChrome {
  /** The app's mark in the header, beside the back button (Kutup: its logo). */
  Logo: ComponentType<{ className?: string }>
  /**
   * Where the back button leads for a file in `folder` (undefined while it
   * loads, or when it cannot be found), and what it says. A hook.
   */
  useBack: (folder: FolderView | undefined) => FileBack
}

export const FileChromeContext = createContext<FileChrome | null>(null)

/** The chrome `FileEditorPage` was given. */
export function useFileChrome(): FileChrome {
  const chrome = useContext(FileChromeContext)
  if (!chrome) throw new Error('useFileChrome outside FileEditorPage')
  return chrome
}
