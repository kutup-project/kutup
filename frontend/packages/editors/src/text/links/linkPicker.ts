// The `[[` picker: typing `[[` in a Markdown note searches the drive
// through the source's search (`itemLookup`: Kutup in the browser, over names
// only you can read) and writes the chosen item as a link; `![[` embeds it
// instead (a picture shows in the note), as in Obsidian. Ctrl/Cmd+K with
// nothing selected opens it too.

import { startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import type { ItemLookup, LinkItem } from './itemLookup'
import { kutupLinkMarkdown } from './kutupLinks'

const MAX_OPTIONS = 30

/** Embeds are for pictures; links take anything. */
const PICTURES: ReadonlySet<LinkItem['kind']> = new Set(['image'])

function option(item: LinkItem, from: number, embed: boolean): Completion {
  return {
    label: item.name,
    detail: item.where,
    type: item.type === 'folder' ? 'folder' : 'file',
    apply: (view: EditorView, _completion: Completion, _from: number, to: number) => {
      // closeBrackets may have put `]]` after the cursor: they go too.
      const after = view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to
      const insert = kutupLinkMarkdown(item.name, { type: item.type, id: item.id }, embed)
      view.dispatch({ changes: { from, to: after, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' })
    },
  }
}

export function linkPicker(lookup: Pick<ItemLookup, 'find'>) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const before = context.matchBefore(/!?\[\[[^\]\n]{0,80}$/)
    if (!before) return null
    const embed = before.text.startsWith('!')
    const query = before.text.slice(embed ? 3 : 2)
    const found = await lookup.find(query, { limit: MAX_OPTIONS, kinds: embed ? PICTURES : undefined })
    if (context.aborted) return null
    return {
      from: before.from + (embed ? 3 : 2),
      options: found.map((item) => option(item, before.from, embed)),
      // Matched by the lookup, over names; CodeMirror's own fuzzy filter would re-rank.
      filter: false,
    }
  }
}

/** Ctrl/Cmd+K with nothing selected: start a `[[` pick at the cursor. */
export function openLinkPicker(view: EditorView): boolean {
  const at = view.state.selection.main.head
  view.dispatch({ changes: { from: at, insert: '[[' }, selection: { anchor: at + 2 }, userEvent: 'input' })
  startCompletion(view)
  return true
}
