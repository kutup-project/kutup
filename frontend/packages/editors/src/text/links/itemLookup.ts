// What a note's links reach: finding folders and files by name (the `[[`
// picker, the switcher) and naming the ones a note links to (its chips and
// embedded pictures). Through the source's search, whichever it has: in the
// browser over its own index (Kutup: only the browser can read names, so the
// lookup loads the index the first time it is asked), or on its server
// (`DriveSource.findItems` / `itemsById`). The source is fixed for the app's
// life, so one of the two providers always runs.
//
// A link grants no access: an item the reader cannot see is not found.

import { createContext, useContext } from 'react'
import type { ItemKind } from '@kutup/drive-source/kinds'
import type { SearchHitView } from '@kutup/drive-source/search'
import type { FileView, FolderView } from '@kutup/drive-source/source'

/** An item a note can link to, as this reader sees it. */
export interface LinkItem {
  type: 'file' | 'folder'
  id: string
  name: string
  kind: ItemKind
  /** The folder a file is in (or the folder itself). */
  folder: FolderView
  file?: FileView
  /** Where it is, for the picker: "My files / Trips". */
  where: string
}

/** What `find` looks for, and how it orders what it found. */
export interface FindOptions {
  limit: number
  /** Only these kinds. */
  kinds?: ReadonlySet<ItemKind>
  /**
   * A word may also be in where the item is (its path), so "trips report"
   * finds a report in Trips; an item with every word in its name still
   * comes first. The switcher's search.
   */
  inLocation?: boolean
  /** Files before folders, before the cut at `limit` (the switcher). */
  filesFirst?: boolean
}

export interface ItemLookup {
  /**
   * At most `limit` items whose name has every word of `query` (or its
   * location, with `inLocation`), best first: a name with every word, then
   * a name that starts with the first word. An empty query: what the source
   * offers first (the index: everything, folders first unless `filesFirst`).
   */
  find(query: string, opts: FindOptions): Promise<LinkItem[]>
  /** The items with these ids (as links write them: lowercase) that this reader can see; the others are missing. */
  resolve(ids: readonly string[]): Promise<Map<string, LinkItem>>
}

export const ItemLookupContext = createContext<ItemLookup | null>(null)

export function useItemLookup(): ItemLookup {
  const lookup = useContext(ItemLookupContext)
  if (!lookup) throw new Error('useItemLookup outside ItemLookupProvider')
  return lookup
}

/** A folder as the lookup names it: the root is "My files". */
export function folderName(folder: FolderView, myFiles: string): string {
  return folder.isRoot ? myFiles : (folder.name ?? '')
}

/** A server's hit as a link item; null for a nameless one. */
export function itemOfHit(hit: SearchHitView, myFiles: string): LinkItem | null {
  const names = hit.folder.source === 'owned' ? [myFiles, ...hit.location] : hit.location
  const where = names.join(' / ')
  if (hit.file) {
    if (!hit.file.name) return null
    return { type: 'file', id: hit.file.id.toLowerCase(), name: hit.file.name, kind: hit.file.kind, folder: hit.folder, file: hit.file, where }
  }
  const name = folderName(hit.folder, myFiles)
  return name ? { type: 'folder', id: hit.folder.id.toLowerCase(), name, kind: 'folder', folder: hit.folder, where } : null
}
