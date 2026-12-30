import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { fromBase64, toBase64 } from '@kutup/crypto/base64'
import { encodeLinkFragment } from '@kutup/crypto/linkFragment'
import { openScopeRecord, scopeRecordId, sealScopeRecord, type SavedLinkRecord } from '@kutup/crypto/scopeRecords'
import { accountHead } from '@kutup/session/accountHead'
import { useRequiredSession, type Session } from '@kutup/session/store'
import type { PendingLink } from './pendingLink'

// Public links the account saved (docs/plans/drive-saved-links.md): one
// record of the `savedLinks` scope per link, sealed under the master key and
// filed under the link's token hashed with the account's object-id key. The
// server sees how many there are, never which.

const SCOPE = 'savedLinks'
export const savedLinksKey = ['drive', 'saved-links'] as const

export interface SavedLink {
  /** The record's id. */
  id: string
  name: string
  kind: 'collection' | 'file'
  /** Who shared it, as the link's page said. */
  owner: string
  savedAt: number
  /** Its page's path, key and all (`/s/<token>#v1.<key>`). */
  path: string
}

const recordId = (session: Session, token: string) => scopeRecordId(session.roots.objectIdKey, SCOPE, new TextEncoder().encode(token))
const open = (session: Session, id: string, envelope: string) =>
  openScopeRecord<SavedLinkRecord>(session.masterKeys, session.envelopeBinding, SCOPE, id, envelope)

/** The saved links, newest first; `unreadable`: records this device can't open (a newer client's). */
export async function loadSavedLinks(session: Session): Promise<{ links: SavedLink[]; unreadable: number }> {
  const copy = await (await accountHead(session)).records(SCOPE)
  let unreadable = 0
  const links: SavedLink[] = []
  for (const [id, stored] of copy.records) {
    try {
      const { value, revision } = await open(session, id, stored.envelope)
      if (revision !== stored.revision) throw new Error('not the revision it was filed at')
      const { name, kind, owner, savedAt } = value
      links.push({ id, name, kind, owner, savedAt, path: `/s/${value.token}${encodeLinkFragment(fromBase64(value.key))}` })
    } catch {
      unreadable++
    }
  }
  return { links: links.sort((a, b) => b.savedAt - a.savedAt), unreadable }
}

/** Saves a link under `name`. One saved already keeps its row, with the name and key given now. */
export async function saveLink(session: Session, link: PendingLink, name: string): Promise<void> {
  const id = await recordId(session, link.token)
  await (await accountHead(session)).recordsWrite(SCOPE, async (copy) => {
    const stored = copy.records.get(id)
    // Fields a newer client added stay.
    const before = stored ? (await open(session, id, stored.envelope)).value : {}
    const revision = (stored?.revision ?? 0) + 1
    const envelope = await sealScopeRecord(session.masterKeys, session.envelopeBinding, SCOPE, id, revision, {
      ...before,
      token: link.token,
      key: toBase64(link.key),
      kind: link.kind,
      name,
      owner: link.owner,
      savedAt: Date.now(),
    } satisfies SavedLinkRecord)
    return { puts: [{ id, revision, envelope }], deletes: [], done: undefined }
  })
}

export async function renameSavedLink(session: Session, id: string, name: string): Promise<void> {
  await (await accountHead(session)).recordsWrite(SCOPE, async (copy) => {
    const stored = copy.records.get(id)
    // Removed on another device meanwhile.
    if (!stored) return null
    const { value } = await open(session, id, stored.envelope)
    const revision = stored.revision + 1
    const envelope = await sealScopeRecord(session.masterKeys, session.envelopeBinding, SCOPE, id, revision, { ...value, name })
    return { puts: [{ id, revision, envelope }], deletes: [], done: undefined }
  })
}

export async function removeSavedLink(session: Session, id: string): Promise<void> {
  await (await accountHead(session)).recordsWrite(SCOPE, (copy) =>
    Promise.resolve(copy.records.has(id) ? { puts: [], deletes: [id], done: undefined } : null),
  )
}

export function useSavedLinks() {
  const session = useRequiredSession()
  return useQuery({ queryKey: [...savedLinksKey, session.accountId], queryFn: () => loadSavedLinks(session) })
}

export type SavedLinkChange =
  | { do: 'save'; link: PendingLink; name: string }
  | { do: 'rename'; id: string; name: string }
  | { do: 'remove'; id: string }

export function useChangeSavedLinks() {
  const session = useRequiredSession()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (change: SavedLinkChange) =>
      change.do === 'save'
        ? saveLink(session, change.link, change.name)
        : change.do === 'rename'
          ? renameSavedLink(session, change.id, change.name)
          : removeSavedLink(session, change.id),
    onSettled: () => queryClient.invalidateQueries({ queryKey: savedLinksKey }),
  })
}
