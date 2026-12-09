import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import type { FolderView } from '@kutup/drive-source/source'
import type { ItemLookup, LinkItem } from './itemLookup'
import { linkPicker } from './linkPicker'

const folder = { id: 'f' } as FolderView
const item = (id: string, name: string, kind: LinkItem['kind'], type: LinkItem['type'] = 'file'): LinkItem =>
  ({ type, id, name, kind, folder, where: 'My files' })
const found = [item('2', 'Trip plan.md', 'note'), item('3', 'İstanbul sunset.png', 'image')]
const find = vi.fn<ItemLookup['find']>(() => Promise.resolve(found))
const pick = linkPicker({ find })

async function optionsAt(doc: string) {
  const state = EditorState.create({ doc })
  const result = await pick(new CompletionContext(state, doc.length, false))
  return result ? { from: result.from, labels: result.options.map((o) => o.label) } : null
}

describe('linkPicker', () => {
  it('starts on [[ and offers what the lookup finds for the words typed', async () => {
    expect(await optionsAt('see [[trip')).toEqual({ from: 6, labels: ['Trip plan.md', 'İstanbul sunset.png'] })
    expect(find).toHaveBeenLastCalledWith('trip', { limit: 30, kinds: undefined })
  })

  it('asks for anything before a word is typed', async () => {
    await optionsAt('[[')
    expect(find).toHaveBeenLastCalledWith('', { limit: 30, kinds: undefined })
  })

  it('asks only for pictures after ![[', async () => {
    expect((await optionsAt('![[sun'))?.from).toBe(3)
    expect(find).toHaveBeenLastCalledWith('sun', { limit: 30, kinds: new Set(['image']) })
  })

  it('stays out of the way elsewhere', async () => {
    find.mockClear()
    expect(await optionsAt('a [link] here')).toBeNull()
    expect(await optionsAt('[single')).toBeNull()
    expect(find).not.toHaveBeenCalled()
  })
})
