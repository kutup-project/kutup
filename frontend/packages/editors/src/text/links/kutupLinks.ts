// Links from a note to items in the drive: `kutup:file/<id>` and
// `kutup:folder/<id>`. By id, so renames and moves keep them (Kutup: inside
// the encrypted note, so the server learns nothing). A reader sees the item's
// current name and kind only when they can see the item themselves: a link
// grants no access. An id is the source's own (Kutup: a UUID), written in
// lowercase: letters, digits, `-` and `_`, at most 64; it is matched without
// case.

export type KutupTarget = { type: 'file' | 'folder'; id: string }

const ID = '[0-9A-Za-z_-]{1,64}'
const TARGET = new RegExp(`^kutup:(file|folder)/(${ID})$`)
const IN_TEXT = new RegExp(`\\]\\(kutup:(file|folder)/(${ID})\\)`, 'g')

export function parseKutupHref(href: string | undefined | null): KutupTarget | null {
  const m = TARGET.exec(href ?? '')
  return m ? { type: m[1] as 'file' | 'folder', id: m[2].toLowerCase() } : null
}

export function kutupHref(target: KutupTarget): string {
  return `kutup:${target.type}/${target.id}`
}

/** Whether the note links to any item (the lookup is asked only then). */
export function hasKutupLinks(text: string): boolean {
  return linkedIds(text).length > 0
}

/** The ids a note links to (and embeds), each once, in lowercase and sorted. */
export function linkedIds(text: string): string[] {
  const ids = new Set<string>()
  for (const m of text.matchAll(IN_TEXT)) ids.add(m[2].toLowerCase())
  return [...ids].sort()
}

/** A link's Markdown, the name escaped for link text. */
export function kutupLinkMarkdown(name: string, target: KutupTarget, image = false): string {
  const text = name.replace(/([\\[\]])/g, '\\$1')
  return `${image ? '!' : ''}[${text}](${kutupHref(target)})`
}
