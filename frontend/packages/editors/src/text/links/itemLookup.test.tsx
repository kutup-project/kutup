import { act, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DriveSourceProvider } from '@kutup/drive-source/provider'
import type { SearchHitView } from '@kutup/drive-source/search'
import type { DriveSource, FileView, FolderTree, FolderView } from '@kutup/drive-source/source'
import { useItemLookup, type ItemLookup } from './itemLookup'
import { ItemLookupProvider } from './ItemLookupProvider'

const folder = (id: string, name: string | null, over: Partial<FolderView> = {}) =>
  ({ id, name, isRoot: false, parentId: 'root', source: 'owned', ...over }) as FolderView
const file = (id: string, name: string, kind: FileView['kind']) => ({ id, name, kind, size: 1 }) as FileView

const root = folder('root', null, { isRoot: true, parentId: null })
const trips = folder('aaaa-trips', 'Trips')
const tree = { all: [root, trips], byId: new Map([[root.id, root], [trips.id, trips]]) } as unknown as FolderTree

/** Renders the provider and hands back the lookup it gives. */
function lookupOf(source: DriveSource): () => ItemLookup {
  let lookup: ItemLookup | null = null
  function Probe() {
    const l = useItemLookup()
    useEffect(() => {
      lookup = l
    })
    return null
  }
  render(
    <DriveSourceProvider source={source}>
      <ItemLookupProvider>
        <Probe />
      </ItemLookupProvider>
    </DriveSourceProvider>,
  )
  return () => lookup!
}

afterEach(() => vi.useRealTimers())

/**
 * A lookup's answer once React has rendered what asking set off (the index
 * loader mounts): updates made inside `act` apply only when it ends, so the
 * promise is awaited outside it.
 */
async function answer<T>(asked: Promise<T>): Promise<T> {
  let done = false
  void asked.finally(() => {
    done = true
  })
  for (let i = 0; i < 10 && !done; i++) {
    await act(async () => {
      await Promise.resolve()
    })
  }
  return asked
}

describe('itemLookup over an index', () => {
  const useSearchIndex = vi.fn(() => ({
    index: tree,
    files: [
      { folder: trips, file: file('f-plan', 'Old trip plan.md', 'note') },
      { folder: trips, file: file('f-photo', 'Trip photo.png', 'image') },
    ],
    loading: false,
  }))
  const useSharedFiles = vi.fn(() => ({ data: [{ state: 'ready', container: folder('s', 'S', { source: 'file' }), file: file('f-shared', 'Shared trip.txt', 'note') }], isPending: false }))
  const source = { useSearchIndex, useSharedFiles, isOpen: () => true } as unknown as DriveSource

  it('loads nothing until it is asked', () => {
    lookupOf(source)
    expect(useSearchIndex).not.toHaveBeenCalled()
    expect(useSharedFiles).not.toHaveBeenCalled()
  })

  it('finds by every word, a name starting with the first word first, and says where', async () => {
    const lookup = lookupOf(source)
    const found = await answer(lookup().find('trip', { limit: 10 }))
    expect(found.map((i) => [i.name, i.where])).toEqual([
      ['Trips', 'file.myFiles / Trips'],
      ['Trip photo.png', 'file.myFiles / Trips'],
      ['Old trip plan.md', 'file.myFiles / Trips'],
      ['Shared trip.txt', 'file.sharedWithMe'],
    ])
    expect((await lookup().find('trip', { limit: 10, kinds: new Set(['image']) })).map((i) => i.id)).toEqual(['f-photo'])
    expect(await lookup().find('trip', { limit: 1 })).toHaveLength(1)
  })

  it('with inLocation, finds by a word of the location too, a name with every word first', async () => {
    const lookup = lookupOf(source)
    expect(await answer(lookup().find('trips plan', { limit: 10 }))).toEqual([])
    expect((await lookup().find('trips plan', { limit: 10, inLocation: true })).map((i) => i.name)).toEqual(['Old trip plan.md'])
    // "Trips" has both words in its name; the files have "trips" only in their location.
    expect((await lookup().find('trips', { limit: 10, inLocation: true })).map((i) => i.name)).toEqual([
      'Trips',
      'Old trip plan.md',
      'Trip photo.png',
    ])
  })

  it('with filesFirst, puts files before folders before the limit cuts', async () => {
    const many = Array.from({ length: 150 }, (_, n) => folder(`fo-${n}`, `Trip ${n}`))
    const big = { all: [root, ...many], byId: new Map([root, ...many].map((f) => [f.id, f])) } as unknown as FolderTree
    const lookup = lookupOf({
      useSearchIndex: () => ({ index: big, files: [{ folder: many[0], file: file('f-one', 'Trip notes.md', 'note') }], loading: false }),
      useSharedFiles: () => ({ data: [], isPending: false }),
      isOpen: () => true,
    } as unknown as DriveSource)
    const empty = await answer(lookup().find('', { limit: 100, filesFirst: true }))
    expect(empty).toHaveLength(100)
    expect(empty[0].id).toBe('f-one')
    expect((await lookup().find('trip', { limit: 100, filesFirst: true }))[0].id).toBe('f-one')
    // Without it, folders come first and fill the limit.
    expect((await lookup().find('', { limit: 100 })).some((i) => i.id === 'f-one')).toBe(false)
  })

  it('names the linked items the reader can see, ids without case', async () => {
    const lookup = lookupOf(source)
    const byId = await answer(lookup().resolve(['AAAA-TRIPS', 'f-shared', 'gone']))
    expect([...byId.keys()]).toEqual(['AAAA-TRIPS', 'f-shared'])
    expect(byId.get('f-shared')?.type).toBe('file')
  })
})

describe('itemLookup on a server', () => {
  const owned = folder('ff', 'Docs')
  const hit = (f?: FileView, over: Partial<SearchHitView> = {}): SearchHitView => ({ folder: owned, file: f, location: ['Docs'], ...over })
  const findItems = vi.fn(() => Promise.resolve([hit(file('f1', 'Plan.md', 'note')), hit(undefined, { location: [] }), hit(file('nameless', '', 'other'))]))
  const itemsById = vi.fn(() => Promise.resolve([hit(file('f1', 'Plan.md', 'note'), { folder: folder('sh', 'Team', { source: 'shared' }), location: ['Team'] })]))
  const source = { useSearch: vi.fn(), findItems, itemsById } as unknown as DriveSource

  it('asks the server and keeps the named items', async () => {
    const lookup = lookupOf(source)
    const found = await lookup().find('plan', { limit: 5 })
    expect(findItems).toHaveBeenCalledWith('plan', { limit: 5 })
    // The switcher's options reach the server, which orders before it cuts.
    await lookup().find('trips plan', { limit: 100, inLocation: true, filesFirst: true })
    expect(findItems).toHaveBeenLastCalledWith('trips plan', { limit: 100, inLocation: true, filesFirst: true })
    expect(found.map((i) => [i.type, i.name, i.where])).toEqual([
      ['file', 'Plan.md', 'file.myFiles / Docs'],
      ['folder', 'Docs', 'file.myFiles'],
    ])
  })

  it('names linked items by id; what is shared says so', async () => {
    const lookup = lookupOf(source)
    const byId = await lookup().resolve(['f1', 'x'])
    expect(itemsById).toHaveBeenCalledWith(['f1', 'x'])
    expect(byId.get('f1')?.where).toBe('Team')
    expect(byId.has('x')).toBe(false)
  })
})
