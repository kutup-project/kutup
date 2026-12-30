import { fromBase64, toBase64 } from '@kutup/crypto/base64'

// A public link on its way from its page to the account (docs/plans/
// drive-saved-links.md): the page runs without an account and can't write
// the record, so it leaves the link in this tab's storage and Drive's
// signed-in part, after a sign-in if one is needed, takes it and asks.

const KEY = 'kutup.drive.pendingLink'
/** One left longer than this is forgotten: nobody remembers asking. */
const MAX_AGE_MS = 60 * 60 * 1000

export interface PendingLink {
  token: string
  /** The link key, 32 bytes. */
  key: Uint8Array
  kind: 'collection' | 'file'
  /** Who shared it, as the page said. */
  owner: string
  /** The file's name; null for a folder, whose link does not say it. */
  name: string | null
}

/** Leaves `link` for {@link takePendingLink}; false where this tab has no storage. */
export function leavePendingLink(link: PendingLink): boolean {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...link, key: toBase64(link.key), at: Date.now() }))
    return true
  } catch {
    return false
  }
}

/** The link left by a link's page, once; null when there is none, or it is old or not one. */
export function takePendingLink(): PendingLink | null {
  try {
    const left = sessionStorage.getItem(KEY)
    if (!left) return null
    sessionStorage.removeItem(KEY)
    const { token, key, kind, owner, name, at } = JSON.parse(left) as Record<string, unknown>
    const age = Date.now() - Number(at)
    if (!(age >= 0 && age <= MAX_AGE_MS)) return null
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(token) || typeof key !== 'string' || typeof owner !== 'string' || !owner) return null
    if (kind !== 'collection' && kind !== 'file') return null
    const bytes = fromBase64(key)
    if (bytes.length !== 32) return null
    return { token, key: bytes, kind, owner, name: typeof name === 'string' && name ? name : null }
  } catch {
    return null
  }
}
