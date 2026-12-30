import type { FolderTree, FolderView } from '@kutup/drive-source/source'

interface Row {
  folder: FolderView
  depth: number
  open: boolean
  parent: boolean
}

/** The folders on screen, each after the one it is in, by name. */
export function sidebarRows(tree: FolderTree, open: ReadonlySet<string>, language: string): Row[] {
  const byName = new Intl.Collator(language, { numeric: true, sensitivity: 'base' })
  const rows: Row[] = []
  // A folder is shown once, whatever the server says is in what.
  const seen = new Set<string>([tree.root.id])
  const add = (folders: FolderView[], depth: number) => {
    for (const folder of [...folders].sort((a, b) => byName.compare(a.name ?? '', b.name ?? ''))) {
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      const children = tree.childrenOf(folder.id)
      const isOpen = open.has(folder.id) && children.length > 0
      rows.push({ folder, depth, open: isOpen, parent: children.length > 0 })
      if (isOpen) add(children, depth + 1)
    }
  }
  if (open.has(tree.root.id)) add([...tree.childrenOf(tree.root.id), ...tree.looseTopLevel], 1)
  return rows
}
