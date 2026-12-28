import { loadAccess, type FolderAccess } from './access'
import type { Folder } from './model'

/** Who could open what is moved into a folder, and can't where it is now. */
export interface MoveAudience {
  /** Addresses, each once. */
  people: string[]
  /** Public links that would show it. */
  links: number
}

/** Who reaches what is put in a folder: by its own shares and links, and those of the folders above it. */
function reach(access: FolderAccess, folderId: string, moving: 'file' | 'folder') {
  const people = new Map<string, string>()
  const links = new Map<string, number>()
  // A folder put here is seen by those whose access includes subfolders.
  for (const m of access.members) if (moving === 'file' || m.includeSubfolders) people.set(m.accountId, m.account)
  const own = access.publicLinks.filter((l) => moving === 'file' || l.includeSubfolders).length
  if (own > 0) links.set(folderId, own)
  // Shares with other servers cover the one folder's files.
  if (moving === 'file') {
    for (const f of access.federatedShares) people.set(`${f.recipientServer}/${f.recipientAccountId}`, `${f.recipientUsername}@${f.recipientServer}`)
  }
  for (const above of access.above) {
    for (const m of above.members) people.set(m.accountId, m.account)
    if (above.publicLinks > 0) links.set(above.folderId, above.publicLinks)
  }
  return { people, links }
}

/**
 * Who gains access when `items` move into `dest`, for the owner to confirm
 * first (docs/plans/drive-shared-subfolders.md); null when nobody does. Only
 * an owner can ask who has access: an editor's move within someone else's
 * folders stays with the owner's people.
 */
export async function moveAudience(items: { folder: Folder; file?: unknown }[], dest: Folder): Promise<MoveAudience | null> {
  if (dest.source !== 'owned') return null
  const asked = new Map<string, Promise<FolderAccess>>()
  const accessOf = (id: string) => {
    const pending = asked.get(id) ?? loadAccess(id)
    asked.set(id, pending)
    return pending
  }
  const there = await accessOf(dest.id)
  const people = new Map<string, string>()
  const links = new Map<string, number>()
  for (const item of items) {
    const moving = item.file ? 'file' : 'folder'
    const now = item.file ? item.folder.id : item.folder.parentId
    const next = reach(there, dest.id, moving)
    if (next.people.size + next.links.size === 0) continue
    const before = now ? reach(await accessOf(now), now, moving) : { people: new Map<string, string>(), links: new Map<string, number>() }
    for (const [id, account] of next.people) if (!before.people.has(id)) people.set(id, account)
    for (const [folder, count] of next.links) if (!before.links.has(folder)) links.set(folder, count)
  }
  if (people.size + links.size === 0) return null
  return { people: [...people.values()], links: [...links.values()].reduce((sum, n) => sum + n, 0) }
}
