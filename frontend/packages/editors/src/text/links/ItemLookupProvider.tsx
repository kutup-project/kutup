// The providers of `itemLookup`: one over the source's index, one on its
// server; `ItemLookupProvider` picks the one the source has.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useDriveSource } from '@kutup/drive-source/context'
import type { FileView, FolderTree, FolderView } from '@kutup/drive-source/source'
import { fold, matches, terms } from '../../search'
import { folderName, ItemLookupContext, itemOfHit, type FindOptions, type ItemLookup, type LinkItem } from './itemLookup'

/** How long a lookup waits for the index before answering with what it has. */
const INDEX_WAIT_MS = 20_000

/** The lookup for what is inside, through the app's source. */
export function ItemLookupProvider({ children }: { children: ReactNode }) {
  const source = useDriveSource()
  return source.useSearch ? <ServerLookup>{children}</ServerLookup> : <IndexLookup>{children}</IndexLookup>
}

// --- in the browser, over the source's index ---------------------------------

interface Loaded {
  byId: Map<string, LinkItem>
  /** Folders first, then files. */
  all: LinkItem[]
}

function pathOf(tree: FolderTree | undefined, folder: FolderView, myFiles: string): string {
  const names: string[] = []
  let at: FolderView | undefined = folder
  for (let depth = 0; at && depth < 32; depth++) {
    names.unshift(folderName(at, myFiles))
    at = at.parentId ? tree?.byId.get(at.parentId) : undefined
  }
  return names.filter(Boolean).join(' / ')
}

/**
 * Loads the index and the files shared on their own; mounted only once the
 * lookup is first asked, so a note without links loads none of it.
 */
function IndexLoader({ onLoaded }: { onLoaded: (loaded: Loaded) => void }) {
  const { t } = useTranslation()
  const source = useDriveSource()
  const index = source.useSearchIndex!(true)
  const shared = source.useSharedFiles()
  const myFiles = t('file.myFiles')
  const sharedWithMe = t('file.sharedWithMe')
  const ready = !index.loading && !shared.isPending
  const loaded = useMemo((): Loaded | null => {
    if (!ready) return null
    const byId = new Map<string, LinkItem>()
    const folders: LinkItem[] = []
    const files: LinkItem[] = []
    for (const folder of index.index?.all ?? []) {
      if (!source.isOpen(folder)) continue
      const name = folderName(folder, myFiles)
      if (!name) continue
      const item: LinkItem = { type: 'folder', id: folder.id.toLowerCase(), name, kind: 'folder', folder, where: pathOf(index.index, folder, myFiles) }
      byId.set(item.id, item)
      folders.push(item)
    }
    const addFile = (folder: FolderView, file: FileView, where: string) => {
      const id = file.id.toLowerCase()
      if (!file.name || byId.has(id)) return
      const item: LinkItem = { type: 'file', id, name: file.name, kind: file.kind, folder, file, where }
      byId.set(id, item)
      files.push(item)
    }
    for (const { folder, file } of index.files) addFile(folder, file, pathOf(index.index, folder, myFiles))
    for (const entry of shared.data ?? []) {
      if (entry.state === 'waiting') continue
      addFile(entry.container, entry.file, sharedWithMe)
    }
    return { byId, all: [...folders, ...files] }
  }, [ready, index.index, index.files, shared.data, source, myFiles, sharedWithMe])
  // The lists are rebuilt on every render (Kutup's index): passed on only
  // when what they hold changed, a rename or a move included.
  const signature = loaded?.all.map((i) => `${i.type}:${i.id}:${i.kind}:${i.name}:${i.where}`).join('\n') ?? null
  const latest = useRef(loaded)
  latest.current = loaded
  useEffect(() => {
    if (latest.current) onLoaded(latest.current)
  }, [signature, onLoaded])
  return null
}

/**
 * The items `opts` finds, best first: every word in the name, then a name
 * starting with the first word; files first with `filesFirst`; otherwise in
 * the pool's order. Ordered before `limit` cuts, so no kind is crowded out.
 */
function best(pool: readonly LinkItem[], query: string, opts: Omit<FindOptions, 'limit' | 'kinds'> = {}): LinkItem[] {
  const words = terms(query)
  const scored: { item: LinkItem; score: number; order: number }[] = []
  pool.forEach((item, order) => {
    let score = 0
    if (words.length > 0) {
      const inName = matches(item.name, words)
      if (!inName && !(opts.inLocation && matches(`${item.name} ${item.where}`, words))) return
      score = (inName ? 2 : 0) + (fold(item.name).startsWith(words[0]) ? 1 : 0)
    }
    scored.push({ item, score, order })
  })
  const fileRank = (i: LinkItem) => (opts.filesFirst && i.type !== 'file' ? 1 : 0)
  return scored
    .sort((a, b) => b.score - a.score || fileRank(a.item) - fileRank(b.item) || a.order - b.order)
    .map((s) => s.item)
}

function IndexLookup({ children }: { children: ReactNode }) {
  const [wanted, setWanted] = useState(false)
  // Bumped when the index changes: the lookup is a new object, and whoever
  // named items with it asks again (a renamed item shows its new name).
  const [version, setVersion] = useState(0)
  const loaded = useRef<Loaded | null>(null)
  const waiters = useRef<(() => void)[]>([])
  const onLoaded = useCallback((next: Loaded) => {
    loaded.current = next
    setVersion((v) => v + 1)
    for (const wake of waiters.current.splice(0)) wake()
  }, [])
  // Once loaded, the index follows the source's lists (a rename shows).
  const items = useCallback((): Promise<Loaded> => {
    setWanted(true)
    if (loaded.current) return Promise.resolve(loaded.current)
    return new Promise((resolve) => {
      const empty: Loaded = { byId: new Map(), all: [] }
      const timer = setTimeout(() => resolve(loaded.current ?? empty), INDEX_WAIT_MS)
      waiters.current.push(() => {
        clearTimeout(timer)
        resolve(loaded.current ?? empty)
      })
    })
  }, [])
  const lookup = useMemo<ItemLookup>(
    () => ({
      async find(query, { limit, kinds, ...order }) {
        const { all } = await items()
        return best(kinds ? all.filter((i) => kinds.has(i.kind)) : all, query, order).slice(0, limit)
      },
      async resolve(ids) {
        const { byId } = await items()
        const found = new Map<string, LinkItem>()
        for (const id of ids) {
          const item = byId.get(id.toLowerCase())
          if (item) found.set(id, item)
        }
        return found
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version`: a new lookup when the index changes
    [items, version],
  )
  return (
    <ItemLookupContext.Provider value={lookup}>
      {wanted ? <IndexLoader onLoaded={onLoaded} /> : null}
      {children}
    </ItemLookupContext.Provider>
  )
}

// --- on the source's server ---------------------------------------------------

function ServerLookup({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const source = useDriveSource()
  const myFiles = t('file.myFiles')
  const lookup = useMemo<ItemLookup>(
    () => ({
      async find(query, opts) {
        const hits = await source.findItems!(query, opts)
        return hits.map((h) => itemOfHit(h, myFiles)).filter((i): i is LinkItem => i !== null)
      },
      async resolve(ids) {
        const found = new Map<string, LinkItem>()
        if (ids.length === 0) return found
        for (const hit of await source.itemsById!(ids)) {
          const item = itemOfHit(hit, myFiles)
          if (item) found.set(item.id, item)
        }
        return found
      },
    }),
    [source, myFiles],
  )
  return <ItemLookupContext.Provider value={lookup}>{children}</ItemLookupContext.Provider>
}
